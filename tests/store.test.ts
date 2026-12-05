import { describe, expect, it } from 'vitest';
import { openDb } from '../src/core/db/db';
import { deckStats, formatStats, mulliganStats, playDrawStats, rankHistory, rankScore } from '../src/core/db/stats';
import { deckHash, Store } from '../src/core/db/store';
import type { DeckList } from '../src/core/log/types';
import type { MatchRecord } from '../src/core/match/tracker';
import { fixtureLines, runTracker, testFrontFace } from './helpers';

function fixtureMatches(): MatchRecord[] {
  const all: MatchRecord[] = [];
  for (const f of ['bo3-explorer-loss.log.gz', 'bo3-explorer-win.log.gz']) {
    for (const e of runTracker(fixtureLines(f), { frontFace: testFrontFace }).events) {
      if (e.kind === 'matchEnded') all.push(e.match);
    }
  }
  return all;
}

const deck = (main: [number, number][], side: [number, number][] = []): DeckList => ({
  deckId: 'd1',
  name: 'Test',
  arenaVersion: 1,
  main: main.map(([grpId, qty]) => ({ grpId, qty })),
  side: side.map(([grpId, qty]) => ({ grpId, qty })),
});

describe('Store', () => {
  it('versions decks by content, independent of order', () => {
    const s = new Store(openDb(':memory:'));
    const v1 = s.upsertDeckVersion(deck([[1, 4], [2, 4]]), 1);
    expect(s.upsertDeckVersion(deck([[2, 4], [1, 4]]), 2)).toBe(v1);
    const v2 = s.upsertDeckVersion(deck([[1, 3], [2, 4], [3, 1]]), 3);
    expect(v2).not.toBe(v1);
    const rows = s.db.prepare('SELECT version_no FROM deck_versions ORDER BY id').all() as { version_no: number }[];
    expect(rows.map((r) => r.version_no)).toEqual([1, 2]);
    expect(deckHash([{ grpId: 1, qty: 4 }], [])).not.toBe(deckHash([], [{ grpId: 1, qty: 4 }]));
  });

  it('saves matches idempotently and computes stats', () => {
    const db = openDb(':memory:');
    const s = new Store(db);
    const matches = fixtureMatches();
    expect(matches).toHaveLength(2);
    for (const m of [...matches, ...matches]) s.saveMatch(m, { cardName: (id) => `card${id}` });

    expect((db.prepare('SELECT COUNT(*) AS n FROM matches').get() as { n: number }).n).toBe(2);
    expect((db.prepare('SELECT COUNT(*) AS n FROM games').get() as { n: number }).n).toBe(5);

    const decks = deckStats(db);
    expect(decks).toHaveLength(1);
    expect(decks[0]).toMatchObject({
      name: 'Pioneer Lifegain',
      formats: ['pioneer'],
      matches: { wins: 1, losses: 1, winrate: 0.5 },
      games: { wins: 3, losses: 2 },
    });
    expect(decks[0]!.versions).toHaveLength(1);

    expect(formatStats(db)).toEqual([
      { format: 'pioneer', matches: { wins: 1, losses: 1, winrate: 0.5 }, games: { wins: 3, losses: 2, winrate: 0.6 } },
    ]);
    // Loss match: G1 play L, G2 play W, G3 draw L. Win match: G1 draw W, G2 draw W.
    expect(playDrawStats(db)).toEqual({
      play: { wins: 1, losses: 1, winrate: 0.5 },
      draw: { wins: 2, losses: 1, winrate: 2 / 3 },
    });
    const mull = mulliganStats(db);
    expect(mull.games).toBe(5);
    expect(mull.totalMulligans).toBe(4); // 2 + 0 + 1 + 0 + 1
    expect(mull.byCount.map((b) => [b.mulligans, b.games])).toEqual([[0, 2], [1, 2], [2, 1]]);
  });

  it('dedupes identical rank snapshots and orders history', () => {
    const s = new Store(openDb(':memory:'));
    const r = { season: 96, constructedClass: 'Platinum', constructedLevel: 3, constructedStep: null, constructedMatchesWon: 21, constructedMatchesLost: 19, constructedPercentile: null, constructedLeaderboardPlace: null };
    s.addRankSnapshot(100, r);
    s.addRankSnapshot(200, r);
    s.addRankSnapshot(300, { ...r, constructedMatchesWon: 22, constructedLevel: 2 });
    const h = rankHistory(s.db);
    expect(h.map((p) => [p.ts, p.level])).toEqual([[100, 3], [300, 2]]);
    expect(rankScore(h[1]!)).toBeGreaterThan(rankScore(h[0]!));
    expect(rankScore({ class: 'Mythic', level: 1, step: null, percentile: 50, leaderboard: null })).toBeGreaterThan(
      rankScore({ class: 'Diamond', level: 1, step: 5, percentile: null, leaderboard: null }),
    );
  });

  it('persists the log cursor', () => {
    const s = new Store(openDb(':memory:'));
    expect(s.getCursor('/x')).toBeNull();
    s.setCursor('/x', { inode: 5, offset: 10 });
    s.setCursor('/x', { inode: 5, offset: 20 });
    expect(s.getCursor('/x')).toEqual({ inode: 5, offset: 20 });
  });
});
