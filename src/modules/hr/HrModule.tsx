import type { ComponentType } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useRoute } from '@/app/router';
import { visibleNav } from '@/app/Shell';
import { EmptyState } from '@/components/ui';
import { useHr } from './hooks/HrProvider';
import AttendancePage from './pages/AttendancePage';
import AuditPage from './pages/AuditPage';
import CorrectionsPage from './pages/CorrectionsPage';
import DashboardPage from './pages/DashboardPage';
import DevicesPage from './pages/DevicesPage';
import EmployeesPage from './pages/EmployeesPage';
import LeavePage from './pages/LeavePage';
import OvertimePage from './pages/OvertimePage';
import PayrollPage from './pages/PayrollPage';
import ReportsPage from './pages/ReportsPage';
import SchedulesPage from './pages/SchedulesPage';
import SettingsPage from './pages/SettingsPage';
import SlipsPage from './pages/SlipsPage';

const ROUTES: Record<string, ComponentType> = {
  '/': DashboardPage,
  '/employees': EmployeesPage,
  '/attendance': AttendancePage,
  '/corrections': CorrectionsPage,
  '/leave': LeavePage,
  '/overtime': OvertimePage,
  '/payroll': PayrollPage,
  '/slips': SlipsPage,
  '/reports': ReportsPage,
  '/devices': DevicesPage,
  '/schedules': SchedulesPage,
  '/settings': SettingsPage,
  '/audit': AuditPage,
};

/**
 * Entry modul HR & Payroll. Untuk dipasang di ERP utama: render <HrModule /> di dalam <HrProvider user={...}>,
 * lalu petakan rute `/hr/*` ke komponen ini (rute di sini relatif).
 * Penjaga rute di bawah hanya untuk UX — penegakan hak akses sebenarnya ada di service + Firestore Rules.
 */
export default function HrModule() {
  const route = useRoute();
  const { can, user } = useHr();
  const allowed = new Set(visibleNav(can, user.role).flatMap((s) => s.items.map((i) => i.path)));
  const key = route === '/' ? '/' : Object.keys(ROUTES).find((p) => p !== '/' && route.startsWith(p)) ?? '/';
  if (!allowed.has(key)) {
    return <EmptyState icon={<ShieldAlert className="h-6 w-6" />} title="Akses ditolak" hint="Peran Anda tidak memiliki izin untuk membuka halaman ini." />;
  }
  const Page = ROUTES[key] ?? DashboardPage;
  return <Page />;
}
