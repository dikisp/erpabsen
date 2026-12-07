import { useEffect, useState, type ReactNode } from 'react';
import { Banknote, Boxes, CalendarCheck, CalendarOff, ClipboardCheck, Clock3, Fingerprint, History, LayoutDashboard, LogOut, Menu, Moon, Receipt, Settings, Sun, Timer, Users, X, FileBarChart2, CalendarClock, type LucideIcon } from 'lucide-react';
import { cn } from '@/utils/cn';
import { Badge, Avatar, useAnimatedPresence } from '@/components/ui';
import { useHr, useScoped } from '@/modules/hr/hooks/HrProvider';
import { ROLE_LABEL } from '@/modules/hr/constants';
import type { Permission } from '@/modules/hr/auth/permissions';
import type { AttendanceCorrection, LeaveRequest, OvertimeRequest } from '@/modules/hr/types';
import { COL, isDemoMode } from '@/modules/hr/services/db';
import { toWib } from '@/modules/hr/engine/dateUtils';
import { fmtDateId } from '@/modules/hr/utils/format';
import { navigate, useRoute } from './router';
import { useAuth } from './AuthProvider';
import { useTheme } from './theme';

interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  perm?: Permission;
  roles?: string[];
  badge?: 'leave' | 'overtime' | 'correction';
}

const SECTIONS: { title: string; items: NavItem[] }[] = [
  { title: 'Ringkasan', items: [{ path: '/', label: 'Dashboard HR', icon: LayoutDashboard }] },
  {
    title: 'Operasional',
    items: [
      { path: '/employees', label: 'Karyawan', icon: Users, perm: 'employee.read' },
      { path: '/attendance', label: 'Absensi', icon: CalendarCheck, roles: ['OWNER', 'ADMIN_HR', 'KEPALA_BAGIAN', 'EMPLOYEE'] },
      { path: '/corrections', label: 'Koreksi Absensi', icon: ClipboardCheck, roles: ['OWNER', 'ADMIN_HR', 'KEPALA_BAGIAN', 'EMPLOYEE'], badge: 'correction' },
      { path: '/leave', label: 'Izin, Sakit & Cuti', icon: CalendarOff, roles: ['OWNER', 'ADMIN_HR', 'KEPALA_BAGIAN', 'EMPLOYEE'], badge: 'leave' },
      { path: '/overtime', label: 'Lembur', icon: Timer, roles: ['OWNER', 'ADMIN_HR', 'KEPALA_BAGIAN', 'EMPLOYEE'], badge: 'overtime' },
    ],
  },
  {
    title: 'Penggajian',
    items: [
      { path: '/payroll', label: 'Payroll Mingguan', icon: Banknote, perm: 'payroll.view' },
      { path: '/slips', label: 'Slip Gaji', icon: Receipt },
      { path: '/reports', label: 'Laporan', icon: FileBarChart2, perm: 'report.export' },
    ],
  },
  {
    title: 'Konfigurasi',
    items: [
      { path: '/devices', label: 'Mesin Fingerprint', icon: Fingerprint, perm: 'device.manage' },
      { path: '/schedules', label: 'Jadwal Kerja', icon: CalendarClock, roles: ['OWNER', 'ADMIN_HR'] },
      { path: '/settings', label: 'Pengaturan HR', icon: Settings, roles: ['OWNER', 'ADMIN_HR'] },
      { path: '/audit', label: 'Audit Log', icon: History, perm: 'audit.read' },
    ],
  },
];

export const visibleNav = (can: (p: Permission) => boolean, role: string) =>
  SECTIONS.map((s) => ({ ...s, items: s.items.filter((i) => (!i.perm || can(i.perm)) && (!i.roles || i.roles.includes(role))) })).filter((s) => s.items.length);

function useBadges() {
  const { user } = useHr();
  const leaves = useScoped<LeaveRequest>(COL.leaves, [], user.role !== 'FINANCE');
  const ots = useScoped<OvertimeRequest>(COL.overtime, [], user.role !== 'FINANCE');
  const cors = useScoped<AttendanceCorrection>(COL.corrections, [], user.role !== 'FINANCE');
  const r = user.role;
  return {
    leave: r === 'OWNER' || r === 'ADMIN_HR' ? leaves.data.filter((l) => l.status === 'PENDING').length : 0,
    overtime: r === 'OWNER' ? ots.data.filter((o) => o.status === 'PENDING').length : r === 'ADMIN_HR' ? ots.data.filter((o) => o.status === 'APPROVED' && o.verification === 'AWAITING').length : 0,
    correction: r === 'OWNER' || r === 'ADMIN_HR' ? cors.data.filter((c) => c.status === 'PENDING').length : 0,
  };
}

