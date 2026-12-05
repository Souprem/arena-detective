/** Draw probabilities for my library overlay. */

export interface CardOdds {
  grpId: number;
  remaining: number;
  /** P(next draw is this card). */
  next: number;
  /** P(at least one copy within the next n draws), for n = 1..horizon. */
  within: number[];
}

/** P(at least one of k successes in n draws from N without replacement) = 1 - C(N-k, n) / C(N, n). */
export function atLeastOne(N: number, k: number, n: number): number {
  if (k <= 0 || n <= 0 || N <= 0) return 0;
  if (n > N - k) return 1;
  let pNone = 1;
  for (let i = 0; i < n; i++) pNone *= (N - k - i) / (N - i);
  return 1 - pNone;
}

export function libraryOdds(remaining: Map<number, number>, librarySize: number, horizon = 3): CardOdds[] {
  const out: CardOdds[] = [];
  for (const [grpId, k] of remaining) {
    if (k <= 0) continue;
    const within = Array.from({ length: horizon }, (_, i) => atLeastOne(librarySize, k, i + 1));
    out.push({ grpId, remaining: k, next: librarySize > 0 ? k / librarySize : 0, within });
  }
  return out.sort((a, b) => b.remaining - a.remaining || a.grpId - b.grpId);
}
