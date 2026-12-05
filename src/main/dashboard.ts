import { metaShare, type ArchiveStore } from '../core/archive/archiveStore';
import { ARCHIVE_WINDOW_DAYS } from '../core/archive/sync';
import type { ArenaCard } from '../core/cards/arenaCardDb';
import type { Db } from '../core/db/db';
import { deckStats, formatStats, listMatches, mulliganStats, playDrawStats, rankHistory, rankScore, type StatsFilter } from '../core/db/stats';
import type { CardQty } from '../core/log/types';
import type { CardIndex } from './cardIndex';
import type { ArchiveView, DeckListView, FormatFilter, OverviewData } from '../shared/ipc';

const filterFor = (f: FormatFilter): StatsFilter => (f === 'all' ? {} : { format: f });

export function overview(db: Db, format: FormatFilter): OverviewData {
  const f = filterFor(format);
  const fmt = formatStats(db, f);
  const sum = (k: 'matches' | 'games', side: 'wins' | 'losses') => fmt.reduce((a, x) => a + x[k][side], 0);
  const wl = (w: number, l: number) => ({ wins: w, losses: l, winrate: w + l ? w / (w + l) : null });
  const pd = playDrawStats(db, f);
  const history = rankHistory(db).map((p) => ({ ...p, score: rankScore(p) }));
  const rank = history.at(-1) ?? null;
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const firstToday = history.find((p) => p.ts >= dayStart.getTime());
  const beforeToday = [...history].reverse().find((p) => p.ts < dayStart.getTime());
  const base = beforeToday ?? firstToday;
  return {
    matches: wl(sum('matches', 'wins'), sum('matches', 'losses')),
    games: wl(sum('games', 'wins'), sum('games', 'losses')),
    play: pd.play,
    draw: pd.draw,
    mulligans: mulliganStats(db, f),
    rank,
    rankDeltaToday: rank && base ? rank.score - base.score : 0,
    decks: deckStats(db, f),
    rankHistory: rank ? history.filter((p) => p.season === rank.season) : [],
  };
}

export const matches = (db: Db, format: FormatFilter) => listMatches(db, filterFor(format));

export function deckList(db: Db, cards: Map<number, ArenaCard>, index: CardIndex, versionId: number): DeckListView {
  const r = db.prepare('SELECT main_json, side_json FROM deck_versions WHERE id = ?').get(versionId) as
    | { main_json: string; side_json: string }
    | undefined;
  const named = (json: string | undefined) => {
    const m = new Map<string, number>();
    for (const c of JSON.parse(json ?? '[]') as CardQty[]) {
      const name = cards.get(c.grpId)?.name ?? `#${c.grpId}`;
      m.set(name, (m.get(name) ?? 0) + c.qty);
    }
    return index.typed([...m].map(([name, qty]) => ({ name, qty })));
  };
  return { versionId, main: named(r?.main_json), side: named(r?.side_json) };
}

export function archiveView(archive: ArchiveStore): ArchiveView {
  const since = new Date(Date.now() - ARCHIVE_WINDOW_DAYS * 86400_000).toISOString().slice(0, 10);
  return {
    formats: (['standard', 'pioneer'] as const).map((format) => {
      const lists = archive.candidates(format, since);
      return { format, decks: lists.length, meta: metaShare(lists).slice(0, 15) };
    }),
  };
}
