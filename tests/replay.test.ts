import { describe, expect, it } from 'vitest';
import { migrate } from '../src/core/db/db';
import { Store } from '../src/core/db/store';
import { DatabaseSync } from 'node:sqlite';
import { fixtureLines, runTracker } from './helpers';

const win = () => runTracker(fixtureLines('bo3-explorer-win.log.gz')).tracker.currentMatch!;

describe('replay recorder', () => {
  it('records a step per action for every game, ending with the result', () => {
    const m = win();
    expect(m.games.length).toBe(2);
    for (const g of m.games) {
      expect(g.replay.length).toBeGreaterThan(40);
      const last = g.replay.at(-1)!;
      expect(last.actions.at(-1)).toMatchObject({ kind: 'gameOver', winner: g.outcome === 'win' ? 'me' : 'opp' });
      // Turns never go backwards and every step has both life totals.
      for (let i = 1; i < g.replay.length; i++) expect(g.replay[i]!.turn).toBeGreaterThanOrEqual(g.replay[i - 1]!.turn);
      expect(g.replay.every((f) => f.me.life !== null && f.opp.life !== null)).toBe(true);
    }
  });

  it('opens with the keep, and names land drops, spells, attacks and damage', () => {
    const g1 = win().games[0]!.replay;
    expect(g1[0]!.actions).toContainEqual({ kind: 'keep', seat: 'opp', cards: 6 });
    const kinds = new Set(g1.flatMap((f) => f.actions.map((a) => (a.kind === 'move' ? a.category : a.kind))));
    for (const k of ['turn', 'PlayLand', 'CastSpell', 'attack', 'damage']) expect(kinds).toContain(k);
    // The opponent's first land is on their battlefield in the step that plays it.
    const land = g1.find((f) => f.actions.some((a) => a.kind === 'move' && a.category === 'PlayLand' && a.seat === 'opp'))!;
    expect(land.opp.lands.length).toBe(1);
    // Opponent hand is a count only; mine is known.
    expect(g1.every((f) => f.opp.hand.length === 0)).toBe(true);
    expect(g1[1]!.me.hand.length).toBe(g1[1]!.me.handCount);
  });

  it("shows an ability's targets on the stack while the target is still on the battlefield", () => {
    const m = runTracker(fixtureLines('bo3-explorer-loss.log.gz')).tracker.currentMatch!;
    const frames = m.games.flatMap((g) => g.replay);
    const targeted = frames.filter((f) => f.stack.some((s) => s.ability && s.targets?.length));
    expect(targeted.length).toBeGreaterThan(0);
    for (const f of targeted) {
      const onBoard = new Set([...f.me.permanents, ...f.me.lands, ...f.opp.permanents, ...f.opp.lands].map((c) => c.id));
      const inPiles = new Set([...f.me.graveyard, ...f.me.exile, ...f.opp.graveyard, ...f.opp.exile]);
      for (const s of f.stack) for (const t of s.targets ?? []) if ('id' in t) expect(onBoard.has(t.id) || inPiles.has(t.grpId!)).toBe(true);
    }
    expect(frames.some((f) => f.actions.some((a) => a.kind === 'target'))).toBe(true);
  });

  it('lowers life by combat damage', () => {
    const g1 = win().games[0]!.replay;
    const i = g1.findIndex((f) => f.actions.some((a) => a.kind === 'damage' && a.target === 'me'));
    const dmg = g1[i]!.actions.filter((a) => a.kind === 'damage' && a.target === 'me').reduce((n, a) => n + (a.kind === 'damage' ? a.amount : 0), 0);
    expect(g1[i - 1]!.me.life! - g1[i]!.me.life!).toBe(dmg);
  });

  it('survives a save/load round trip and is not replaced by a shorter one', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db);
    const store = new Store(db);
    const m = win();
    store.saveMatch(m);
    const loaded = store.getReplays(m.matchId);
    expect(loaded.map((r) => r.gameNumber)).toEqual([1, 2]);
    expect(loaded[0]!.frames).toEqual(m.games[0]!.replay);
    const full = m.games[0]!.replay.length;
    m.games[0]!.replay = m.games[0]!.replay.slice(0, 3);
    store.saveMatch(m);
    expect(store.getReplays(m.matchId)[0]!.frames.length).toBe(full);
  });
});
