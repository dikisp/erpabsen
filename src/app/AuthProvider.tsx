import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { GoogleAuthProvider, getAuth, onAuthStateChanged, sendPasswordResetEmail, signInWithEmailAndPassword, signInWithPopup, signOut } from 'firebase/auth';
import { isFirebaseConfigured, getFirebaseApp } from '@/lib/firebase';
import { db, COL } from '@/modules/hr/services/db';
import { DEMO_USERS } from '@/modules/hr/services/seed';
import type { HrUser, Role } from '@/modules/hr/types';

interface AuthCtx {
  user: HrUser | null;
  loading: boolean;
  mode: 'demo' | 'firebase';
  error: string | null;
  loginDemo: (uid: string) => void;
  loginEmail: (email: string, password: string) => Promise<void>;
  loginGoogle: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthCtx | null>(null);
export const useAuth = () => {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth di luar AuthProvider');
  return v;
};

const DEMO_KEY = 'hmp_demo_user';

interface UserDoc {
  displayName?: string;
  email?: string;
  role?: Role;
  employeeId?: string | null;
  departmentId?: string | null;
  active?: boolean;
}

/**
 * Autentikasi: Firebase Authentication (email/password) bila dikonfigurasi — peran dibaca dari `users/{uid}`
 * (peran ditegakkan oleh Security Rules, bukan hanya UI). Tanpa konfigurasi → mode demo dengan 5 peran contoh.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<HrUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isFirebaseConfigured) {
      const saved = localStorage.getItem(DEMO_KEY);
      const u = DEMO_USERS.find((d) => d.uid === saved);
      setUser(u ?? null);
      setLoading(false);
      return;
    }
    return onAuthStateChanged(getAuth(getFirebaseApp()), async (fb) => {
      if (!fb) {
        setUser(null);
        setLoading(false);
        return;
      }
      try {
        const prof = await db.get<UserDoc>(COL.users, fb.uid);
        const role = (typeof prof?.role === 'string' ? prof.role.trim() : '') as Role;
        const validRoles: Role[] = ['OWNER', 'ADMIN_HR', 'FINANCE', 'KEPALA_BAGIAN', 'EMPLOYEE'];
        if (!prof || !validRoles.includes(role) || prof.active === false) {
          setError('Akun Anda belum memiliki peran HR yang valid atau dinonaktifkan. Hubungi Owner.');
          await signOut(getAuth(getFirebaseApp()));
          setUser(null);
        } else {
          setError(null);
          setUser({ uid: fb.uid, email: fb.email ?? '', displayName: prof.displayName ?? fb.displayName ?? fb.email ?? 'Pengguna', role, employeeId: prof.employeeId ?? null, departmentId: prof.departmentId ?? null });
        }
      } catch (e) {
        setError((e as Error).message);
        setUser(null);
      }
      setLoading(false);
    });
  }, []);

  const loginDemo = useCallback((uid: string) => {
    const u = DEMO_USERS.find((d) => d.uid === uid);
    if (!u) return;
    localStorage.setItem(DEMO_KEY, uid);
    setUser(u);
  }, []);

  const loginEmail = useCallback(async (email: string, password: string) => {
    setError(null);
    try {
      await signInWithEmailAndPassword(getAuth(getFirebaseApp()), email.trim(), password);
    } catch {
      throw new Error('Email atau kata sandi salah.');
    }
  }, []);

  const loginGoogle = useCallback(async () => {
    setError(null);
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      await signInWithPopup(getAuth(getFirebaseApp()), provider);
    } catch (e) {
      const code = (e as { code?: string })?.code ?? '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
      if (code === 'auth/popup-blocked') {
        throw new Error('Popup login Google diblokir browser. Izinkan popup lalu coba lagi.');
      }
      throw new Error('Gagal masuk dengan Google. Pastikan provider Google aktif di Firebase Console.');
    }
  }, []);

  const resetPassword = useCallback(async (email: string) => {
    const clean = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      throw new Error('Masukkan alamat email yang valid terlebih dahulu.');
    }
    try {
      await sendPasswordResetEmail(getAuth(getFirebaseApp()), clean);
    } catch (e) {
      const code = (e as { code?: string })?.code ?? '';
      if (code === 'auth/too-many-requests') {
        throw new Error('Terlalu banyak permintaan reset. Coba lagi beberapa menit lagi.');
      }
      throw new Error('Gagal mengirim email reset kata sandi.');
    }
  }, []);

  const logout = useCallback(async () => {
    if (isFirebaseConfigured) await signOut(getAuth(getFirebaseApp()));
    localStorage.removeItem(DEMO_KEY);
    setUser(null);
    window.location.hash = '/';
  }, []);

  const value = useMemo(() => ({ user, loading, mode: (isFirebaseConfigured ? 'firebase' : 'demo') as 'demo' | 'firebase', error, loginDemo, loginEmail, loginGoogle, resetPassword, logout }), [user, loading, error, loginDemo, loginEmail, loginGoogle, resetPassword, logout]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
