import { describe, expect, it } from 'vitest';
import {
  MtgoScraper,
  extractEventData,
  finishFromRank,
  indexMonth,
  monthIndexUrls,
  parseEvent,
  parseIndex,
  parseSlug,
} from '../../src/core/archive/scrapers/mtgo';
import { FakeFetcher, fixture } from './fakes';

const index = fixture('mtgo', 'decklists-2026-11.html');
const challenge = fixture('mtgo', 'pioneer-challenge-32-2026-12-0312860516.html');
const league = fixture('mtgo', 'pioneer-league-2026-12-0411353.html');
const CHALLENGE_URL = 'https://www.mtgo.com/decklist/pioneer-challenge-32-2026-12-0312860516';
const LEAGUE_URL = 'https://www.mtgo.com/decklist/pioneer-league-2026-12-0411353';
const total = (l: { qty: number }[]) => l.reduce((s, c) => s + c.qty, 0);

describe('mtgo parsers', () => {
  it('splits event slugs', () => {
    expect(parseSlug('pioneer-challenge-32-2026-12-0312860516')).toEqual({ kind: 'pioneer-challenge-32', date: '2026-12-03', id: '12860516' });
    expect(parseSlug('nonsense')).toBeNull();
  });

  it('builds month index URLs back to the month of since', () => {
    expect(monthIndexUrls('2026-11-05', new Date('2026-12-05T00:00:00Z'))).toEqual([
      'https://www.mtgo.com/decklists',
      'https://www.mtgo.com/decklists/2026/11',
    ]);
    expect(monthIndexUrls('2026-12-30', new Date('2027-01-02T00:00:00Z'))).toEqual([
      'https://www.mtgo.com/decklists',
      'https://www.mtgo.com/decklists/2026/12',
    ]);
  });

  it('parses a month index', () => {
    const events = parseIndex(index);
    const pioneer = events.filter((e) => e.kind.startsWith('pioneer-'));
    expect(pioneer).toHaveLength(50);
    expect(pioneer.every((e) => e.date! >= '2026-11-01' && e.date! <= '2026-11-30')).toBe(true);
    expect(events.find((e) => e.kind === 'pioneer-showcase-challenge')).toEqual({
      url: 'https://www.mtgo.com/decklist/pioneer-showcase-challenge-2026-11-2912860159',
      kind: 'pioneer-showcase-challenge',
      date: '2026-11-29',
    });
  });

  it('reads the embedded event JSON', () => {
    const d = extractEventData(challenge);
    expect(d.decklists).toHaveLength(32);
    expect(() => extractEventData('<html></html>')).toThrow(/no decklist data/);
  });

  it('parses a challenge: placings, merged duplicate rows, sideboards', () => {
    const decks = parseEvent(challenge, CHALLENGE_URL, 'pioneer');
    expect(decks).toHaveLength(32);
    expect(new Set(decks.map((d) => d.url)).size).toBe(32);
    const winner = decks.find((d) => d.player === 'moreno13')!;
    expect(winner).toMatchObject({
      site: 'mtgo',
      format: 'pioneer',
      archetypeRaw: null,
      eventName: 'Pioneer Challenge 32 #12860516',
      eventDate: '2026-12-03',
      finish: '1st',
    });
    expect(winner.url.startsWith(`${CHALLENGE_URL}#`)).toBe(true);
    // "1 Thor" and "2 Thor" rows become one entry.
    const peter = decks.find((d) => d.player === 'peter780108')!;
    expect(peter.main.filter((c) => c.name === 'Thor, God of Thunder')).toEqual([{ name: 'Thor, God of Thunder', qty: 3 }]);
    expect(peter.finish).toBe('Top 8');
    for (const d of decks) {
      expect(total(d.main)).toBeGreaterThanOrEqual(60);
      expect(total(d.side)).toBeLessThanOrEqual(15);
    }
    expect(decks.filter((d) => d.finish && /^(1st|2nd|Top 4|Top 8)$/.test(d.finish))).toHaveLength(8);
    expect(decks.find((d) => d.player === 'duke12')!.finish).toBe('9th');
  });

  it('parses a league: 5-0 records', () => {
    const decks = parseEvent(league, LEAGUE_URL, 'pioneer');
    expect(decks).toHaveLength(3);
    expect(decks.every((d) => d.finish === '5-0' && d.eventName === 'Pioneer League' && d.eventDate === '2026-12-04')).toBe(true);
    expect(decks.every((d) => total(d.main) >= 60)).toBe(true);
  });

  it('labels placings', () => {
    expect([1, 2, 3, 4, 5, 8].map((r) => finishFromRank(r, null))).toEqual(['1st', '2nd', 'Top 4', 'Top 4', 'Top 8', 'Top 8']);
    expect(finishFromRank(null, 11)).toBe('11th');
    expect(finishFromRank(null, 22)).toBe('22nd');
    expect(finishFromRank(null, null)).toBeNull();
  });
});

