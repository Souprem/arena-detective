import type { CandidateList } from '../archive/archiveStore';

/**
 * Prior multiplier for archive lists based on Arena availability: MTGO/paper Pioneer lists may
 * use cards Arena doesn't have (Explorer is a subset). Each distinct main-deck card missing from
 * Arena multiplies the prior by `perMissing`, so near-identical Arena ports still rank well.
 */
export function arenaAvailabilityPrior(arenaNames: Set<string>, perMissing = 0.35): (l: CandidateList) => number {
  const cache = new Map<number, number>();
  return (l) => {
    let f = cache.get(l.id);
    if (f === undefined) {
      let missing = 0;
      for (const name of l.main.keys()) if (!arenaNames.has(name)) missing++;
      f = perMissing ** missing;
      cache.set(l.id, f);
    }
    return f;
  };
}
