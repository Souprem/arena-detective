import { canonicalCardName, type ArenaCard } from '../core/cards/arenaCardDb';
import type { Db } from '../core/db/db';
import type { Store } from '../core/db/store';
import type { ReplayFrame } from '../core/match/replay';
import type { MatchTracker } from '../core/match/tracker';
import type { ReplayView } from '../shared/ipc';

/** Replay for a stored match, or for the match being played right now (from the tracker). */
export function matchReplay(db: Db, store: Store, tracker: MatchTracker, cards: Map<number, ArenaCard>, matchId: string): ReplayView | null {
  const m = tracker.currentMatch;
  type Game = Omit<ReplayView['games'][number], 'landColors'>;
  let view: Omit<ReplayView, 'names' | 'types' | 'games'> & { games: Game[] };
  if (m && m.matchId === matchId && m.endedAt === null) {
    view = {
      matchId,
      live: true,
      opponentName: m.opponent?.name ?? null,
      games: m.games.map((g) => ({ gameNumber: g.gameNumber, outcome: g.outcome, onPlay: g.onPlay, frames: [...g.replay] })),
    };
  } else {
    const replays = store.getReplays(matchId);
    if (!replays.length) return null;
    const games = db.prepare('SELECT game_number, outcome, on_play FROM games WHERE match_id = ?').all(matchId) as {
      game_number: number;
      outcome: string | null;
      on_play: number | null;
    }[];
    const opp = db.prepare('SELECT opp_name FROM matches WHERE match_id = ?').get(matchId) as { opp_name: string | null } | undefined;
    view = {
      matchId,
      live: false,
      opponentName: opp?.opp_name ?? null,
      games: replays.map((r) => {
        const g = games.find((x) => x.game_number === r.gameNumber);
        return { gameNumber: r.gameNumber, outcome: g?.outcome ?? null, onPlay: g?.on_play === null || !g ? null : g.on_play === 1, frames: r.frames };
      }),
    };
  }
  if (!view.games.some((g) => g.frames.length)) return null;
  const names: Record<number, string> = {};
  const types: Record<number, number[]> = {};
  for (const g of view.games) {
    for (const f of g.frames) {
      for (const id of grpIds(f)) {
        names[id] ??= nameOf(cards, id);
        types[id] ??= cards.get(id)?.types ?? [];
      }
    }
  }
  return { ...view, games: view.games.map((g) => ({ ...g, landColors: landColors(g.frames, cards) })), names, types };
}

const BASIC = /^(Snow-Covered )?(Plains|Island|Swamp|Mountain|Forest|Wastes)$/;

/**
 * Colors each side's lands can make (as in the library overlay). Fetches for "any basic" ('*')
 * make whatever basics that player put onto the battlefield this game, else every color.
 */
function landColors(frames: ReplayFrame[], cards: Map<number, ArenaCard>): Record<'me' | 'opp', Record<number, string>> {
  const out: Record<'me' | 'opp', Record<number, string>> = { me: {}, opp: {} };
  for (const seat of ['me', 'opp'] as const) {
    const lands = new Set(frames.flatMap((f) => f[seat].lands.map((c) => c.grpId)));
    const basics = new Set<string>();
    for (const id of lands) {
      const c = cards.get(id);
      if (c && BASIC.test(c.name)) for (const x of c.produces ?? '') basics.add(x);
    }
    for (const id of lands) {
      // On the battlefield a Pathway makes only the face that was played.
      const c = cards.get(id);
      const p = c?.faceProduces ?? c?.produces ?? '';
      out[seat][id] = p === '*' ? (basics.size ? 'WUBRG'.split('').filter((x) => basics.has(x)).join('') : 'WUBRG') : p;
    }
  }
  return out;
}

function nameOf(cards: Map<number, ArenaCard>, grpId: number): string {
  const c = cards.get(grpId);
  return c ? canonicalCardName(c.name) : `Card #${grpId}`;
}

function* grpIds(f: ReplayFrame): Generator<number> {
  for (const s of [f.me, f.opp]) {
    for (const c of s.lands) yield c.grpId;
    for (const c of s.permanents) yield c.grpId;
    yield* s.hand;
    yield* s.graveyard;
    yield* s.exile;
  }
  for (const x of f.stack) {
    yield x.grpId;
    for (const t of x.targets ?? []) if ('grpId' in t && t.grpId) yield t.grpId;
  }
  for (const a of f.actions) {
    if ('grpId' in a && typeof a.grpId === 'number') yield a.grpId;
    if ('grpIds' in a) yield* a.grpIds;
    if (a.kind === 'damage' && typeof a.target === 'number') yield a.target;
    if ('targets' in a) for (const t of a.targets ?? []) if ('grpId' in t && t.grpId) yield t.grpId;
  }
}
