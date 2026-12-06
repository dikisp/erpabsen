import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ZKLib from 'zklib-js';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

// Muat .env lokal secara ringan tanpa dependensi tambahan
const dir = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(dir, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) {
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      if (!(k in process.env)) process.env[k] = v;
    }
  }
}

const X100C_IP = process.env.X100C_IP || '192.168.18.201';
const X100C_PORT = Number(process.env.X100C_PORT || 4370);
const BRIDGE_HOST = process.env.BRIDGE_HOST || '127.0.0.1';
const BRIDGE_PORT = Number(process.env.BRIDGE_PORT || 8787);
const BRIDGE_TOKEN = (process.env.BRIDGE_TOKEN || '').trim();

function corsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) reject(new Error('Body terlalu besar.'));
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON tidak valid.'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  corsHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function formatWibIso(rawTime) {
  const d = rawTime instanceof Date ? rawTime : new Date(rawTime);
  if (Number.isNaN(d.getTime())) return null;
  // zklib-js memakai new Date(y,m,d,h,m,s) sesuai timezone OS (di VPS biasanya UTC).
  // Ambil angka jam/tanggal dinding asli dari mesin lalu tafsirkan eksplisit sebagai +07:00 (WIB).
  const p = (n) => String(n).padStart(2, '0');
  const wib = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}+07:00`;
  return new Date(wib).toISOString();
}

function formatErr(err) {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object') {
    const z = err;
    const inner = z.err instanceof Error ? `${z.err.code || ''} ${z.err.message}`.trim() : z.err ? JSON.stringify(z.err) : '';
    const cmd = z.command ? `[${z.command}] ` : '';
    if (inner) return `${cmd}${inner}`;
    return JSON.stringify(err);
  }
  return String(err);
}

function mapRows(rows, sinceIso) {
  // Default: kirim semua log agar selisih jam mesin tidak melewatkan absen (dedup ditangani Firestore).
  // Aktifkan STRICT_SINCE=true di .env bila ingin memfilter ketat berdasarkan ?since=.
  const strict = process.env.STRICT_SINCE === 'true';
  const sinceMs = strict && sinceIso ? Date.parse(sinceIso) : NaN;
  const logs = [];
  for (const r of rows) {
    const pin = r.deviceUserId ?? r.userSn ?? r.uid;
    const timestamp = formatWibIso(r.recordTime);
    if (pin == null || !timestamp) continue;
    if (!Number.isNaN(sinceMs) && Date.parse(timestamp) < sinceMs) continue;
    logs.push({
      pin: String(pin).trim(),
      timestamp,
      status: r.state ?? r.status ?? null,
      id: r.userSn != null ? `${r.userSn}_${Date.parse(timestamp)}` : null,
    });
  }
  return logs;
}

function patchZkClient(zk) {
  if (zk.zklibTcp && typeof zk.zklibTcp.requestData === 'function') {
    const origReq = zk.zklibTcp.requestData.bind(zk.zklibTcp);
    zk.zklibTcp.requestData = async (msg) => {
      let reply;
      try {
        reply = await origReq(msg);
      } catch {
        reply = undefined;
      }
      if (!reply || !Buffer.isBuffer(reply) || reply.length < 16) {
        const errBuf = Buffer.alloc(16);
        errBuf.writeUInt16LE(0x5050, 0);
        errBuf.writeUInt16LE(0x827d, 2);
        errBuf.writeUInt32LE(8, 4);
        errBuf.writeUInt16LE(2001, 8);
        return errBuf;
      }
      return reply;
    };
  }
  if (zk.zklibUdp && typeof zk.zklibUdp.requestData === 'function') {
    const origUdpReq = zk.zklibUdp.requestData.bind(zk.zklibUdp);
    zk.zklibUdp.requestData = async (msg) => {
      let reply;
      try {
        reply = await origUdpReq(msg);
      } catch {
        reply = undefined;
      }
      if (!reply || !Buffer.isBuffer(reply) || reply.length < 8) {
        const errBuf = Buffer.alloc(8);
        errBuf.writeUInt16LE(2001, 0);
        return errBuf;
      }
      return reply;
    };
  }
}

async function withDevice(fn) {
  const zk = new ZKLib(X100C_IP, X100C_PORT, 10000, 4000);
  patchZkClient(zk);
  let disabled = false;
  try {
    await zk.createSocket();
    try {
      await zk.disableDevice();
      disabled = true;
    } catch {
      // Sebagian firmware tidak wajib disableDevice
    }
    return await fn(zk);
  } finally {
    if (disabled) {
      try {
        await zk.enableDevice();
      } catch {
        // Abaikan error enableDevice
      }
    }
    try {
      await zk.disconnect();
    } catch {
      // Abaikan error saat menutup socket
    }
    try {
      if (zk.zklibUdp?.socket) await zk.zklibUdp.disconnect();
    } catch {
      // Abaikan error saat menutup socket UDP
    }
  }
}

async function fetchFromX100C(sinceIso) {
  return withDevice(async (zk) => {
    let info = null;
    try {
      info = await zk.getInfo();
      if (info.logCounts === 0) return { logs: [], info };
    } catch {
      // Lanjutkan jika firmware tidak mendukung getInfo
    }
    try {
      const res = await zk.getAttendances();
      return { logs: mapRows(Array.isArray(res?.data) ? res.data : [], sinceIso), info };
    } catch (tcpErr) {
      if (zk.connectionType === 'tcp' && zk.zklibUdp) {
        try {
          await zk.zklibUdp.createSocket();
          await zk.zklibUdp.connect();
          const resUdp = await zk.zklibUdp.getAttendances();
          return { logs: mapRows(Array.isArray(resUdp?.data) ? resUdp.data : [], sinceIso), info };
        } catch {
          throw tcpErr;
        }
      }
      throw tcpErr;
    }
  });
}

async function getDeviceInfo() {
  return withDevice(async (zk) => {
    const safe = async (p) => {
      try {
        return await p;
      } catch {
        return null;
      }
    };
    const [info, serialNumber, firmware, deviceName, time] = await Promise.all([
      safe(zk.getInfo()),
      safe(zk.getSerialNumber()),
      safe(zk.getFirmware()),
      safe(zk.getDeviceName()),
      safe(zk.getTime()),
    ]);
    return {
      device: deviceName || 'Solution X100C',
      serialNumber: serialNumber || null,
      firmware: firmware || null,
      userCounts: info?.userCounts ?? null,
      logCounts: info?.logCounts ?? null,
      logCapacity: info?.logCapacity ?? null,
      time: time instanceof Date ? time.toISOString() : time ?? null,
      supports: {
        attendancePull: true,
        userPull: true,
        userPush: true,
        userDelete: true,
        remoteEnroll: false,
      },
    };
  });
}

async function fetchUsersFromX100C() {
  return withDevice(async (zk) => {
    const res = await zk.getUsers();
    const rows = Array.isArray(res?.data) ? res.data : [];
    return rows.map((u) => ({
      uid: Number(u.uid),
      pin: String(u.userId ?? u.userid ?? u.uid).trim(),
      name: String(u.name ?? '').replace(/\0/g, '').trim(),
      role: Number(u.role ?? 0),
      cardno: String(u.cardno ?? '').replace(/\0/g, '').trim(),
    }));
  });
}

async function upsertUserOnX100C({ uid, pin, name, role = 0, cardno = 0 }) {
  const cleanPin = String(pin ?? '').trim();
  const cleanName = String(name ?? '').trim().slice(0, 24);
  if (!cleanPin || cleanPin.length > 9) throw new Error('PIN/ID mesin wajib diisi (maks. 9 karakter).');
  if (!cleanName) throw new Error('Nama pengguna wajib diisi.');

  return withDevice(async (zk) => {
    let targetUid = Number(uid);
    if (!Number.isInteger(targetUid) || targetUid <= 0) {
      const existing = await zk.getUsers().catch(() => ({ data: [] }));
      const rows = Array.isArray(existing?.data) ? existing.data : [];
      const found = rows.find((u) => String(u.userId ?? u.userid ?? '').trim() === cleanPin);
      if (found) {
        targetUid = Number(found.uid);
      } else {
        const used = new Set(rows.map((u) => Number(u.uid)));
        targetUid = 1;
        while (used.has(targetUid) && targetUid <= 3000) targetUid++;
      }
    }
    if (targetUid < 1 || targetUid > 3000) throw new Error('UID mesin penuh atau di luar rentang 1–3000.');
    await zk.setUser(targetUid, cleanPin, cleanName, '', Number(role) || 0, Number(cardno) || 0);
    return { uid: targetUid, pin: cleanPin, name: cleanName };
  });
}

async function deleteUserOnX100C(uid) {
  const targetUid = Number(uid);
  if (!Number.isInteger(targetUid) || targetUid < 1 || targetUid > 3000) {
    throw new Error('UID pengguna mesin tidak valid.');
  }
  return withDevice(async (zk) => {
    const buf = Buffer.alloc(2);
    buf.writeUInt16LE(targetUid, 0);
    await zk.executeCmd(18, buf); // CMD_DELETE_USER = 18
    return { uid: targetUid };
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    corsHeaders(res);
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || '/', `http://localhost:${BRIDGE_PORT}`);

  if (url.pathname === '/health') {
    return sendJson(res, 200, { ok: true, target: `${X100C_IP}:${X100C_PORT}` });
  }

  if (BRIDGE_TOKEN) {
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${BRIDGE_TOKEN}`) {
      return sendJson(res, 401, { ok: false, error: 'Token tidak valid.' });
    }
  }

  if (url.pathname === '/device/info' && req.method === 'GET') {
    try {
      const info = await getDeviceInfo();
      return sendJson(res, 200, { ok: true, ...info });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: `Gagal membaca info Solution X100C: ${formatErr(err)}` });
    }
  }

  if (url.pathname === '/users' && req.method === 'GET') {
    try {
      const users = await fetchUsersFromX100C();
      return sendJson(res, 200, { ok: true, count: users.length, users });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: `Gagal membaca daftar pengguna X100C: ${formatErr(err)}` });
    }
  }

  if (url.pathname === '/users' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const user = await upsertUserOnX100C(body);
      return sendJson(res, 200, { ok: true, user });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: `Gagal menyimpan pengguna ke X100C: ${formatErr(err)}` });
    }
  }

  if (url.pathname.startsWith('/users/') && req.method === 'DELETE') {
    try {
      const uid = url.pathname.slice('/users/'.length);
      const out = await deleteUserOnX100C(uid);
      return sendJson(res, 200, { ok: true, ...out });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: `Gagal menghapus pengguna di X100C: ${formatErr(err)}` });
    }
  }

  if (url.pathname === '/telegram/test' && req.method === 'POST') {
    try {
      const fsDb = initFirestoreClient();
      if (!fsDb) {
        return sendJson(res, 400, { ok: false, error: 'Firestore Admin belum aktif di bridge VPS (serviceAccountKey.json belum ada).' });
      }
      const body = await readJsonBody(req);
      const kind = body.kind === 'morning' ? 'morning' : 'evening';
      const settingsSnap = await fsDb.collection('hr_settings').doc('main').get();
      const settings = settingsSnap.exists ? settingsSnap.data() : {};
      const tg = settings?.telegram || {};
      const chatId = String(body.chatId || tg.chatId || process.env.TELEGRAM_CHAT_ID || '').trim();
      const text = await buildDailyTelegramReport(fsDb, kind, settings);
      await sendTelegramMessage(text, chatId);
      return sendJson(res, 200, { ok: true, kind, chatId });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: `Gagal mengirim laporan Telegram: ${formatErr(err)}` });
    }
  }

  if (url.pathname === '/attendance/logs' && req.method === 'GET') {
    try {
      const since = url.searchParams.get('since') || undefined;
      const { logs, info } = await fetchFromX100C(since);
      const empty = logs.length === 0;
      return sendJson(res, 200, {
        ok: true,
        status: empty ? 'EMPTY' : 'OK',
        message: empty
          ? 'Terhubung ke Solution X100C, data absensi masih kosong (0 log).'
          : `Berhasil menarik ${logs.length} log absensi.`,
        device: 'Solution X100C',
        userCounts: info?.userCounts ?? null,
        logCounts: info?.logCounts ?? logs.length,
        count: logs.length,
        data: logs,
      });
    } catch (err) {
      const msg = formatErr(err);
      console.error(`[X100-C] Gagal tarik log (${X100C_IP}:${X100C_PORT}):`, msg);
      return sendJson(res, 502, {
        ok: false,
        error: `Gagal terhubung ke Solution X100C (${X100C_IP}:${X100C_PORT}): ${msg}`,
      });
    }
  }

  sendJson(res, 404, { ok: false, error: 'Endpoint tidak ditemukan. Gunakan GET /attendance/logs' });
});

server.listen(BRIDGE_PORT, BRIDGE_HOST, () => {
  console.log(`HOMYPACK Solution X100C Bridge aktif di http://${BRIDGE_HOST}:${BRIDGE_PORT}`);
  console.log(`Target mesin: ${X100C_IP}:${X100C_PORT}`);
  console.log(`Endpoint:     GET http://localhost:${BRIDGE_PORT}/attendance/logs`);
  startFirestoreAutoSync();
});

