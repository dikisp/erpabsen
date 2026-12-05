import { Component, useEffect, useState, type ReactNode } from 'react';
import { Boxes } from 'lucide-react';
import { Alert, Button, Spinner, ToastProvider } from '@/components/ui';
import { AuthProvider, useAuth } from '@/app/AuthProvider';
import LoginPage from '@/app/LoginPage';
import Shell from '@/app/Shell';
import { useRoute } from '@/app/router';
import { HrProvider } from '@/modules/hr/hooks/HrProvider';
import HrModule from '@/modules/hr/HrModule';
import EmployeePortalPage from '@/modules/hr/pages/EmployeePortalPage';
import { ensureSeeded } from '@/modules/hr/services/seed';

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="mx-auto max-w-xl p-8">
          <Alert tone="error" title="Terjadi kesalahan aplikasi">
            <p className="font-mono text-xs">{this.state.error.message}</p>
            <Button className="mt-3" size="sm" onClick={() => location.reload()}>Muat ulang halaman</Button>
          </Alert>
        </div>
      );
    }
    return this.props.children;
  }
}

function Gate() {
  const { user, loading } = useAuth();
  if (loading) return <Spinner label="Memeriksa sesi…" />;
  if (!user) return <LoginPage />;
  return (
    <HrProvider user={user}>
      <Shell>
        <HrModule />
      </Shell>
    </HrProvider>
  );
}

/**
 * Entry aplikasi HOMYPACK ERP — modul HR & Payroll.
 * (Repositori awal berupa template kosong; shell ERP minimal berada di src/app dan dapat diganti
 *  dengan shell/routing ERP utama — cukup render <HrModule /> di dalam HrProvider.)
 */
export default function App() {
  const route = useRoute();
  const [ready, setReady] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    ensureSeeded().then(() => setReady(true)).catch((e) => setErr((e as Error).message));
  }, []);
  if (err) return <div className="mx-auto max-w-xl p-8"><Alert tone="error" title="Gagal menyiapkan data awal">{err}</Alert></div>;
  if (!ready) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-navy-900 text-slate-300">
        <div className="flex h-12 w-12 animate-pulse items-center justify-center rounded-xl bg-kraft-500 text-navy-900"><Boxes className="h-6 w-6" /></div>
        <p className="text-sm">Menyiapkan data HOMYPACK…</p>
      </div>
    );
  }
  const portalToken = route.startsWith('/portal/') ? route.slice('/portal/'.length).split(/[/?#]/)[0] : '';
  if (portalToken) {
    return (
      <ErrorBoundary>
        <ToastProvider>
          <EmployeePortalPage token={portalToken} />
        </ToastProvider>
      </ErrorBoundary>
    );
  }
  return (
    <ErrorBoundary>
      <ToastProvider>
        <AuthProvider>
          <Gate />
        </AuthProvider>
      </ToastProvider>
    </ErrorBoundary>
  );
}
