import type { CandidateList } from '../archive/archiveStore';
import { finishWeight } from '../archive/weights';

/**
 * Opponent deck inference (see docs/plan.md §5).
 *
 * Each archive list L gets a prior w(L) (recency × finish, optionally scaled by `priorFactor`) and a
 * likelihood for the cards seen so far:
 *   P(S | L) = Π_{c ∈ S} (c ∈ pool(c, L) ? 1 : ε)
 * where pool is L's main deck for cards seen in game 1 and main ∪ sideboard for cards first
 * seen in later games. ε keeps a single off-list flex card from zeroing a list out.
 * Archetype probability = sum of its lists' posteriors.
 */

export interface SeenCards {
  /** Canonical names seen in game 1 (carry over to later games). */
  game1: Iterable<string>;
  /** Canonical names first seen in games 2+ (sideboard cards are possible). */
  later: Iterable<string>;
}

export interface MatchOptions {
  /** Current game number; from game 2 on, sideboard cards appear in "likely" output. */
  gameNumber: number;
  /** "Today" for recency weighting, epoch ms. */
  now?: number;
  /** Recency decay constant in days: weight = exp(-age / tau). */
  tauDays?: number;
  /** Penalty per seen card missing from a list. */
  epsilon?: number;
  /**
   * "Deck not in the archive" hypothesis: its prior as a share of the total list prior, and the
   * likelihood of each seen card under it. Stops a poor best match from reaching ~100%.
   */
  unknownShare?: number;
  unknownCardLikelihood?: number;
  /** Extra prior multiplier per list (e.g. down-weight lists with cards not on Arena). */
  priorFactor?: (l: CandidateList) => number;
  /** Cards ignored as evidence (e.g. basic lands, which say little about the archetype). */
  ignore?: (name: string) => boolean;
  topLists?: number;
  topCards?: number;
}

export interface ArchetypeProb {
  archetype: string;
  probability: number;
  lists: number;
}

export interface ListMatch {
  id: number;
  archetype: string;
  probability: number;
  url: string;
  site: string;
  eventName: string | null;
  eventDate: string | null;
  finish: string | null;
  /** How many of the seen (non-ignored) cards this list contains. */
  seenInList: number;
  seenTotal: number;
}

export interface LikelyCard {
  name: string;
  /** Posterior-weighted share of lists that play the card (0..1). */
  probability: number;
  /** Average copies among lists that play it. */
  avgCopies: number;
}

export interface OpponentAnalysis {
  archetypes: ArchetypeProb[];
  lists: ListMatch[];
  likelyUnseen: LikelyCard[];
  likelySideboard: LikelyCard[];
  /** Number of candidate lists considered. */
  candidates: number;
  /** True when no seen card has been matched yet, so output is just the metagame prior. */
  priorOnly: boolean;
  /** Probability that the opponent's deck isn't represented in the archive. */
  unknownProbability: number;
}

const BASICS = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Wastes']);
export const isBasicLand = (name: string) => BASICS.has(name) || /^Snow-Covered /.test(name);

