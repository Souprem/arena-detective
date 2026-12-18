/**
 * Metagame summary for the Meta page: archetype shares weighted by finish, their trend, core cards
 * and best recent lists. Pure: takes stored lists and a card-info lookup.
 */
import type { TypedCard } from '../../shared/cardTypes';
import type { CandidateList } from './archiveStore';
import { finishTier, FINISH_WEIGHT, type FinishTier } from './weights';

export type MetaWindow = 7 | 14 | 30;
export type MetaSource = 'all' | 'mtgo' | 'paper';

export interface MetaArchetype {
  name: string;
  /** WUBRG letters of the colors its core cards cost. */
  colors: string;
  /** The card that best stands for the archetype (shown as its art), or null. */
  keyCard: string | null;
  /** Finish-weighted share of the window (0..1). */
  share: number;
  /** Share over the last 7 days minus the share over the 7 days before (percentage points as 0..1). */
  delta: number | null;
  lists: number;
  top8: number;
  wins: number;
  leagues: number;
}

export interface MetaSummary {
  lists: number;
  events: number;
  archetypes: MetaArchetype[];
}

export interface MetaCard extends Omit<TypedCard, 'name'> {
  name: string;
  /** Share of the archetype's lists that play it. */
  playRate: number;
  /** Average copies among lists that play it. */
  avgCopies: number;
}

export interface MetaListRef {
  id: number;
  site: string;
  url: string;
  eventName: string | null;
  eventDate: string | null;
  finish: string | null;
  tier: FinishTier;
  player: string | null;
  online: boolean;
}

export interface MetaArchetypeDetail {
  name: string;
  lists: number;
  main: MetaCard[];
  side: MetaCard[];
  top: MetaListRef[];
}

type Info = (name: string) => Omit<TypedCard, 'name'>;

const DAY_MS = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** MTGO results, whichever site the list came from (mtgtop8 mirrors MTGO events as "MTGO …"). */
export function isOnline(l: Pick<CandidateList, 'site' | 'eventName'>): boolean {
  return l.site === 'mtgo' || /^mtgo\b/i.test(l.eventName ?? '');
}

