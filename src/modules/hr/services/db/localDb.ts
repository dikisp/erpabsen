import { SERVER_TS, type BatchOp, type Doc, type HrDb, type HrTx, type QueryOpts, type Where } from './types';

const KEY = 'hmp_hr_db_v1';
type Store = Record<string, Record<string, Doc>>;

function resolveTs(v: unknown, now: string): unknown {
  if (v === SERVER_TS) return now;
  if (Array.isArray(v)) return v.map((x) => resolveTs(x, now));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Doc).map(([k, x]) => [k, resolveTs(x, now)]));
  return v;
}

function matches(doc: Doc, where?: Where[]): boolean {
  if (!where?.length) return true;
  return where.every((w) => {
    const v = doc[w.field] as never;
    switch (w.op) {
      case '==': return v === w.value;
      case '>=': return v !== undefined && v !== null && v >= (w.value as never);
      case '<=': return v !== undefined && v !== null && v <= (w.value as never);
      case 'in': return (w.value as unknown[]).includes(v);
    }
  });
}

/** Penyimpanan lokal (localStorage) dengan semantik yang meniru Firestore — untuk mode demo & pengujian. */
export class LocalDb implements HrDb {
  readonly mode = 'local' as const;
  private store: Store = {};
  private subs = new Set<{ col: string; where?: Where[]; cb: (rows: never[]) => void }>();
  private lock: Promise<unknown> = Promise.resolve();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) this.store = JSON.parse(raw) as Store;
    } catch {
      this.store = {};
    }
    if (typeof window !== 'undefined') window.addEventListener('pagehide', () => this.flush());
  }

  private flush() {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null;
    try {
      localStorage.setItem(KEY, JSON.stringify(this.store));
    } catch (e) {
      console.warn('[LocalDb] gagal menyimpan ke localStorage', e);
    }
  }

  private schedulePersist() {
    if (!this.persistTimer) this.persistTimer = setTimeout(() => this.flush(), 150);
  }

  private rows<T>(col: string, where?: Where[]): T[] {
    return Object.values(this.store[col] ?? {}).filter((d) => matches(d, where)) as T[];
  }

  private notify(cols: Iterable<string>) {
    const set = new Set(cols);
    this.schedulePersist();
    for (const s of this.subs) if (set.has(s.col)) s.cb(this.rows(s.col, s.where) as never[]);
  }

  private put(col: string, id: string, data: Doc, merge: boolean | undefined, now: string) {
    const resolved = resolveTs(data, now) as Doc;
    const prev = this.store[col]?.[id];
    (this.store[col] ??= {})[id] = merge && prev ? { ...prev, ...resolved } : { ...resolved };
  }

  async get<T>(col: string, id: string): Promise<T | null> {
    return (this.store[col]?.[id] as T) ?? null;
  }

  async list<T>(col: string, where?: Where[]): Promise<T[]> {
    return this.rows<T>(col, where);
  }

  subscribe<T>(col: string, where: Where[] | undefined, cb: (rows: T[]) => void, _onError?: (e: Error) => void, opts?: QueryOpts): () => void {
    const shape = (rows: T[]): T[] => {
      if (!opts) return rows;
      let r = rows;
      if (opts.orderBy) {
        const { field, dir } = opts.orderBy;
        r = [...r].sort((a, b) => String((a as Doc)[field] ?? '').localeCompare(String((b as Doc)[field] ?? '')) * (dir === 'desc' ? -1 : 1));
      }
      return opts.limit ? r.slice(0, opts.limit) : r;
    };
    const sub = { col, where, cb: ((rows: T[]) => cb(shape(rows))) as (rows: never[]) => void };
    this.subs.add(sub);
    Promise.resolve().then(() => this.subs.has(sub) && sub.cb(this.rows<T>(col, where) as never[]));
    return () => this.subs.delete(sub);
  }

  async set(col: string, id: string, data: Doc, merge?: boolean) {
    this.put(col, id, data, merge, new Date().toISOString());
    this.notify([col]);
  }

  async update(col: string, id: string, patch: Doc) {
    if (!this.store[col]?.[id]) throw new Error(`Dokumen ${col}/${id} tidak ditemukan.`);
    this.put(col, id, patch, true, new Date().toISOString());
    this.notify([col]);
  }

  async remove(col: string, id: string) {
    if (this.store[col]) delete this.store[col][id];
    this.notify([col]);
  }

  async createIfAbsent(col: string, id: string, data: Doc) {
    if (this.store[col]?.[id]) return false;
    this.put(col, id, data, false, new Date().toISOString());
    this.notify([col]);
    return true;
  }

  async batch(ops: BatchOp[]) {
    const now = new Date().toISOString();
    const cols = new Set<string>();
    for (const o of ops) {
      cols.add(o.col);
      if (o.op === 'set') this.put(o.col, o.id, o.data, o.merge, now);
      else if (this.store[o.col]) delete this.store[o.col][o.id];
    }
    this.notify(cols);
  }

  /** Transaksi serial (antrian) — pembacaan & penulisan atomik dalam satu thread. */
  transaction<R>(fn: (tx: HrTx) => Promise<R>): Promise<R> {
    const run = async (): Promise<R> => {
      const ops: BatchOp[] = [];
      const tx: HrTx = {
        get: async <T>(col: string, id: string) => (this.store[col]?.[id] as T) ?? null,
        set: (col, id, data, merge) => void ops.push({ op: 'set', col, id, data, merge }),
        update: (col, id, patch) => void ops.push({ op: 'set', col, id, data: patch, merge: true }),
        delete: (col, id) => void ops.push({ op: 'delete', col, id }),
      };
      const result = await fn(tx);
      await this.batch(ops);
      return result;
    };
    const next = this.lock.then(run, run);
    this.lock = next.catch(() => undefined);
    return next;
  }

  reset() {
    this.store = {};
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* abaikan */
    }
  }
}