describe('MtgoScraper', () => {
  const NOW = new Date('2026-12-05T12:00:00Z');
  const DEC_INDEX = '<html><head><title>December 2026 Decklists | Magic: The Gathering Online</title></head><body><ul></ul></body></html>';

  it('retries an index page that comes back as another month, and flags the hole if it persists', async () => {
    let novCalls = 0;
    const f = new FakeFetcher([
      ['https://www.mtgo.com/decklists', DEC_INDEX],
      // November's URL answers with December's index twice, then the real page.
      [(u) => u.endsWith('/decklists/2026/11') && ++novCalls <= 2, DEC_INDEX],
      ['https://www.mtgo.com/decklists/2026/11', index],
      [(u) => u.includes('/decklist/'), league],
    ]);
    const ok = await new MtgoScraper(f, { now: () => NOW }).listRecent('pioneer', '2026-11-29');
    expect(novCalls).toBe(3);
    expect(ok.complete).toBe(true);
    expect(ok.refs.length).toBeGreaterThan(0);

    const g = new FakeFetcher([[(u) => u.includes('/decklists'), DEC_INDEX]]);
    const bad = await new MtgoScraper(g, { now: () => NOW }).listRecent('pioneer', '2026-11-29');
    expect(bad.complete).toBe(false);
    expect(bad.warnings).toEqual(['index for 2026-11 (https://www.mtgo.com/decklists/2026/11) kept returning another page']);
  });

  it('reads the month from an index page title', () => {
    expect(indexMonth(index)).toBe('2026-11');
    expect(indexMonth(DEC_INDEX)).toBe('2026-12');
    expect(indexMonth(challenge)).toBeNull();
  });


  it('lists events from the month indexes and serves decks without more requests', async () => {
    const f = new FakeFetcher([
      ['https://www.mtgo.com/decklists', DEC_INDEX],
      ['https://www.mtgo.com/decklists/2026/11', index],
      [(u) => u.includes('/decklist/pioneer-league'), league],
      // Listed but not published yet: the link lands on the index page.
      [(u) => u.includes('/decklist/pioneer-last-chance'), index],
      [(u) => u.includes('/decklist/pioneer-'), challenge],
    ]);
    const s = new MtgoScraper(f, { now: () => NOW });
    const { refs, complete, warnings } = await s.listRecent('pioneer', '2026-11-28');
    expect(complete).toBe(true);
    const events = f.calls.filter((u) => u.includes('/decklist/'));
    // Only Pioneer events on or after since: no Standard/Modern pages fetched.
    expect(events.every((u) => /\/decklist\/pioneer-.*-2026-11-(2[89]|30)/.test(u))).toBe(true);
    expect(events.length).toBeGreaterThan(0);
    expect(refs.length).toBeGreaterThan(events.length);
    expect(refs[0]).not.toHaveProperty('main');
    expect(events.some((u) => u.includes('pioneer-last-chance'))).toBe(true);
    expect(refs.some((r) => r.url.includes('pioneer-last-chance'))).toBe(false);
    // Each unpublished event is tried 3 times, then reported as a warning.
    const lastChance = events.filter((u) => u.includes('pioneer-last-chance'));
    expect(lastChance.length).toBe(3 * new Set(lastChance).size);
    expect(warnings!.some((w) => w.includes('pioneer-last-chance'))).toBe(true);

    const before = f.calls.length;
    const deck = await s.fetchDeck(refs[0]!);
    expect(f.calls.length).toBe(before);
    expect(total(deck.main)).toBeGreaterThanOrEqual(60);
  });

  it('refetches the event page for a deck it has not seen', async () => {
    const f = new FakeFetcher([[CHALLENGE_URL, challenge]]);
    const s = new MtgoScraper(f);
    const url = parseEvent(challenge, CHALLENGE_URL, 'pioneer')[5]!.url;
    const deck = await s.fetchDeck({ site: 'mtgo', url, format: 'pioneer', archetypeRaw: null, eventName: null, eventDate: null, finish: null, player: null });
    expect(f.calls).toEqual([CHALLENGE_URL]);
    expect(deck.url).toBe(url);
  });
});
