import { assertCan } from '../auth/permissions';
import { todayWib } from '../engine/dateUtils';
import { audit } from '../services/common';
import { assignFingerprintPin, createEmployee, nextAvailableFingerprintPin, updateEmployee } from '../services/employeeService';
import type { Department, DeviceUser, Employee, FingerprintDevice, HrUser } from '../types';
import { X100CAdapter, type X100CDeviceInfo } from './X100CAdapter';

export interface TwoWaySyncReport {
  pushed: number;
  assigned: number;
  removed: number;
  skipped: number;
  errors: string[];
}

export function createX100CAdapter(device: FingerprintDevice, token?: string): X100CAdapter {
  if (device.adapter !== 'X100C' && device.adapter !== 'HTTP_API') {
    throw new Error(`Perangkat ${device.name} menggunakan adapter ${device.adapter}, bukan Solution X100-C / Bridge HTTP.`);
  }
  return new X100CAdapter({ baseUrl: device.endpoint ?? '', token });
}

export async function testDeviceConnection(device: FingerprintDevice, token?: string) {
  const adapter = createX100CAdapter(device, token);
  return adapter.testConnection();
}

export async function fetchDeviceInfo(actor: HrUser, device: FingerprintDevice, token?: string): Promise<X100CDeviceInfo> {
  assertCan(actor, 'device.manage');
  return createX100CAdapter(device, token).getDeviceInfo();
}

export async function fetchDeviceUsers(actor: HrUser, device: FingerprintDevice, token?: string): Promise<DeviceUser[]> {
  assertCan(actor, 'device.manage');
  const users = await createX100CAdapter(device, token).listUsers();
  await audit(actor, 'DEVICE_USERS_PULL', 'fingerprint_devices', device.id, `Tarik ${users.length} pengguna dari ${device.name}`);
  return users;
}

/** Menghubungkan PIN pengguna di mesin dengan profil karyawan ERP (deteksi duplikasi via employeeService). */
export async function linkDevicePinToEmployee(actor: HrUser, employee: Employee, pin: string): Promise<void> {
  assertCan(actor, 'employee.write');
  const cleanPin = pin.trim();
  if (!cleanPin) throw new Error('PIN mesin tidak boleh kosong.');
  await updateEmployee(actor, employee.id, {
    fullName: employee.fullName,
    phone: employee.phone,
    address: employee.address,
    position: employee.position,
    departmentId: employee.departmentId,
    startDate: employee.startDate,
    fingerprintId: cleanPin,
    photoUrl: employee.photoUrl,
  });
  await audit(actor, 'DEVICE_USER_LINK', 'employees', employee.id, `PIN mesin ${cleanPin} dihubungkan ke ${employee.fullName} (${employee.code})`);
}

/**
 * Sinkronisasi ERP → Mesin Solution X100-C:
 * - Karyawan aktif yang memiliki fingerprintId didorong (buat/perbarui nama & PIN) ke mesin.
 * - Karyawan nonaktif yang masih ada di mesin dihapus aksesnya dari mesin (histori absensi ERP tetap utuh).
 */
