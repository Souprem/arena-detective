import * as cheerio from 'cheerio';
import { describe, expect, it } from 'vitest';
import {
  MtgDecksScraper,
  inferDayMonth,
  normalizeFinish,
  parseDeckPage,
  parseEventList,
  parseTournament,
} from '../../src/core/archive/scrapers/mtgdecks';
import { FakeFetcher, fixture } from './fakes';

const list = fixture('mtgdecks', 'tournaments.html');
const event = fixture('mtgdecks', 'tournament.html');
const deck = fixture('mtgdecks', 'deck-3206155.html');
const NOW = new Date('2026-12-04T12:00:00Z');
const total = (l: { qty: number }[]) => l.reduce((s, c) => s + c.qty, 0);

describe('mtgdecks parsers', () => {
  it('parses the event list with year-less dates and the next page link', () => {
    const { events, nextUrl } = parseEventList(list, NOW);
    expect(events).toHaveLength(4);
    expect(events[0]).toEqual({
      url: 'https://mtgdecks.net/Pioneer/mtgo-pioneer-challenge-32-12860516-tournament-283261',
      name: 'MTGO Pioneer Challenge 32 #12860516',
      date: '2026-12-03',
      format: 'pioneer',
    });
    expect(nextUrl).toBe('https://mtgdecks.net/Pioneer/tournaments/page:2');
  });

  it('infers the year of "DD-Mon" dates', () => {
    expect(inferDayMonth('03-Dec', NOW)).toBe('2026-12-03');
    expect(inferDayMonth('05-Dec', NOW)).toBe('2026-12-05'); // within a day of slack
    expect(inferDayMonth('28-Dec', new Date('2027-01-02T00:00:00Z'))).toBe('2026-12-28');
    expect(inferDayMonth('nope', NOW)).toBeNull();
  });

  it('parses a tournament page', () => {
    const t = parseTournament(event);
    expect(t.name).toBe('MTGO Pioneer Challenge 32 #12860516');
    expect(t.date).toBe('2026-12-03');
    expect(t.decks).toHaveLength(4);
    expect(t.decks[0]).toEqual({
      url: 'https://mtgdecks.net/Pioneer/jund-sacrifice-decklist-by-moreno13-3206155',
      archetype: 'Jund Sacrifice',
      deckName: 'Jund Sacrifice',
      player: 'moreno13',
      finish: '1st (8-1)',
    });
    expect(t.decks.map((d) => d.finish)).toEqual(['1st (8-1)', '2nd (6-3)', 'Top4 (6-2)', 'Top4 (6-2)']);
  });

  it('normalizes finishes and decodes double-escaped names', () => {
    expect(normalizeFinish('Top8 (5 - 2) 71%')).toBe('Top8 (5-2)');
    expect(normalizeFinish('5 - 0')).toBe('5-0');
    const html = event.replace('>Jund Sacrifice</a>', '>Lumra&amp;#039;s Scapeshift</a>');
    expect(parseTournament(html).decks[0]!.deckName).toBe("Lumra's Scapeshift");
  });

  it('parses the deck page from the Arena export', () => {
    const { main, side } = parseDeckPage(deck);
    expect(total(main)).toBe(60);
    expect(total(side)).toBe(15);
    expect(main).toContainEqual({ name: 'Mountain', qty: 7 });
    expect(main).toContainEqual({ name: 'Callous Sell-Sword', qty: 4 });
    expect(side).toContainEqual({ name: 'Questing Druid', qty: 4 });
  });

  it('falls back to the card table when the export is missing', () => {
    const $ = cheerio.load(deck);
    $('textarea').remove();
    const fromTable = parseDeckPage($.html());
    expect(fromTable).toEqual(parseDeckPage(deck));
  });
});

describe('MtgDecksScraper', () => {
  it('lists refs from events and fetches decks', async () => {
    const f = new FakeFetcher([
      ['https://mtgdecks.net/Pioneer/tournaments', list],
      [(u) => u.includes('-tournament-'), event],
      ['https://mtgdecks.net/Pioneer/jund-sacrifice-decklist-by-moreno13-3206155', deck],
    ]);
    const s = new MtgDecksScraper(f, { now: () => NOW, maxPages: 1 });
    const { refs, complete } = await s.listRecent('pioneer', '2026-11-04');
    expect(complete).toBe(false); // stopped at the page cap with a next page left
    // 4 events, all served the same fixture: decks are de-duplicated by URL.
    expect(f.calls.filter((u) => u.includes('-tournament-'))).toHaveLength(4);
    expect(refs).toHaveLength(4);
    expect(refs[0]).toMatchObject({ site: 'mtgdecks', format: 'pioneer', eventDate: '2026-12-03', player: 'moreno13' });
    const d = await s.fetchDeck(refs[0]!);
    expect(total(d.main)).toBe(60);
  });

  it('stops before events older than since', async () => {
    const f = new FakeFetcher([['https://mtgdecks.net/Pioneer/tournaments', list]]);
    const listing = await new MtgDecksScraper(f, { now: () => NOW }).listRecent('pioneer', '2026-12-10');
    expect(listing).toEqual({ refs: [], complete: true });
    expect(f.calls).toHaveLength(1);
  });
});
