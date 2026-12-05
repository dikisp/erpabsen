import { useEffect, useState } from 'react';
import { db, type QueryOpts, type Where } from '../services/db';

export interface CollectionState<T> {
  data: T[];
  loading: boolean;
  error: string | null;
}

/**
 * Berlangganan koleksi secara realtime (Firestore onSnapshot / LocalDb).
 * `where = null` → tidak berlangganan (mis. role tidak berhak membaca).
 */
export function useCollection<T extends { id?: string }>(col: string, where?: Where[] | null, opts?: QueryOpts): CollectionState<T> {
  const [state, setState] = useState<CollectionState<T>>({ data: [], loading: true, error: null });
  const key = JSON.stringify([where ?? [], opts ?? null]);
  const skip = where === null;
  useEffect(() => {
    if (skip) {
      setState({ data: [], loading: false, error: null });
      return;
    }
    setState((s) => ({ ...s, loading: true, error: null }));
    return db.subscribe<T>(
      col,
      where ?? undefined,
      (rows) => setState({ data: rows, loading: false, error: null }),
      (e) => setState({ data: [], loading: false, error: e.message }),
      opts,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [col, key, skip]);
  return state;
}