export async function syncEmployeesToDevice(
  actor: HrUser,
  device: FingerprintDevice,
  employees: Employee[],
  opts: { removeInactive?: boolean; token?: string } = {},
): Promise<TwoWaySyncReport> {
  assertCan(actor, 'device.manage');
  const adapter = createX100CAdapter(device, opts.token);
  const existing = await adapter.listUsers();
  const byPin = new Map(existing.map((u) => [u.pin, u]));
  const usedPins = new Set<string>([
    ...employees.map((e) => normPin(e.fingerprintId)).filter(Boolean),
    ...existing.map((u) => normPin(u.pin)).filter(Boolean),
  ]);

  let pushed = 0;
  let assigned = 0;
  let removed = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const emp of employees) {
    let pin = (emp.fingerprintId ?? '').trim();
    if (!pin) {
      if (!emp.active) continue;
      try {
        pin = nextAvailableFingerprintPin(usedPins);
        usedPins.add(pin);
        await assignFingerprintPin(actor, emp.id, pin);
        assigned++;
      } catch (e) {
        skipped++;
        errors.push(`Auto-PIN ${emp.fullName}: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
    }
    if (emp.active) {
      try {
        const cur = byPin.get(pin);
        await adapter.upsertUser({ uid: cur?.uid, pin, name: emp.fullName });
        pushed++;
      } catch (e) {
        errors.push(`${emp.fullName} (PIN ${pin}): ${e instanceof Error ? e.message : String(e)}`);
      }
    } else if (opts.removeInactive) {
      const cur = byPin.get(pin);
      if (cur) {
        try {
          await adapter.deleteUser(cur.uid);
          removed++;
        } catch (e) {
          errors.push(`Hapus ${emp.fullName} (PIN ${pin}): ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  }

  await audit(
    actor,
    'DEVICE_USERS_PUSH',
    'fingerprint_devices',
    device.id,
    `Sinkron ERP → ${device.name}: ${pushed} didorong${assigned ? ` (${assigned} PIN otomatis)` : ''}, ${removed} dinonaktifkan di mesin, ${skipped} tanpa PIN${errors.length ? `, ${errors.length} gagal` : ''}`,
  );
  return { pushed, assigned, removed, skipped, errors };
}

export async function removeUserFromDevice(
  actor: HrUser,
  device: FingerprintDevice,
  deviceUser: DeviceUser,
  token?: string,
): Promise<void> {
  assertCan(actor, 'device.manage');
  await createX100CAdapter(device, token).deleteUser(deviceUser.uid);
  await audit(actor, 'DEVICE_USER_REMOVE', 'fingerprint_devices', device.id, `Akses pengguna mesin PIN ${deviceUser.pin} (${deviceUser.name}) dihapus dari ${device.name}`);
}

const normPin = (s?: string | null) => String(s ?? '').trim().replace(/^0+(?=\d)/, '');

export interface PullAndImportResult {
  users: DeviceUser[];
  created: number;
  skipped: number;
  errors: string[];
}

/**
 * Menarik daftar pengguna dari mesin Solution X100-C dan (opsional) langsung mendaftarkan
 * pengguna yang PIN-nya belum ada di ERP sebagai karyawan baru (upah awal 0, silakan lengkapi di menu Karyawan).
 */
export async function pullUsersAndImportMissing(
  actor: HrUser,
  device: FingerprintDevice,
  employees: Employee[],
  departments: Department[],
  opts: { autoCreate?: boolean; token?: string } = {},
): Promise<PullAndImportResult> {
  assertCan(actor, 'device.manage');
  const users = await fetchDeviceUsers(actor, device, opts.token);
  if (!opts.autoCreate) return { users, created: 0, skipped: users.length, errors: [] };

  assertCan(actor, 'employee.write');
  const existingPins = new Set(employees.map((e) => normPin(e.fingerprintId)).filter(Boolean));
  const defaultDeptId = departments[0]?.id || 'DEP-PROD';
  const today = todayWib();

  let created = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const u of users) {
    const pin = normPin(u.pin);
    if (!pin || existingPins.has(pin)) {
      skipped++;
      continue;
    }
    const rawName = (u.name ?? '').trim();
    const fullName = rawName.length >= 3 ? rawName : `Karyawan PIN ${pin}`;
    try {
      await createEmployee(actor, {
        fullName,
        phone: '0800000000',
        address: 'Belum diisi (impor dari mesin fingerprint)',
        position: 'Karyawan',
        departmentId: defaultDeptId,
        startDate: today,
        dailyWage: 0,
        fingerprintId: pin,
      });
      existingPins.add(pin);
      created++;
    } catch (e) {
      errors.push(`PIN ${pin} (${fullName}): ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (created > 0) {
    await audit(actor, 'DEVICE_USERS_IMPORT', 'employees', device.id, `Impor otomatis ${created} karyawan baru dari ${device.name}`);
  }
  return { users, created, skipped, errors };
}
