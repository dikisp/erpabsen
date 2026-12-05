import { isFirebaseConfigured } from '@/lib/firebase';
import { FirestoreDb } from './firestoreDb';
import { LocalDb } from './localDb';
import type { HrDb } from './types';

export * from './types';
export { LocalDb } from './localDb';

/** Singleton akses data: Firestore bila dikonfigurasi, selain itu penyimpanan lokal (mode demo). */
export const db: HrDb = isFirebaseConfigured ? new FirestoreDb() : new LocalDb();
export const isDemoMode = db.mode === 'local';
