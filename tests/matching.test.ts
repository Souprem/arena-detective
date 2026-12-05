import { describe, expect, it } from 'vitest';
import type { CandidateList } from '../src/core/archive/archiveStore';
import { arenaAvailabilityPrior } from '../src/core/matching/arenaPrior';
import { atLeastOne, libraryOdds } from '../src/core/matching/library';
import { analyzeOpponent, classifyDeck } from '../src/core/matching/opponent';

let nextId = 1;
const list = (archetype: string, date: string, main: Record<string, number>, side: Record<string, number> = {}): CandidateList => ({
  id: nextId++,
  site: 'test',
  url: `u${nextId}`,
  archetype,
  eventName: null,
  eventDate: date,
  finish: null,
  main: new Map(Object.entries(main)),
  side: new Map(Object.entries(side)),
});

const now = Date.parse('2026-12-04');
const archive = [
  list('Rakdos Midrange', '2026-12-03', { Thoughtseize: 4, 'Fatal Push': 4, 'Bloodtithe Harvester': 4, Swamp: 6 }, { Duress: 2, 'Go Blank': 2 }),
  list('Rakdos Midrange', '2026-11-25', { Thoughtseize: 4, 'Fatal Push': 3, 'Sheoldred, the Apocalypse': 3, Swamp: 6 }, { Duress: 3 }),
  list('Izzet Phoenix', '2026-12-02', { 'Arclight Phoenix': 4, Opt: 4, 'Fiery Impulse': 4, Island: 6 }, { Abrade: 2 }),
  list('Izzet Phoenix', '2026-12-01', { 'Arclight Phoenix': 4, Opt: 4, 'Lightning Axe': 2, Island: 6 }, { 'Fatal Push': 1 }),
  list('Mono-Green Landfall', '2026-11-30', { 'Llanowar Elves': 4, 'Steel Leaf Champion': 4, Forest: 16 }, {}),
];

describe('analyzeOpponent', () => {
  it('returns the metagame prior before any card is seen', () => {
    const a = analyzeOpponent(archive, { game1: [], later: [] }, { gameNumber: 1, now });
    expect(a.priorOnly).toBe(true);
    expect(a.archetypes.reduce((s, x) => s + x.probability, 0)).toBeCloseTo(1);
    expect(a.likelySideboard).toEqual([]);
  });

  it('narrows to the archetype that plays the seen cards', () => {
    const a = analyzeOpponent(archive, { game1: ['Thoughtseize', 'Swamp'], later: [] }, { gameNumber: 1, now });
    expect(a.archetypes[0]!.archetype).toBe('Rakdos Midrange');
    // One informative card: confident, with a little mass left for "not in the archive".
    expect(a.archetypes[0]!.probability).toBeGreaterThan(0.9);
    expect(a.lists[0]!.archetype).toBe('Rakdos Midrange');
    expect(a.lists[0]!.seenTotal).toBe(1); // basics are not evidence
    const unseen = a.likelyUnseen.map((c) => c.name);
    expect(unseen).toContain('Fatal Push');
    expect(unseen).not.toContain('Thoughtseize');
    expect(unseen).not.toContain('Swamp');
    expect(a.likelyUnseen.find((c) => c.name === 'Fatal Push')!.avgCopies).toBeGreaterThan(3);
  });

  it('tolerates one off-list card instead of zeroing out', () => {
    const a = analyzeOpponent(archive, { game1: ['Arclight Phoenix', 'Opt', 'Unknown Tech'], later: [] }, { gameNumber: 1, now });
    expect(a.archetypes[0]!.archetype).toBe('Izzet Phoenix');
    expect(a.archetypes[0]!.probability).toBeGreaterThan(0.95);
  });

  it('allows sideboard cards after game 1 and reports likely sideboard cards', () => {
    // Fatal Push from Phoenix's sideboard is consistent in G2; in G1 only Rakdos plays it main.
    const g1 = analyzeOpponent(archive, { game1: ['Fatal Push', 'Opt'], later: [] }, { gameNumber: 1, now });
    const g2 = analyzeOpponent(archive, { game1: ['Opt'], later: ['Fatal Push'] }, { gameNumber: 2, now });
    const phoenix = (x: typeof g1) => x.archetypes.find((a) => a.archetype === 'Izzet Phoenix')!.probability;
    expect(phoenix(g2)).toBeGreaterThan(phoenix(g1));
    expect(g2.likelySideboard.map((c) => c.name)).toContain('Abrade');
  });

  it('weights newer lists more heavily', () => {
    const a = analyzeOpponent(archive, { game1: ['Thoughtseize'], later: [] }, { gameNumber: 1, now });
    expect(a.lists[0]!.eventDate).toBe('2026-12-03');
  });

  it('applies the Arena availability prior', () => {
    const arena = new Set(['Thoughtseize', 'Fatal Push', 'Swamp', 'Sheoldred, the Apocalypse']);
    const a = analyzeOpponent(archive.slice(0, 2), { game1: ['Thoughtseize'], later: [] }, {
      gameNumber: 1,
      now,
      priorFactor: arenaAvailabilityPrior(arena),
    });
    // List 1 has Bloodtithe Harvester (not "on Arena" here), list 2 is fully available.
    expect(a.lists[0]!.eventDate).toBe('2026-11-25');
  });
});

describe('unknown decks', () => {
  it('does not force a confident label when no list explains the cards', () => {
    const a = analyzeOpponent(archive, { game1: ['Lotus Field', 'Memory Deluge', 'Blood Sun', 'Strict Proctor', 'Opt'], later: [] }, { gameNumber: 1, now });
    expect(a.unknownProbability).toBeGreaterThan(0.9);
    expect(a.archetypes[0]!.probability).toBeLessThan(0.1);
  });

  it('stays confident when the cards fit', () => {
    const a = analyzeOpponent(archive, { game1: ['Arclight Phoenix', 'Opt', 'Fiery Impulse'], later: [] }, { gameNumber: 1, now });
    expect(a.unknownProbability).toBeLessThan(0.01);
  });
});

describe('classifyDeck', () => {
  it('labels a deck by overlap and refuses weak matches', () => {
    const mine = new Map([['Arclight Phoenix', 4], ['Opt', 4], ['Fiery Impulse', 3], ['Island', 6]]);
    expect(classifyDeck(mine, archive).archetype).toBe('Izzet Phoenix');
    expect(classifyDeck(new Map([['Some Brew', 60]]), archive).archetype).toBeNull();
  });
});

describe('library odds', () => {
  it('computes hypergeometric draw odds', () => {
    expect(atLeastOne(40, 4, 1)).toBeCloseTo(0.1);
    expect(atLeastOne(40, 4, 2)).toBeCloseTo(1 - (36 / 40) * (35 / 39));
    expect(atLeastOne(3, 1, 3)).toBe(1);
    expect(atLeastOne(40, 0, 3)).toBe(0);
    const odds = libraryOdds(new Map([[1, 4], [2, 1], [3, 0]]), 40);
    expect(odds.map((o) => o.grpId)).toEqual([1, 2]);
    expect(odds[0]!.next).toBeCloseTo(0.1);
    expect(odds[0]!.within).toHaveLength(3);
  });
});
