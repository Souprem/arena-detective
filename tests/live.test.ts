import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ArchiveStore } from '../src/core/archive/archiveStore';
import type { RawDeck } from '../src/core/archive/types';
import { frontFaceResolver, type ArenaCard } from '../src/core/cards/arenaCardDb';
import { openDb } from '../src/core/db/db';
import { LogParser } from '../src/core/log/parser';
import { MatchTracker } from '../src/core/match/tracker';
import { LiveAnalysis } from '../src/main/live';
import type { LibraryView, OpponentView } from '../src/shared/ipc';
import { fixtureLines } from './helpers';

const subset = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/cards-subset.json'), 'utf8')) as Record<
  string,
  { name: string; frontFace: number | null }
>;
const cards = new Map<number, ArenaCard>(
  Object.entries(subset).map(([id, c]) => [
    Number(id),
    (() => {
      const isLand = /^(Plains|Island|Swamp|Mountain|Forest)$|Shrine|Pathway|Courtyard|Caves|Outpost|City|Mire/.test(c.name);
      return { grpId: Number(id), name: c.name, set: '', isToken: false, isRebalanced: false, rebalancedFrom: null, frontFace: c.frontFace, isLand, types: isLand ? [5] : [], cmc: 0, produces: ({ Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' } as Record<string, string>)[c.name] ?? (isLand ? '' : undefined) };
    })(),
  ]),
);

const today = new Date().toISOString().slice(0, 10);
const deck = (url: string, archetype: string, main: string[], side: string[] = []): RawDeck => ({
  site: 'mtggoldfish',
  url,
  format: 'pioneer',
  archetypeRaw: archetype,
  eventName: 'Test Challenge',
  eventDate: today,
  finish: '1st',
  player: null,
  main: main.map((name) => ({ name, qty: 4 })),
  side: side.map((name) => ({ name, qty: 2 })),
});

describe('LiveAnalysis over a replayed match', () => {
  it('identifies the opponent archetype and keeps library odds consistent', () => {
    const archive = new ArchiveStore(openDb(':memory:'));
    archive.saveDeck(deck('bg', 'Golgari Explorer', ['Dark Confidant', 'Mutable Explorer', 'Overgrown Tomb', 'Jaspera Sentinel', 'Studious First-Year', 'Blooming Marsh', 'Rampant Growth'], ['Leyline of the Void', 'Coveted Prize']));
    archive.saveDeck(deck('ur', 'Izzet Phoenix', ['Arclight Phoenix', 'Opt', 'Consider', 'Steam Vents'], ['Abrade']));
    archive.saveDeck(deck('wu', 'Azorius Control', ['Memory Deluge', 'Get Lost', 'Hallowed Fountain'], ['Strict Proctor']));

    const tracker = new MatchTracker({ frontFace: frontFaceResolver(cards) });
    const opp: OpponentView[] = [];
    const libs: LibraryView[] = [];
    const live = new LiveAnalysis(tracker, cards, archive, {
      opponent: (v) => v && opp.push(v),
      library: (v) => v && libs.push(v),
    });
    // Flush coalesced library updates synchronously for the test.
    (live as any).scheduleLibrary = () => {
      const v = live.libraryView();
      if (v) libs.push(v);
    };

    const parser = new LogParser();
    let betweenGames: OpponentView | null = null;
    for (const line of fixtureLines('bo3-explorer-win.log.gz')) {
      for (const ev of parser.feed(line)) {
        for (const te of tracker.handle(ev)) {
          live.handle(te);
          if (te.kind === 'gameEnded' && te.game.gameNumber === 1) betweenGames = live.opponentView();
        }
      }
    }

    // Sideboarding after game 1: the archetype's sideboard cards across its lists.
    expect(betweenGames!.sideboarding).toBe(true);
    expect(betweenGames!.sideboardOptions).toEqual({
      archetype: 'Golgari Explorer',
      lists: 1,
      cards: [
        { name: 'Coveted Prize', share: 1, avgCopies: 2 },
        { name: 'Leyline of the Void', share: 1, avgCopies: 2 },
      ],
    });

    const last = opp.at(-1)!;
    expect(last.sideboarding).toBe(false);
    expect(last.sideboardOptions).toBeNull();
    expect(last.format).toBe('pioneer');
    expect(last.gameNumber).toBe(2);
    expect(last.analysis.archetypes[0]).toMatchObject({ archetype: 'Golgari Explorer' });
    expect(last.analysis.archetypes[0]!.probability).toBeGreaterThan(0.99);
    expect(last.seenByGame.map((g) => g.gameNumber)).toEqual([1, 2]);
    expect(last.seenByGame[0]!.cards.map((c) => c.name)).toContain('Dark Confidant');

    // Early in game 1, before anything is revealed, the analysis is the prior.
    expect(opp[0]!.analysis.priorOnly).toBe(true);

    expect(libs.length).toBeGreaterThan(100);
    expect(libs.every((l) => l.discrepancy === 0)).toBe(true);
    const first = libs.find((l) => l.gameNumber === 1)!;
    expect(first.cards.reduce((a, c) => a + c.remaining, 0)).toBe(first.librarySize);
    expect(first.cards.every((c) => !c.name.startsWith('#'))).toBe(true);
    expect(first.land.next).toBeGreaterThan(0.3);
    expect(first.land.next).toBeLessThan(0.5);
    expect(first.sideboarding).toBeNull();
    expect(first.land.colors.length).toBeGreaterThan(0);
    for (const c of first.land.colors) {
      expect(c.remaining).toBeLessThanOrEqual(first.land.remaining);
      expect(c.within[1]).toBeGreaterThanOrEqual(c.next);
    }
    expect(first.side.reduce((a, c) => a + c.qty, 0)).toBe(15);
    expect(first.side.every((c) => !c.name.startsWith('#'))).toBe(true);
    const g2 = libs.find((l) => l.gameNumber === 2)!;
    expect(g2.sideboarding).not.toBeNull();
    expect(g2.sideboarding).toEqual({ in: [], out: [] }); // no changes this match
  });

  it('reports sideboarding in games 2 and 3', () => {
    const archive = new ArchiveStore(openDb(':memory:'));
    const tracker = new MatchTracker({ frontFace: frontFaceResolver(cards) });
    let last: LibraryView | null = null;
    const live = new LiveAnalysis(tracker, cards, archive, { opponent: () => {}, library: () => {} });
    const parser = new LogParser();
    for (const line of fixtureLines('bo3-explorer-loss.log.gz')) {
      for (const ev of parser.feed(line)) {
        for (const te of tracker.handle(ev)) {
          live.handle(te);
          if (te.kind === 'boardChanged' && te.game.gameNumber === 3) last = live.libraryView() ?? last;
        }
      }
    }
    expect(last!.sideboarding).toEqual({
      in: [{ name: 'Thoughtseize', qty: 4 }],
      out: expect.arrayContaining([{ name: 'Fatal Push', qty: 2 }, { name: 'Erode', qty: 2 }]),
    });
    const ts = last!.cards.find((c) => c.name === 'Thoughtseize');
    if (ts) expect(ts.sidedIn).toBe(4);
  });

  it('shows land color odds only for colors the deck spells use', () => {
    // Orzhov deck: give a spell each a W and a B cost, and let Godless Shrine also make G (off-color).
    const byName = (n: string) => [...cards.values()].filter((c) => c.name === n);
    const withCosts = new Map([...cards].map(([id, c]) => [id, { ...c }]));
    for (const c of byName('Lunarch Veteran')) withCosts.get(c.grpId)!.mana = ['W'];
    for (const c of byName('Fatal Push')) withCosts.get(c.grpId)!.mana = ['B'];
    for (const c of byName('Godless Shrine')) withCosts.get(c.grpId)!.produces = 'WBG';
    const archive = new ArchiveStore(openDb(':memory:'));
    const tracker = new MatchTracker({ frontFace: frontFaceResolver(withCosts) });
    let lib: LibraryView | null = null;
    const live = new LiveAnalysis(tracker, withCosts, archive, { opponent: () => {}, library: () => {} });
    const parser = new LogParser();
    for (const line of fixtureLines('bo3-explorer-win.log.gz')) {
      for (const ev of parser.feed(line)) {
        for (const te of tracker.handle(ev)) {
          live.handle(te);
          if (te.kind === 'boardChanged' && te.game.gameNumber === 1) lib = live.libraryView() ?? lib;
        }
      }
    }
    expect(lib!.land.colors.map((c) => c.color)).toEqual(['W', 'B']);
  });
});