// ---------------- Auto-Sync 24/7 ke Firestore (tanpa Cloud Functions) ----------------
const normPin = (s) => String(s ?? '').trim().replace(/^0+(?=\d)/, '');

function buildEventId(deviceId, fp, timestampIso, type, deviceEventId) {
  const clean = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, '-');
  if (deviceEventId) return clean(`${deviceId}_E${deviceEventId}`);
  return clean(`${deviceId}_${fp}_${Math.floor(new Date(timestampIso).getTime() / 1000)}_${type}`);
}

function mapStatusToType(raw) {
  if (raw == null || raw === '') return 'PUNCH';
  const s = String(raw).trim().toUpperCase();
  if (s === '0' || s === 'IN' || s === 'CHECKIN' || s === 'CLOCK_IN') return 'CLOCK_IN';
  if (s === '1' || s === 'OUT' || s === 'CHECKOUT' || s === 'CLOCK_OUT') return 'CLOCK_OUT';
  if (s === '4' || s === 'OT-IN' || s === 'OT_START') return 'OT_START';
  if (s === '5' || s === 'OT-OUT' || s === 'OT_END') return 'OT_END';
  return 'PUNCH';
}

function initFirestoreClient() {
  const saSetting = (process.env.FIREBASE_SERVICE_ACCOUNT || './serviceAccountKey.json').trim();
  const saPath = path.isAbsolute(saSetting) ? saSetting : path.join(dir, saSetting);
  if (!fs.existsSync(saPath)) return null;
  if (!getApps().length) {
    const serviceAccount = JSON.parse(fs.readFileSync(saPath, 'utf8'));
    initializeApp({ credential: cert(serviceAccount) });
  }
  return getFirestore();
}

