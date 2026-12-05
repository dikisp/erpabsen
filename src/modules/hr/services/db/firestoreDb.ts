import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  initializeFirestore,
  limit as fsLimit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where as fsWhere,
  writeBatch,
  type Firestore,
  type QueryConstraint,
} from 'firebase/firestore';
import { getFirebaseApp } from '@/lib/firebase';
import { SERVER_TS, type BatchOp, type Doc, type HrDb, type HrTx, type QueryOpts, type Where } from './types';

/** Mengganti sentinel SERVER_TS → serverTimestamp() (tidak berlaku di dalam array). */
function toFs(v: unknown): unknown {
  if (v === SERVER_TS) return serverTimestamp();
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object' && !(v instanceof Timestamp)) return Object.fromEntries(Object.entries(v as Doc).map(([k, x]) => [k, toFs(x)]));
  return v;
}

/** Timestamp Firestore → ISO string agar seragam dengan mode lokal. */
function fromFs(v: unknown): unknown {
  if (v instanceof Timestamp) return v.toDate().toISOString();
  if (Array.isArray(v)) return v.map(fromFs);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Doc).map(([k, x]) => [k, fromFs(x)]));
  return v;
}

const withId = <T>(id: string, data: Doc): T => ({ ...(fromFs(data) as Doc), id }) as T;

export class FirestoreDb implements HrDb {
  readonly mode = 'firestore' as const;
  private fs: Firestore;

  constructor() {
    this.fs = initializeFirestore(getFirebaseApp(), { ignoreUndefinedProperties: true });
  }

  private q(col: string, wh?: Where[], opts?: QueryOpts) {
    const cs: QueryConstraint[] = (wh ?? []).map((w) => fsWhere(w.field, w.op, w.value));
    if (opts?.orderBy) cs.push(orderBy(opts.orderBy.field, opts.orderBy.dir));
    if (opts?.limit) cs.push(fsLimit(opts.limit));
    return query(collection(this.fs, col), ...cs);
  }

  async get<T>(col: string, id: string) {
    const s = await getDoc(doc(this.fs, col, id));
    return s.exists() ? withId<T>(s.id, s.data()) : null;
  }

  async list<T>(col: string, wh?: Where[]) {
    const s = await getDocs(this.q(col, wh));
    return s.docs.map((d) => withId<T>(d.id, d.data()));
  }

  subscribe<T>(col: string, wh: Where[] | undefined, cb: (rows: T[]) => void, onError?: (e: Error) => void, opts?: QueryOpts) {
    return onSnapshot(
      this.q(col, wh, opts),
      (s) => cb(s.docs.map((d) => withId<T>(d.id, d.data()))),
      (e) => onError?.(e),
    );
  }

  async set(col: string, id: string, data: Doc, merge?: boolean) {
    await setDoc(doc(this.fs, col, id), toFs(data) as Doc, { merge: !!merge });
  }

  async update(col: string, id: string, patch: Doc) {
    await updateDoc(doc(this.fs, col, id), toFs(patch) as Doc);
  }

  async remove(col: string, id: string) {
    await deleteDoc(doc(this.fs, col, id));
  }

  async createIfAbsent(col: string, id: string, data: Doc) {
    const ref = doc(this.fs, col, id);
    return runTransaction(this.fs, async (tx) => {
      const s = await tx.get(ref);
      if (s.exists()) return false;
      tx.set(ref, toFs(data) as Doc);
      return true;
    });
  }

  async transaction<R>(fn: (tx: HrTx) => Promise<R>): Promise<R> {
    return runTransaction(this.fs, async (t) => {
      const tx: HrTx = {
        get: async <T>(col: string, id: string) => {
          const s = await t.get(doc(this.fs, col, id));
          return s.exists() ? withId<T>(s.id, s.data()) : null;
        },
        set: (col, id, data, merge) => void t.set(doc(this.fs, col, id), toFs(data) as Doc, { merge: !!merge }),
        update: (col, id, patch) => void t.update(doc(this.fs, col, id), toFs(patch) as Doc),
        delete: (col, id) => void t.delete(doc(this.fs, col, id)),
      };
      return fn(tx);
    });
  }

  async batch(ops: BatchOp[]) {
    for (let i = 0; i < ops.length; i += 400) {
      const b = writeBatch(this.fs);
      for (const o of ops.slice(i, i + 400)) {
        const ref = doc(this.fs, o.col, o.id);
        if (o.op === 'set') b.set(ref, toFs(o.data) as Doc, { merge: !!o.merge });
        else b.delete(ref);
      }
      await b.commit();
    }
  }
}
