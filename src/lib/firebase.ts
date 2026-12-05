import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';

/**
 * Konfigurasi Firebase dibaca dari environment Vite (lihat .env.example).
 * Bila tidak diisi, aplikasi berjalan dalam MODE DEMO (data lokal di browser) dengan
 * antarmuka data yang sama persis seperti Firestore.
 */
const cfg = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
};

export const isFirebaseConfigured = Boolean(cfg.apiKey && cfg.projectId && cfg.appId);
/** Di mode Firebase, aksi payroll (hitung, ajukan, setujui, bayar) dijalankan oleh Cloud Functions — Rules menolak tulis dari klien. */
export const useCloudFunctions = isFirebaseConfigured && import.meta.env.VITE_HR_USE_FUNCTIONS !== 'false';

let _app: FirebaseApp | null = null;
export function getFirebaseApp(): FirebaseApp {
  if (!isFirebaseConfigured) throw new Error('Firebase belum dikonfigurasi (VITE_FIREBASE_* kosong).');
  if (!_app) _app = getApps()[0] ?? initializeApp(cfg as Record<string, string>);
  return _app;
}

/**
 * Membuat akun Firebase Auth baru melalui secondary app agar sesi Owner yang sedang login
 * tidak tertimpa/keluar (bekerja di paket Spark tanpa Cloud Functions).
 */
export async function createSecondaryAuthUser(email: string, password: string): Promise<string> {
  if (!isFirebaseConfigured) throw new Error('Firebase belum dikonfigurasi.');
  const { createUserWithEmailAndPassword, getAuth, signOut } = await import('firebase/auth');
  const name = 'hmp-user-creator';
  const secApp = getApps().find((a) => a.name === name) ?? initializeApp(cfg as Record<string, string>, name);
  const secAuth = getAuth(secApp);
  try {
    const cred = await createUserWithEmailAndPassword(secAuth, email.trim(), password);
    return cred.user.uid;
  } catch (e) {
    const code = (e as { code?: string })?.code ?? '';
    if (code === 'auth/email-already-in-use') throw new Error('Email sudah terdaftar di Firebase Authentication.');
    if (code === 'auth/weak-password') throw new Error('Password terlalu lemah (minimal 6 karakter).');
    if (code === 'auth/invalid-email') throw new Error('Format email tidak valid.');
    throw new Error(e instanceof Error ? e.message : 'Gagal membuat akun Authentication.');
  } finally {
    await signOut(secAuth).catch(() => undefined);
  }
}
