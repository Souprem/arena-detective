/**
 * How much a list's finish says about the metagame. A winning list is better evidence of what
 * people play (and what works) than a 9th place. Used as a prior multiplier in opponent matching.
 */

export type FinishTier = 'win' | 'top8' | 'league' | 'other';

/**
 * Classifies the finish strings the sources use:
 * - MTGO: "1st", "2nd", "Top 4", "Top 8", "9th", "5-0" (leagues)
 * - MTGTop8: "1", "2", "3-4", "5-8", "9-16"
 * - mtgdecks: "1st (8-1)", "Top4 (6-2)", "5-0"
 */
export function finishTier(finish: string | null | undefined): FinishTier {
  const f = (finish ?? '').trim().toLowerCase();
  if (!f) return 'other';
  if (/^1(st)?\b(?!-)/.test(f) || f === 'winner') return 'win';
  if (/^(2(nd)?|3(rd)?|4th|[5-8]th)\b(?!-[0-9]{2})/.test(f) || /^top ?[248]\b/.test(f) || /^(3-4|5-8)$/.test(f)) return 'top8';
  if (/^5-0\b/.test(f)) return 'league';
  return 'other';
}

export const FINISH_WEIGHT: Record<FinishTier, number> = { win: 1.6, top8: 1.3, league: 1.0, other: 0.8 };

export function finishWeight(finish: string | null | undefined): number {
  return FINISH_WEIGHT[finishTier(finish)];
}