function getWibNow() {
  const d = new Date(Date.now() + 7 * 3600_000);
  const pad = (n) => String(n).padStart(2, '0');
  return {
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    hhmm: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
    dow: d.getUTCDay(),
  };
}

function fmtWibTime(iso) {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '—';
  const d = new Date(ms + 7 * 3600_000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

async function sendTelegramMessage(text, overrideChatId) {
  const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = String(overrideChatId || process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN belum diisi di .env VPS.');
  if (!chatId) throw new Error('Chat ID Telegram belum diisi (di ERP Pengaturan atau .env VPS).');

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.description || `Telegram API HTTP ${res.status}`);
  }
  return data;
}

async function buildDailyTelegramReport(fsDb, kind, settings) {
  const { date, hhmm, dow } = getWibNow();
  const tg = settings?.telegram || {};
  const includeAtt = tg.includeAttendance !== false;
  const includeOt = tg.includeOvertime !== false;
  const includeSat = tg.includeSaturdayReminder !== false;
  const cutoffHour = Number(settings?.dayCutoffHour ?? 5);
  const lateTol = Number(settings?.lateToleranceMinutes ?? 10);

  const [empSnap, recSnap, logSnap, otSnap, leaveSnap, schSnap] = await Promise.all([
    fsDb.collection('employees').get(),
    fsDb.collection('attendance_records').where('date', '==', date).get(),
    fsDb.collection('attendance_logs').where('timestamp', '>=', `${date}T00:00:00+07:00`).get(),
    fsDb.collection('overtime_requests').where('date', '==', date).get(),
    fsDb.collection('leave_requests').where('endDate', '>=', date).get(),
    fsDb.collection('work_schedules').where('isDefault', '==', true).limit(1).get(),
  ]);

  const schedule = schSnap.empty ? { startTime: '09:00', endTime: '21:00', workDays: [1, 2, 3, 4, 5, 6] } : schSnap.docs[0].data();
  const activeEmps = empSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((e) => e.startDate <= date && (e.endDate ? e.endDate >= date : e.active !== false));

  const recByEmp = new Map(recSnap.docs.map((d) => [d.data().employeeId, d.data()]));
  const leaveByEmp = new Map();
  for (const d of leaveSnap.docs) {
    const l = d.data();
    if (l.status === 'APPROVED' && l.startDate <= date && l.endDate >= date) {
      leaveByEmp.set(l.employeeId, l);
    }
  }

  // Fallback tap mentah hari ini (jika attendance_records belum diproses oleh web)
  const firstTapByEmp = new Map();
  const [sh, sm] = String(schedule.startTime || '09:00').split(':').map(Number);
  const startMin = (sh || 9) * 60 + (sm || 0);
  const logs = logSnap.docs.map((d) => d.data()).sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)));
  for (const l of logs) {
    if (!l.employeeId) continue;
    const ms = Date.parse(l.timestamp);
    if (Number.isNaN(ms)) continue;
    const w = new Date(ms + 7 * 3600_000);
    if (w.getUTCHours() < cutoffHour) continue;
    if (!firstTapByEmp.has(l.employeeId)) {
      firstTapByEmp.set(l.employeeId, { iso: l.timestamp, min: w.getUTCHours() * 60 + w.getUTCMinutes() });
    }
  }

  const lines = [
    `📊 HOMYPACK ERP — ${kind === 'morning' ? 'Laporan Pagi' : 'Laporan Akhir Hari'}`,
    `📅 Tanggal: ${date} (${hhmm} WIB)`,
    `👥 Karyawan aktif: ${activeEmps.length}`,
  ];

  if (includeAtt) {
    let hadir = 0;
    const lateList = [];
    const leaveList = [];
    const notOutList = [];
    const notInList = [];

    for (const e of activeEmps) {
      const r = recByEmp.get(e.id);
      const lv = leaveByEmp.get(e.id);
      if (lv) {
        leaveList.push(`${e.fullName} (${lv.type})`);
        continue;
      }
      if (r) {
        if (r.clockIn) {
          hadir++;
          if (r.status === 'LATE' && r.lateMinutes > 0) lateList.push(`${e.fullName} (+${r.lateMinutes}m)`);
          if (!r.clockOut && kind === 'evening') notOutList.push(`${e.fullName} (masuk ${fmtWibTime(r.clockIn)})`);
        } else {
          notInList.push(e.fullName);
        }
      } else {
        const tap = firstTapByEmp.get(e.id);
        if (tap) {
          hadir++;
          const diff = tap.min - startMin;
          if (diff > lateTol) lateList.push(`${e.fullName} (+${diff}m)`);
          if (kind === 'evening') notOutList.push(`${e.fullName} (masuk ${fmtWibTime(tap.iso)})`);
        } else {
          notInList.push(e.fullName);
        }
      }
    }

    lines.push('');
    lines.push('🕒 KEHADIRAN:');
    lines.push(`• Hadir: ${hadir} · Izin/Sakit/Cuti: ${leaveList.length} · Belum/Tidak Hadir: ${notInList.length}`);
    if (lateList.length) lines.push(`• Terlambat (${lateList.length}): ${lateList.join(', ')}`);
    if (leaveList.length) lines.push(`• Izin/Sakit/Cuti: ${leaveList.join(', ')}`);
    if (kind === 'evening' && notOutList.length) lines.push(`• Belum Tap Pulang (${notOutList.length}): ${notOutList.join(', ')}`);
    if (notInList.length && notInList.length <= 15) lines.push(`• ${kind === 'morning' ? 'Belum Tap Masuk' : 'Tidak Hadir'} (${notInList.length}): ${notInList.join(', ')}`);
  }

  if (includeOt) {
    const ots = otSnap.docs.map((d) => d.data());
    lines.push('');
    lines.push('🌙 LEMBUR HARI INI:');
    if (ots.length === 0) {
      lines.push('• Tidak ada pengajuan lembur.');
    } else {
      for (const o of ots) {
        const st = o.status !== 'APPROVED' ? o.status : (o.attendanceStatus || o.verification || 'APPROVED');
        const act = o.actualStart || o.actualEnd ? ` | aktual ${fmtWibTime(o.actualStart)}–${fmtWibTime(o.actualEnd)}` : '';
        lines.push(`• ${o.employeeName} (${o.plannedStart}–${o.plannedEnd}) [${st}]${act}`);
      }
    }
  }

  if (includeSat && dow === 6 && kind === 'evening') {
    lines.push('');
    lines.push('💰 PENGINGAT SABTU: Jangan lupa verifikasi absensi Sabtu & proses Payroll Mingguan di ERP.');
  }

  return lines.join('\n');
}

