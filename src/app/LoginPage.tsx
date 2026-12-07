import { useState } from 'react';
import { ArrowRight, Boxes, Fingerprint, Moon, ShieldCheck, Sun, Wallet } from 'lucide-react';
import { Alert, Button, Field, Input } from '@/components/ui';
import { DEMO_USERS, resetDemo } from '@/modules/hr/services/seed';
import { ROLE_LABEL } from '@/modules/hr/constants';
import { useAuth } from './AuthProvider';
import { useTheme } from './theme';

export default function LoginPage() {
  const { mode, loginDemo, loginEmail, error } = useAuth();
  const { theme, toggle } = useTheme();
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await loginEmail(email, pw);
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-screen lg:grid-cols-[1fr_520px]">
      <div className="relative hidden overflow-hidden bg-navy-900 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="absolute -right-24 -top-24 h-96 w-96 rounded-full bg-kraft-500/10 blur-3xl" />
        <div className="absolute -bottom-32 -left-16 h-96 w-96 rounded-full bg-sky-500/10 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-kraft-500 text-navy-900"><Boxes className="h-6 w-6" /></div>
          <div>
            <p className="text-lg font-bold tracking-tight">HOMYPACK ERP</p>
            <p className="text-xs text-slate-400">Modul HR &amp; Payroll</p>
          </div>
        </div>
        <div className="relative max-w-lg">
          <h1 className="text-4xl font-semibold leading-tight tracking-tight">Absensi, lembur, dan gaji mingguan — dalam satu alur yang transparan.</h1>
          <ul className="mt-8 space-y-4 text-slate-300">
            {[
              [Fingerprint, 'Integrasi fingerprint bertahap: simulasi, import CSV/Excel, hingga perangkat nyata.'],
              [Wallet, 'Payroll Senin–Sabtu, dibayar Sabtu — dengan rincian dan slip PDF.'],
              [ShieldCheck, 'Hak akses ditegakkan Firebase Security Rules, bukan sekadar menu.'],
            ].map(([Icon, t], i) => {
              const I = Icon as typeof Wallet;
              return (
                <li key={i} className="flex gap-3 text-sm"><I className="mt-0.5 h-5 w-5 shrink-0 text-kraft-400" />{t as string}</li>
              );
            })}
          </ul>
        </div>
        <p className="relative text-xs text-slate-500">Zona waktu Asia/Jakarta · Hari kerja Senin–Sabtu · 09.00–21.00 WIB</p>
      </div>

      <div className="relative flex items-center justify-center bg-[#f5f6f8] p-5 dark:bg-[#0b0f19] sm:p-10">
        <button
          type="button"
          onClick={toggle}
          title={theme === 'dark' ? 'Ganti ke Mode Terang' : 'Ganti ke Mode Gelap'}
          aria-label={theme === 'dark' ? 'Ganti ke Mode Terang' : 'Ganti ke Mode Gelap'}
          className="absolute right-5 top-5 flex h-9 w-9 select-none items-center justify-center rounded-full bg-white text-slate-600 shadow-sm ring-1 ring-inset ring-slate-900/[0.06] transition-[transform,background-color] duration-150 ease-[var(--ease-out)] hover:bg-slate-100 active:scale-[0.96] dark:bg-slate-800 dark:text-amber-300 dark:ring-white/10 dark:hover:bg-slate-700"
        >
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
        <div className="ui-surface w-full max-w-md rounded-2xl p-6 sm:p-8">
          <div className="mb-6 flex items-center gap-3 lg:hidden">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-kraft-500 text-navy-900"><Boxes className="h-5 w-5" /></div>
            <p className="font-bold">HOMYPACK ERP <span className="font-normal text-slate-500">· HR &amp; Payroll</span></p>
          </div>
          <h2 className="text-2xl font-semibold tracking-tight text-slate-900">Masuk</h2>
          {mode === 'demo' ? (
            <>
              <p className="mt-1 text-sm text-slate-500">Mode demo — pilih peran untuk mencoba. Data tersimpan di browser ini.</p>
              <div className="mt-5 space-y-2.5">
                {DEMO_USERS.map((u) => (
                  <button key={u.uid} onClick={() => loginDemo(u.uid)} className="group flex w-full select-none items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5 text-left shadow-sm transition-[transform,border-color,box-shadow] duration-150 ease-[var(--ease-out)] hover:border-kraft-400 hover:shadow active:scale-[0.98]">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-navy-800 text-sm font-semibold text-white">{u.displayName.split(' ').map((s) => s[0]).slice(0, 2).join('')}</div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-900">{u.label}{u.role !== 'OWNER' && <span className="ml-1.5 font-normal text-slate-500">· {u.displayName}</span>}</p>
                      <p className="truncate text-xs text-slate-500">{u.blurb}</p>
                    </div>
                    <ArrowRight className="h-4 w-4 text-slate-300 transition-[transform,color] duration-150 ease-[var(--ease-out)] group-hover:translate-x-0.5 group-hover:text-kraft-600" />
                  </button>
                ))}
              </div>
              <button onClick={() => confirm('Hapus semua data demo dan buat ulang?') && resetDemo()} className="mt-5 text-xs text-slate-400 underline hover:text-slate-600">Reset data demo</button>
              <Alert className="mt-5" tone="info" title="Ingin memakai Firebase sungguhan?">
                Isi variabel <code>VITE_FIREBASE_*</code> (lihat <code>.env.example</code>) — login berubah menjadi email/kata sandi dan data tersimpan di Firestore.
              </Alert>
            </>
          ) : (
            <form onSubmit={submit} className="mt-5 space-y-4">
              <p className="text-sm text-slate-500">Gunakan akun Firebase Authentication yang sudah didaftarkan Owner.</p>
              {(err || error) && <Alert tone="error">{err || error}</Alert>}
              <Field label="Email" required><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required /></Field>
              <Field label="Kata sandi" required><Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" required /></Field>
              <Button type="submit" loading={busy} className="w-full">Masuk</Button>
              <p className="text-xs text-slate-400">Peran: {Object.values(ROLE_LABEL).join(' · ')}</p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
