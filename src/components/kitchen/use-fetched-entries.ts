import { useCallback, useEffect, useState } from 'react';
import { fetchKitchenEntries } from '@/lib/pos/kitchen-service';
import type { KitchenEntry, KitchenEntryFilter } from '@/lib/pos/kitchen-types';

type Fetched = {
  /** Null until the first answer for this `key` arrives. */
  entries: KitchenEntry[] | null;
  error: string | null;
  retry: () => void;
  /** Asks again, keeping what is shown until the answer is in. */
  refresh: () => void;
};

/**
 * Entries a screen needs beyond the store's recent ones (task 342): a name's whole statement, or
 * History's older days. `key` names what is asked for (null asks for nothing); `version` is the
 * store's load time, so the list is asked for again after anything is saved, and what is on screen
 * stays until the new answer is in.
 */
export function useFetchedEntries(key: string | null, filter: KitchenEntryFilter, version: number): Fetched {
  const [got, setGot] = useState<{ key: string; entries: KitchenEntry[] | null; error: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (key === null) return undefined;
    let live = true;
    void fetchKitchenEntries(filter).then((res) => {
      if (!live) return;
      setGot((now) => ({ key, entries: res.data ?? (now?.key === key ? now.entries : null), error: res.error }));
    });
    return () => { live = false; };
    // The filter is whatever `key` stands for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, version, attempt]);
  const retry = useCallback(() => { setGot(null); setAttempt((n) => n + 1); }, []);
  const refresh = useCallback(() => setAttempt((n) => n + 1), []);
  const current = key !== null && got?.key === key ? got : null;
  return { entries: current?.entries ?? null, error: current?.error ?? null, retry, refresh };
}