function startTelegramScheduler(fsDb) {
  const sentMemory = new Set();
  const check = async () => {
    try {
      if (!String(process.env.TELEGRAM_BOT_TOKEN || '').trim()) return;
      const settingsSnap = await fsDb.collection('hr_settings').doc('main').get();
      if (!settingsSnap.exists) return;
      const settings = settingsSnap.data() || {};
      const tg = settings.telegram;
      if (!tg || !tg.enabled) return;

      const { date, hhmm, dow } = getWibNow();
      if (!tg.includeHolidays) {
        const [schSnap, holSnap] = await Promise.all([
          fsDb.collection('work_schedules').where('isDefault', '==', true).limit(1).get(),
          fsDb.collection('hr_settings').doc('holidays').get(),
        ]);
        const workDays = schSnap.empty ? [1, 2, 3, 4, 5, 6] : (schSnap.docs[0].data().workDays || [1, 2, 3, 4, 5, 6]);
        const holidays = holSnap.exists ? (holSnap.data().items || []) : [];
        if (!workDays.includes(dow) || holidays.some((h) => h.date === date)) return;
      }

      const targets = [];
      if (tg.morningEnabled && tg.morningTime === hhmm) targets.push('morning');
      if (tg.eveningEnabled && tg.eveningTime === hhmm) targets.push('evening');
      if (!targets.length) return;

      const stateRef = fsDb.collection('hr_settings').doc('telegram_state');
      const stateSnap = await stateRef.get().catch(() => null);
      const stateData = stateSnap?.exists ? stateSnap.data() || {} : {};

      for (const kind of targets) {
        const key = `${date}_${kind}`;
        if (sentMemory.has(key) || stateData[key]) continue;
        sentMemory.add(key);
        const text = await buildDailyTelegramReport(fsDb, kind, settings);
        await sendTelegramMessage(text, tg.chatId);
        await stateRef.set({ [key]: new Date().toISOString() }, { merge: true }).catch(() => undefined);
        console.log(`[Telegram] Laporan ${kind} (${date} ${hhmm} WIB) terkirim.`);
      }
    } catch (err) {
      console.error('[Telegram] Gagal kirim laporan terjadwal:', formatErr(err));
    }
  };
  setInterval(() => void check(), 30_000);
}

