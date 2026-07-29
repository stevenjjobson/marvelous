import { useMemo } from 'react';
import Fuse, { type IFuseOptions } from 'fuse.js';

// Generic fuzzy-search hook over an array of items. Indexes the keys
// you specify, applies the threshold (looser → more matches, tighter →
// stricter), and returns the matched items in score order. Empty query
// returns the input unchanged so callers can chain filters cleanly.
//
// Defaults match what the MIND triage surface uses (threshold 0.4,
// ignoreLocation true, includeScore true) — sane "loose enough to
// catch typos, tight enough to reject noise" baseline.
//
// Memoizes the Fuse instance against `items` and `keys` reference
// identity, so callers passing a stable `keys` const (e.g. defined at
// module top-level) avoid rebuilding the index on every render. Items
// arrays that change identity each render will rebuild — that's the
// correct behaviour, the indexed corpus changed.

export interface UseFuzzySearchOptions<T> {
  /** Fuse keys config. Module-level const recommended for memoization. */
  keys: IFuseOptions<T>['keys'];
  /** Match threshold 0.0 (exact only) — 1.0 (everything matches). Default 0.4. */
  threshold?: number;
  /** Defaults to true — fewer false negatives on long-field matches. */
  ignoreLocation?: boolean;
}

export function useFuzzySearch<T>(
  items: T[],
  query: string,
  options: UseFuzzySearchOptions<T>,
): T[] {
  const { keys, threshold = 0.4, ignoreLocation = true } = options;

  const fuse = useMemo(() => {
    if (items.length === 0) return null;
    return new Fuse(items, {
      keys,
      threshold,
      ignoreLocation,
      includeScore: true,
    });
  }, [items, keys, threshold, ignoreLocation]);

  return useMemo(() => {
    const q = query.trim();
    if (!q || !fuse) return items;
    return fuse.search(q).map((r) => r.item);
  }, [items, query, fuse]);
}