const norm = (p: string | null | undefined) => (p ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Lists in the window for a source, with mtgtop8's copies of MTGO results dropped when the official
 * list (same player, same day) is there: the copies differ slightly, so content dedupe misses them.
 */
export function metaLists(all: CandidateList[], window: MetaWindow, source: MetaSource, now = Date.now()): CandidateList[] {
  const since = isoDay(now - window * DAY_MS);
  const official = new Set(all.filter((l) => l.site === 'mtgo').map((l) => `${norm(l.player)} ${l.eventDate}`));
  return all.filter((l) => {
    if (!l.eventDate || l.eventDate < since) return false;
    const online = isOnline(l);
    if (source === 'mtgo' && !online) return false;
    if (source === 'paper' && online) return false;
    if (l.site !== 'mtgo' && online && official.has(`${norm(l.player)} ${l.eventDate}`)) return false;
    return true;
  });
}

const weight = (l: CandidateList) => FINISH_WEIGHT[finishTier(l.finish)];

/** Colors an archetype's core (≥50%) non-land cards cost. */
function colorsOf(lists: CandidateList[], info: Info): string {
  const seen = new Map<string, number>();
  for (const l of lists) for (const name of l.main.keys()) seen.set(name, (seen.get(name) ?? 0) + 1);
  const colors = new Set<string>();
  for (const [name, n] of seen) {
    if (n / lists.length < 0.5) continue;
    for (const sym of info(name).mana ?? []) for (const c of 'WUBRG') if (sym.includes(c)) colors.add(c);
  }
  return [...'WUBRG'].filter((c) => colors.has(c)).join('');
}

/** Share of lists playing each main-deck card. */
function playRates(lists: CandidateList[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const l of lists) for (const name of l.main.keys()) m.set(name, (m.get(name) ?? 0) + 1);
  for (const [k, n] of m) m.set(k, n / (lists.length || 1));
  return m;
}

/**
 * The archetype's signature card: a non-land most of its lists play that the rest of the format
 * mostly doesn't. A card the archetype is named after ("Amalia Combo" → Amalia Benavides Aguirre)
 * wins outright.
 */
function keyCardOf(name: string, lists: CandidateList[], rest: Map<string, number>, info: Info): string | null {
  const words = new Set(name.toLowerCase().split(/[^a-z']+/).filter((w) => w.length > 3));
  let best: string | null = null;
  let bestScore = -Infinity;
  for (const [card, rate] of playRates(lists)) {
    if (rate < 0.5 || info(card).group === 'Lands') continue;
    const first = card.toLowerCase().split(/[ ,]+/)[0] ?? '';
    const named = words.has(first) ? 1 : 0;
    const score = named * 2 + rate - (rest.get(card) ?? 0) + info(card).cmc * 0.01;
    if (score > bestScore) (best = card), (bestScore = score);
  }
  return best;
}

export function metaSummary(all: CandidateList[], window: MetaWindow, source: MetaSource, info: Info, now = Date.now()): MetaSummary {
  const lists = metaLists(all, window, source, now);
  // The trend compares the last 7 days with the 7 before, whatever the window.
  const trend = metaLists(all, 14, source, now);
  const cut = isoDay(now - 7 * DAY_MS);
  const total = lists.reduce((a, l) => a + weight(l), 0) || 1;
  const recent = trend.filter((l) => l.eventDate! >= cut);
  const prior = trend.filter((l) => l.eventDate! < cut);
  const wRecent = recent.reduce((a, l) => a + weight(l), 0);
  const wPrior = prior.reduce((a, l) => a + weight(l), 0);
  const shareIn = (xs: CandidateList[], tot: number, name: string) => xs.filter((l) => l.archetype === name).reduce((a, l) => a + weight(l), 0) / tot;

  const by = new Map<string, CandidateList[]>();
  for (const l of lists) by.set(l.archetype, [...(by.get(l.archetype) ?? []), l]);
  const archetypes = [...by].map(([name, ls]): MetaArchetype => {
    const tiers = ls.map((l) => finishTier(l.finish));
    return {
      name,
      colors: colorsOf(ls, info),
      keyCard: name === 'Unknown' ? null : keyCardOf(name, ls, playRates(lists.filter((l) => l.archetype !== name)), info),
      share: ls.reduce((a, l) => a + weight(l), 0) / total,
      delta: wRecent && wPrior ? shareIn(recent, wRecent, name) - shareIn(prior, wPrior, name) : null,
      lists: ls.length,
      top8: tiers.filter((t) => t === 'win' || t === 'top8').length,
      wins: tiers.filter((t) => t === 'win').length,
      leagues: tiers.filter((t) => t === 'league').length,
    };
  });
  archetypes.sort((a, b) => b.share - a.share || b.lists - a.lists);
  return {
    lists: lists.length,
    events: new Set(lists.map((l) => `${l.eventName} ${l.eventDate}`)).size,
    archetypes,
  };
}

const TIER_ORDER: Record<FinishTier, number> = { win: 0, top8: 1, league: 2, other: 3 };

export function metaArchetype(
  all: CandidateList[],
  window: MetaWindow,
  source: MetaSource,
  name: string,
  info: Info,
  opts: { now?: number; topLists?: number } = {},
): MetaArchetypeDetail {
  const lists = metaLists(all, window, source, opts.now).filter((l) => l.archetype === name);
  const usage = (board: 'main' | 'side'): MetaCard[] => {
    const m = new Map<string, { n: number; copies: number }>();
    for (const l of lists) {
      for (const [card, qty] of l[board]) {
        const u = m.get(card) ?? { n: 0, copies: 0 };
        u.n++;
        u.copies += qty;
        m.set(card, u);
      }
    }
    return [...m]
      .map(([card, u]) => ({ name: card, ...info(card), playRate: u.n / lists.length, avgCopies: u.copies / u.n }))
      .sort((a, b) => b.playRate - a.playRate || b.avgCopies - a.avgCopies || a.name.localeCompare(b.name));
  };
  const top = [...lists]
    .sort((a, b) => TIER_ORDER[finishTier(a.finish)] - TIER_ORDER[finishTier(b.finish)] || (b.eventDate ?? '').localeCompare(a.eventDate ?? ''))
    .slice(0, opts.topLists ?? 25)
    .map((l) => ({
      id: l.id,
      site: l.site,
      url: l.url,
      eventName: l.eventName,
      eventDate: l.eventDate,
      finish: l.finish,
      tier: finishTier(l.finish),
      player: l.player ?? null,
      online: isOnline(l),
    }));
  return { name, lists: lists.length, main: usage('main'), side: usage('side'), top };
}

export interface MetaEventEntry {
  id: number;
  site: string;
  url: string;
  finish: string | null;
  tier: FinishTier;
  /** Sort key for standings: the best placing the finish allows ("Top 8" → 5, "9-16" → 9). */
  rank: number;
  player: string | null;
  archetype: string;
}

export interface MetaEvent {
  /** Stable id: the event page URL, or `league:<date>` for a day's league 5-0s. */
  key: string;
  /** Event name without MTGO's run number or mtgtop8's venue. */
  name: string;
  /** Where a paper event was held (mtgtop8's "… @ Venue"), else null. */
  venue: string | null;
  date: string;
  online: boolean;
  /** A day's MTGO league 5-0s rolled into one row rather than a tournament. */
  league: boolean;
  /** The event page, or null for league days. */
  url: string | null;
  site: string;
  /** Standings, best finish first. */
  entries: MetaEventEntry[];
}

export interface MetaEvents {
  events: MetaEvent[];
  /** WUBRG colors of every archetype in the window, for drawing standings. */
  colors: Record<string, string>;
  /** Each archetype's signature card (shown as its art), as on the Archetypes tab. */
  keyCards: Record<string, string | null>;
}

/** Placing a finish stands for, for ordering standings; unknown finishes go last. */
export function finishRank(finish: string | null | undefined): number {
  const f = (finish ?? '').trim().toLowerCase();
  const top = /^top ?(\d+)/.exec(f);
  if (top) return Number(top[1]) / 2 + 1; // "Top 8" = places 5-8
  const n = /^(\d+)/.exec(f); // "1st", "9th", mtgtop8's "1" and ranges ("5-8" → 5)
  return n ? Number(n[1]) : 9999;
}

/** The page of the event a list came from: MTGO deck URLs are `<event>#<deck>`, mtgtop8's carry `d=`. */
export function eventUrlOf(l: Pick<CandidateList, 'site' | 'url'>): string {
  if (l.site === 'mtgo') return l.url.split('#')[0]!;
  try {
    const u = new URL(l.url);
    u.searchParams.delete('d');
    return u.toString();
  } catch {
    return l.url;
  }
}

const isLeague = (l: CandidateList) => /league/i.test(l.eventName ?? '') || finishTier(l.finish) === 'league';

/**
 * The window's events with their standings, newest first. Each day's league 5-0s become one row.
 * mtgtop8's copies of MTGO events are left out on days the official MTGO results are stored, so the
 * same Challenge doesn't show twice (metaLists only drops copies it can pair by player).
 */
export function metaEvents(all: CandidateList[], window: MetaWindow, source: MetaSource, info: Info, now = Date.now()): MetaEvents {
  const lists = metaLists(all, window, source, now);
  const officialDays = new Set(lists.filter((l) => l.site === 'mtgo' && !isLeague(l)).map((l) => l.eventDate));
  const groups = new Map<string, CandidateList[]>();
  for (const l of lists) {
    const league = isOnline(l) && isLeague(l);
    if (!league && l.site !== 'mtgo' && isOnline(l) && officialDays.has(l.eventDate)) continue;
    const key = league ? `league:${l.eventDate}` : eventUrlOf(l);
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }

  const events = [...groups].map(([key, ls]): MetaEvent => {
    const first = ls[0]!;
    const league = key.startsWith('league:');
    const full = (first.eventName ?? '').replace(/\s+#\d+$/, '').trim();
    const at = full.indexOf(' @ ');
    const entries = ls
      .map((l) => ({
        id: l.id,
        site: l.site,
        url: l.url,
        // MTGO only publishes league 5-0s; mtgtop8's copies number them like placings instead.
        finish: league && !/^\d+-\d+$/.test(l.finish ?? '') ? '5-0' : l.finish,
        tier: league ? ('league' as const) : finishTier(l.finish),
        rank: league ? 0 : finishRank(l.finish),
        player: l.player ?? null,
        archetype: l.archetype,
      }))
      .sort((a, b) => a.rank - b.rank || (a.player ?? '').localeCompare(b.player ?? '', undefined, { sensitivity: 'base' }));
    return {
      key,
      name: league ? 'Leagues · 5-0s' : (at >= 0 ? full.slice(0, at) : full) || 'Unnamed event',
      venue: at >= 0 ? full.slice(at + 3) : null,
      date: first.eventDate!,
      online: isOnline(first),
      league,
      url: league ? null : eventUrlOf(first),
      site: first.site,
      entries,
    };
  });
  // Newest first; within a day, tournaments before league rows, bigger events first.
  events.sort((a, b) => b.date.localeCompare(a.date) || Number(a.league) - Number(b.league) || b.entries.length - a.entries.length || a.key.localeCompare(b.key));

  const by = new Map<string, CandidateList[]>();
  for (const l of lists) by.set(l.archetype, [...(by.get(l.archetype) ?? []), l]);
  const colors: Record<string, string> = {};
  const keyCards: Record<string, string | null> = {};
  for (const [name, ls] of by) {
    colors[name] = colorsOf(ls, info);
    keyCards[name] = name === 'Unknown' ? null : keyCardOf(name, ls, playRates(lists.filter((l) => l.archetype !== name)), info);
  }
  return { events, colors, keyCards };
}