function startFirestoreAutoSync() {
  const intervalSec = Number(process.env.AUTO_SYNC_SECONDS ?? 30);
  const fsDb = initFirestoreClient();
  if (!fsDb) {
    console.log('[AutoSync] Nonaktif (taruh serviceAccountKey.json di folder bridge untuk mengaktifkan sinkronisasi 24/7 ke Firestore).');
    return;
  }
  startTelegramScheduler(fsDb);
  if (!intervalSec || intervalSec <= 0) return;

  const deviceId = (process.env.DEVICE_ID || 'DEV-X100C-01').trim();
  let running = false;

  const syncOnce = async () => {
    if (running) return;
    running = true;
    try {
      const { logs } = await fetchFromX100C();
      if (!logs.length) return;

      const empSnap = await fsDb.collection('employees').get();
      const fpMap = new Map();
      for (const d of empSnap.docs) {
        const e = d.data();
        if (e.fingerprintId && (e.active || !fpMap.has(normPin(e.fingerprintId)))) {
          fpMap.set(normPin(e.fingerprintId), d.id);
        }
      }

      let inserted = 0;
      let duplicates = 0;
      let unmapped = 0;
      for (const l of logs) {
        const fp = normPin(l.pin);
        if (!fp) continue;
        const type = mapStatusToType(l.status);
        const empId = fpMap.get(fp) ?? null;
        const id = buildEventId(deviceId, fp, l.timestamp, type, l.id);
        try {
          await fsDb.collection('attendance_logs').doc(id).create({
            id,
            deviceId,
            fingerprintId: fp,
            employeeId: empId,
            type,
            timestamp: l.timestamp,
            source: 'DEVICE',
            rawStatus: l.status ?? null,
            note: null,
            createdBy: 'x100c-vps-bridge',
            receivedAt: FieldValue.serverTimestamp(),
          });
          inserted++;
          if (!empId) unmapped++;
        } catch (err) {
          if (err && (err.code === 6 || String(err.message).includes('ALREADY_EXISTS'))) {
            duplicates++;
          } else {
            throw err;
          }
        }
      }

      if (inserted > 0) {
        console.log(`[AutoSync] +${inserted} log baru disimpan ke Firestore (${duplicates} duplikat, ${unmapped} belum terpetakan).`);
        const devRef = fsDb.collection('fingerprint_devices').doc(deviceId);
        const devSnap = await devRef.get().catch(() => null);
        if (devSnap && !devSnap.exists) {
          await devRef.set({
            id: deviceId,
            name: 'Solution X100-C (VPS)',
            brand: 'Solution X100-C',
            location: 'Kantor / Pabrik',
            adapter: 'X100C',
            endpoint: '',
            serialNumber: null,
            active: true,
            lastSyncAt: new Date().toISOString(),
            lastSyncSummary: `${inserted} baru, ${duplicates} duplikat (auto VPS)`,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          }).catch(() => undefined);
        } else {
          await devRef.set(
            {
              lastSyncAt: new Date().toISOString(),
              lastSyncSummary: `${inserted} baru, ${duplicates} duplikat (auto VPS)`,
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true },
          ).catch(() => undefined);
        }
        await fsDb.collection('hr_audit_logs').add({
          at: FieldValue.serverTimestamp(),
          actorId: 'x100c-vps-bridge',
          actorName: 'Bridge VPS X100-C',
          actorRole: 'SYSTEM',
          action: 'FINGERPRINT_INGEST',
          entity: 'attendance_logs',
          entityId: deviceId,
          summary: `Auto-sync VPS: ${logs.length} dibaca, ${inserted} baru, ${duplicates} duplikat, ${unmapped} belum terpetakan`,
          meta: null,
        }).catch(() => undefined);
      }
    } catch (err) {
      console.error('[AutoSync] Gagal sinkron ke Firestore:', formatErr(err));
    } finally {
      running = false;
    }
  };

  console.log(`[AutoSync] Aktif setiap ${intervalSec} detik → Firestore (deviceId=${deviceId})`);
  void syncOnce();
  setInterval(() => void syncOnce(), intervalSec * 1000);
}