export function analyzeOpponent(candidates: CandidateList[], seen: SeenCards, opts: MatchOptions): OpponentAnalysis {
  const now = opts.now ?? Date.now();
  const tau = opts.tauDays ?? 10;
  const logEps = Math.log(opts.epsilon ?? 0.02);
  const ignore = opts.ignore ?? isBasicLand;
  const g1 = [...new Set(seen.game1)].filter((c) => !ignore(c));
  const g1Set = new Set(g1);
  const later = [...new Set(seen.later)].filter((c) => !ignore(c) && !g1Set.has(c));
  const seenAll = new Set([...g1, ...later]);

  if (!candidates.length) {
    return { archetypes: [], lists: [], likelyUnseen: [], likelySideboard: [], candidates: 0, priorOnly: true, unknownProbability: 1 };
  }

  // Unnormalized log posteriors.
  const logPrior = candidates.map((l) => {
    const age = l.eventDate ? Math.max(0, (now - Date.parse(l.eventDate)) / 86400_000) : 30;
    return -age / tau + Math.log(finishWeight(l.finish)) + Math.log(Math.max(1e-9, opts.priorFactor?.(l) ?? 1));
  });
  const logPost = candidates.map((l, i) => {
    let lp = logPrior[i]!;
    for (const c of g1) if (!l.main.has(c)) lp += logEps;
    for (const c of later) if (!l.main.has(c) && !l.side.has(c)) lp += logEps;
    return lp;
  });
  const maxPrior = Math.max(...logPrior);
  const logPriorMass = maxPrior + Math.log(logPrior.reduce((a, lp) => a + Math.exp(lp - maxPrior), 0));
  const logUnknown =
    logPriorMass + Math.log(opts.unknownShare ?? 0.1) + seenAll.size * Math.log(opts.unknownCardLikelihood ?? 0.15);
  const max = Math.max(...logPost, logUnknown);
  const unnorm = logPost.map((lp) => Math.exp(lp - max));
  const unknownUnnorm = Math.exp(logUnknown - max);
  const z = unnorm.reduce((a, b) => a + b, 0) + unknownUnnorm;
  const post = unnorm.map((p) => p / z);
  const unknownProbability = seenAll.size ? unknownUnnorm / z : 0;
  // Before any evidence, show the plain metagame (no "unknown" mass).
  if (!seenAll.size) {
    const zl = unnorm.reduce((a, b) => a + b, 0);
    for (let i = 0; i < post.length; i++) post[i] = unnorm[i]! / zl;
  }

  // Archetypes.
  const arch = new Map<string, { p: number; n: number }>();
  candidates.forEach((l, i) => {
    const a = arch.get(l.archetype) ?? { p: 0, n: 0 };
    a.p += post[i]!;
    a.n++;
    arch.set(l.archetype, a);
  });
  const archetypes = [...arch]
    .map(([archetype, a]) => ({ archetype, probability: a.p, lists: a.n }))
    .sort((x, y) => y.probability - x.probability);

  // Individual lists.
  const order = candidates.map((_, i) => i).sort((a, b) => post[b]! - post[a]!);
  const lists: ListMatch[] = order.slice(0, opts.topLists ?? 10).map((i) => {
    const l = candidates[i]!;
    const inList = [...seenAll].filter((c) => l.main.has(c) || l.side.has(c)).length;
    return {
      id: l.id,
      archetype: l.archetype,
      probability: post[i]!,
      url: l.url,
      site: l.site,
      eventName: l.eventName,
      eventDate: l.eventDate,
      finish: l.finish,
      seenInList: inList,
      seenTotal: seenAll.size,
    };
  });

  // Likely cards: inclusion rate and average copies among the matching lists (conditional on the
  // deck being one of them, so the unknown mass doesn't shrink every percentage).
  const listMass = post.reduce((a, b) => a + b, 0) || 1;
  const accumulate = (board: 'main' | 'side') => {
    const acc = new Map<string, { p: number; copies: number }>();
    candidates.forEach((l, i) => {
      const w = post[i]! / listMass;
      if (w < 1e-6) return;
      for (const [name, qty] of l[board]) {
        const a = acc.get(name) ?? { p: 0, copies: 0 };
        a.p += w;
        a.copies += w * qty;
        acc.set(name, a);
      }
    });
    return [...acc]
      .filter(([name]) => !seenAll.has(name))
      .map(([name, a]) => ({ name, probability: a.p, avgCopies: a.copies / a.p }))
      .sort((x, y) => y.probability - x.probability || y.avgCopies - x.avgCopies)
      .slice(0, opts.topCards ?? 15);
  };

  return {
    archetypes,
    lists,
    likelyUnseen: accumulate('main').filter((c) => !isBasicLand(c.name)),
    likelySideboard: opts.gameNumber >= 2 || later.length ? accumulate('side') : [],
    candidates: candidates.length,
    priorOnly: seenAll.size === 0,
    unknownProbability,
  };
}

/**
 * Labels one of my decks with an archive archetype by main-deck overlap.
 * Similarity to a list = Σ min(myQty, listQty) / max(mySize, listSize). An archetype's score
 * is the mean of its 3 best-matching lists; below `threshold` the deck is "Unknown".
 */
export function classifyDeck(
  myMain: Map<string, number>,
  candidates: CandidateList[],
  threshold = 0.45,
): { archetype: string | null; score: number; runnerUp: { archetype: string; score: number } | null } {
  const mySize = [...myMain.values()].reduce((a, b) => a + b, 0);
  const byArch = new Map<string, number[]>();
  for (const l of candidates) {
    let overlap = 0;
    let size = 0;
    for (const [name, qty] of l.main) {
      size += qty;
      overlap += Math.min(qty, myMain.get(name) ?? 0);
    }
    const sim = overlap / Math.max(mySize, size, 1);
    const xs = byArch.get(l.archetype) ?? [];
    xs.push(sim);
    byArch.set(l.archetype, xs);
  }
  const scored = [...byArch]
    .map(([archetype, sims]) => {
      const top = sims.sort((a, b) => b - a).slice(0, 3);
      return { archetype, score: top.reduce((a, b) => a + b, 0) / top.length };
    })
    .sort((a, b) => b.score - a.score);
  const best = scored[0];
  return {
    archetype: best && best.score >= threshold ? best.archetype : null,
    score: best?.score ?? 0,
    runnerUp: scored[1] ?? null,
  };
}