export default function Shell({ children }: { children: ReactNode }) {
  const { user, can, now } = useHr();
  const { logout } = useAuth();
  const { theme, toggle } = useTheme();
  const route = useRoute();
  const [open, setOpen] = useState(false);
  const mobileNav = useAnimatedPresence(open, 170);
  const badges = useBadges();
  const nav = visibleNav(can, user.role);
  useEffect(() => setOpen(false), [route]);
  const wib = toWib(now.toISOString());
  const current = nav.flatMap((s) => s.items).find((i) => (i.path === '/' ? route === '/' : route.startsWith(i.path)));

  const sidebar = (
    <div className="flex h-full flex-col border-r border-white/[0.06] bg-gradient-to-b from-navy-950 via-navy-900 to-navy-950 text-slate-300">
      <div className="flex items-center gap-3 px-5 py-5">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-kraft-400 to-kraft-600 text-navy-950 shadow-[0_4px_14px_rgba(245,139,11,0.35),inset_0_1px_0_rgba(255,255,255,0.4)]"><Boxes className="h-5 w-5" /></div>
        <div className="leading-tight">
          <p className="text-[15px] font-bold tracking-tight text-white">HOMYPACK ERP</p>
          <p className="text-[11px] font-medium text-slate-400">HR &amp; Payroll</p>
        </div>
      </div>
      <nav className="scroll-thin flex-1 space-y-5 overflow-y-auto px-3 pb-4">
        {nav.map((s) => (
          <div key={s.title}>
            <p className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-widest text-slate-500/90">{s.title}</p>
            <ul className="space-y-0.5">
              {s.items.map((i) => {
                const active = i.path === '/' ? route === '/' : route.startsWith(i.path);
                const count = i.badge ? badges[i.badge] : 0;
                return (
                  <li key={i.path}>
                    <a href={`#${i.path}`} className={cn('flex select-none items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] active:scale-[0.98]', active ? 'bg-white/[0.12] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]' : 'text-slate-300/90 hover:bg-white/[0.06] hover:text-white')}>
                      <i.icon className={cn('h-[18px] w-[18px] transition-colors duration-150', active ? 'text-kraft-400' : 'text-slate-500')} />
                      <span className="flex-1">{i.label}</span>
                      {count > 0 && <span className="rounded-full bg-kraft-500 px-1.5 py-0.5 text-[10px] font-bold text-navy-950 tabular-nums shadow-sm">{count}</span>}
                    </a>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
      <div className="p-3">
        <div className="flex items-center gap-3 rounded-xl border border-white/[0.07] bg-white/[0.04] p-2.5">
          <Avatar name={user.displayName} size={34} />
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-sm font-medium text-white">{user.displayName}</p>
            <p className="text-[11px] text-slate-400">{ROLE_LABEL[user.role]}</p>
          </div>
          <button onClick={() => logout()} title="Keluar" className="rounded-lg p-2 text-slate-400 transition-[transform,background-color,color] duration-150 ease-[var(--ease-out)] hover:bg-white/10 hover:text-white active:scale-[0.96]"><LogOut className="h-4 w-4" /></button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen lg:pl-64">
      <aside className="no-print fixed inset-y-0 left-0 z-30 hidden w-64 lg:block">{sidebar}</aside>
      {mobileNav.mounted && (
        <div className={cn('no-print fixed inset-0 z-40 lg:hidden', mobileNav.visible ? 'pointer-events-auto' : 'pointer-events-none')}>
          <div className={cn('absolute inset-0 bg-slate-900/60 transition-opacity ease-[var(--ease-out)]', mobileNav.visible ? 'opacity-100 duration-[180ms]' : 'opacity-0 duration-[140ms]')} onClick={() => setOpen(false)} />
          <div className={cn('absolute inset-y-0 left-0 w-72 max-w-[85vw] transition-transform ease-[var(--ease-drawer)]', mobileNav.visible ? 'translate-x-0 duration-[240ms]' : '-translate-x-full duration-[160ms]')}>{sidebar}</div>
          <button onClick={() => setOpen(false)} className={cn('absolute right-3 top-3 rounded-lg bg-white/10 p-2 text-white transition-[opacity,transform] duration-150 ease-[var(--ease-out)] active:scale-95', mobileNav.visible ? 'opacity-100' : 'opacity-0')} aria-label="Tutup menu"><X className="h-5 w-5" /></button>
        </div>
      )}
      <header className="no-print sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-slate-900/[0.06] bg-white/75 px-4 backdrop-blur-xl dark:border-white/[0.08] dark:bg-[#0f1624]/80 sm:px-6">
        <button onClick={() => setOpen(true)} className="rounded-xl p-2 text-slate-600 transition-[transform,background-color] duration-150 ease-[var(--ease-out)] hover:bg-slate-100 active:scale-[0.96] dark:text-slate-300 dark:hover:bg-white/10 lg:hidden" aria-label="Buka menu"><Menu className="h-5 w-5" /></button>
        <div className="min-w-0 flex-1 text-sm">
          <span className="text-slate-400">HR &amp; Payroll</span>
          {current && <span className="text-slate-300 dark:text-slate-600"> / </span>}
          <span className="font-semibold tracking-tight text-slate-800 dark:text-slate-100">{current?.label}</span>
        </div>
        {isDemoMode && <Badge tone="amber" className="hidden sm:inline-flex">Mode Demo</Badge>}
        <div className="hidden items-center gap-1.5 rounded-full bg-slate-100/90 px-3 py-1 text-xs font-medium text-slate-600 ring-1 ring-inset ring-slate-900/[0.05] tabular-nums dark:bg-slate-800/90 dark:text-slate-300 dark:ring-white/[0.08] sm:flex">
          <Clock3 className="h-3.5 w-3.5 text-slate-400" />
          {fmtDateId(wib.date, true)} · {wib.time} WIB
        </div>
        <button
          type="button"
          onClick={toggle}
          title={theme === 'dark' ? 'Ganti ke Mode Terang' : 'Ganti ke Mode Gelap'}
          aria-label={theme === 'dark' ? 'Ganti ke Mode Terang' : 'Ganti ke Mode Gelap'}
          className="flex h-8 w-8 select-none items-center justify-center rounded-full bg-slate-100/90 text-slate-600 ring-1 ring-inset ring-slate-900/[0.05] transition-[transform,background-color,color] duration-150 ease-[var(--ease-out)] hover:bg-slate-200/80 hover:text-slate-900 active:scale-[0.96] dark:bg-slate-800 dark:text-amber-300 dark:ring-white/[0.1] dark:hover:bg-slate-700"
        >
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
      </header>
      <main className="mx-auto max-w-[1400px] p-5 sm:p-7">{children}</main>
    </div>
  );
}

export { navigate };
