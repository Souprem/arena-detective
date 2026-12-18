import { describe, expect, it } from 'vitest';
import type { CandidateList } from '../src/core/archive/archiveStore';
import { eventUrlOf, finishRank, isOnline, metaArchetype, metaEvents, metaLists, metaSummary } from '../src/core/archive/meta';
import { arenaExport } from '../src/shared/deckExport';

const NOW = Date.parse('2026-12-05T12:00:00Z');
let id = 0;
const list = (o: Partial<CandidateList> & { archetype: string; eventDate: string }, main: Record<string, number> = { Island: 20 }): CandidateList => ({
  id: ++id,
  site: 'mtgo',
  url: `u${id}`,
  eventName: 'Standard Challenge 32 #1',
  finish: '9th',
  player: `p${id}`,
  main: new Map(Object.entries(main)),
  side: new Map(),
  ...o,
});
const info = (name: string) => ({ group: name === 'Island' || name === 'Mountain' ? ('Lands' as const) : ('Instants' as const), cmc: 1, mana: name === 'Shock' ? ['R'] : name === 'Opt' ? ['U'] : [] });

describe('meta', () => {
  it('splits MTGO from paper and drops mtgtop8 copies of MTGO lists', () => {
    const all = [
      list({ archetype: 'A', eventDate: '2026-12-04', player: 'Alice' }),
      list({ archetype: 'A', eventDate: '2026-12-04', player: 'alice', site: 'mtgtop8', eventName: 'MTGO Challenge 32' }),
      list({ archetype: 'B', eventDate: '2026-12-04', site: 'mtgtop8', eventName: 'RCQ @ Somewhere' }),
      list({ archetype: 'B', eventDate: '2026-10-01', site: 'mtgtop8', eventName: 'Old' }),
    ];
    expect(isOnline(all[1]!)).toBe(true);
    expect(metaLists(all, 30, 'all', NOW).map((l) => l.archetype)).toEqual(['A', 'B']);
    expect(metaLists(all, 30, 'mtgo', NOW)).toHaveLength(1);
    expect(metaLists(all, 30, 'paper', NOW)).toHaveLength(1);
  });

  it('weights shares by finish and reports the 7-day trend', () => {
    const all = [
      list({ archetype: 'Winner', eventDate: '2026-12-04', finish: '1st' }, { Shock: 4, Mountain: 16 }),
      list({ archetype: 'Other', eventDate: '2026-12-04', finish: '20th' }, { Opt: 4, Island: 16 }),
      list({ archetype: 'Other', eventDate: '2026-11-25', finish: '20th' }),
      list({ archetype: 'Winner', eventDate: '2026-11-25', finish: '20th' }),
      list({ archetype: 'Other', eventDate: '2026-11-25', finish: '5-0' }),
    ];
    const m = metaSummary(all, 7, 'all', info, NOW);
    expect(m.lists).toBe(2);
    const w = m.archetypes[0]!;
    expect(w.name).toBe('Winner');
    expect(w.share).toBeCloseTo(1.6 / (1.6 + 0.8));
    expect(w.wins).toBe(1);
    expect(w.colors).toBe('R');
    expect(w.keyCard).toBe('Shock');
    // Last 7 days 1.6/2.4; the 7 before 0.8/2.6.
    expect(w.delta).toBeCloseTo(1.6 / 2.4 - 0.8 / 2.6);
  });

  it('describes an archetype: card play rates and best finishes first', () => {
    const all = [
      list({ archetype: 'A', eventDate: '2026-12-01', finish: '9th' }, { Opt: 4, Island: 16 }),
      list({ archetype: 'A', eventDate: '2026-12-03', finish: 'Top 8' }, { Opt: 2, Shock: 2, Island: 16 }),
      list({ archetype: 'A', eventDate: '2026-11-30', finish: '1st' }, { Opt: 3, Island: 17 }),
      list({ archetype: 'B', eventDate: '2026-12-03', finish: '1st' }),
    ];
    const d = metaArchetype(all, 30, 'all', 'A', info, { now: NOW });
    expect(d.lists).toBe(3);
    expect(d.main.find((c) => c.name === 'Opt')).toMatchObject({ playRate: 1, avgCopies: 3 });
    expect(d.main.find((c) => c.name === 'Shock')?.playRate).toBeCloseTo(1 / 3);
    expect(d.top.map((l) => l.finish)).toEqual(['1st', 'Top 8', '9th']);
  });

  it('groups lists into events with standings, rolls leagues into days, skips mirrored MTGO events', () => {
    const ev = 'https://www.mtgo.com/decklist/standard-challenge-32-2026-12-0412860518';
    const all = [
      list({ archetype: 'B', eventDate: '2026-12-04', url: `${ev}#2`, finish: 'Top 8', eventName: 'Standard Challenge 32 #12860518' }),
      list({ archetype: 'A', eventDate: '2026-12-04', url: `${ev}#1`, finish: '1st', eventName: 'Standard Challenge 32 #12860518' }, { Shock: 4, Mountain: 16 }),
      list({ archetype: 'B', eventDate: '2026-12-04', url: `${ev}#3`, finish: '2nd', eventName: 'Standard Challenge 32 #12860518' }),
      list({ archetype: 'A', eventDate: '2026-12-04', url: 'https://www.mtgo.com/decklist/standard-league-2026-12-0411361#9', finish: '5-0', eventName: 'Standard League' }),
      list({ archetype: 'A', eventDate: '2026-12-04', site: 'mtgtop8', url: 'https://www.mtgtop8.com/event?e=1&d=5&f=ST', eventName: 'MTGO Challenge 32', player: 'unpaired' }),
      list({ archetype: 'B', eventDate: '2026-12-04', site: 'mtgtop8', url: 'https://www.mtgtop8.com/event?e=3&d=8&f=ST', finish: '3', eventName: 'MTGO League' }),
      list({ archetype: 'B', eventDate: '2026-12-05', site: 'mtgtop8', url: 'https://www.mtgtop8.com/event?e=2&d=7&f=ST', finish: '3-4', eventName: 'RCQ @ Store (Town)' }),
      list({ archetype: 'A', eventDate: '2026-12-05', site: 'mtgtop8', url: 'https://www.mtgtop8.com/event?e=2&d=6&f=ST', finish: '1', eventName: 'RCQ @ Store (Town)' }),
    ];
    const { events, colors, keyCards } = metaEvents(all, 30, 'all', info, NOW);
    expect(events.map((e) => [e.name, e.date, e.league, e.entries.length])).toEqual([
      ['RCQ', '2026-12-05', false, 2],
      ['Standard Challenge 32', '2026-12-04', false, 3],
      ['Leagues · 5-0s', '2026-12-04', true, 2],
    ]);
    expect(events[0]).toMatchObject({ venue: 'Store (Town)', online: false, url: 'https://www.mtgtop8.com/event?e=2&f=ST' });
    expect(events[0]!.entries.map((x) => x.finish)).toEqual(['1', '3-4']);
    expect(events[1]!.entries.map((x) => x.finish)).toEqual(['1st', '2nd', 'Top 8']);
    expect(events[1]!.url).toBe(ev);
    expect(events[2]!.entries.map((x) => x.finish)).toEqual(['5-0', '5-0']);
    expect(Object.keys(colors).sort()).toEqual(['A', 'B']);
    expect(Object.keys(keyCards).sort()).toEqual(['A', 'B']);
  });

  it('ranks finishes for standings', () => {
    expect(['9th', 'Top 8', '1st', 'Top 4', '2nd', 'x'].sort((a, b) => finishRank(a) - finishRank(b))).toEqual(['1st', '2nd', 'Top 4', 'Top 8', '9th', 'x']);
    expect(finishRank('5-8')).toBe(5);
    expect(eventUrlOf({ site: 'mtgo', url: 'https://m/e#1' })).toBe('https://m/e');
  });

  it('exports a list in Arena import format', () => {
    expect(arenaExport({ main: [{ name: 'Opt', qty: 4 }], side: [{ name: 'Negate', qty: 2 }] })).toBe('Deck\n4 Opt\n\nSideboard\n2 Negate');
    expect(arenaExport({ main: [{ name: 'Opt', qty: 4 }], side: [] })).toBe('Deck\n4 Opt');
  });
});
