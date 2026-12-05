import { describe, expect, it } from 'vitest';
import {
  MtgGoldfishScraper,
  deckIdFromUrl,
  parseDeck,
  parseDeckPage,
  parseTournament,
  parseTournamentSearch,
  searchUrl,
} from '../../src/core/archive/scrapers/mtggoldfish';
import { FakeFetcher, fixture } from './fakes';

const searchHtml = fixture('mtggoldfish', 'tournament-search.html');
const league = fixture('mtggoldfish', 'tournament-league.html');
const challenge = fixture('mtggoldfish', 'tournament-challenge.html');

describe('mtggoldfish parsers', () => {
  it('parses the tournament search page and its next link', () => {
    const { events, nextUrl } = parseTournamentSearch(searchHtml);
    expect(events).toHaveLength(6);
    expect(events[0]).toEqual({
      url: 'https://www.mtggoldfish.com/tournament/68594',
      name: 'Pioneer League 2026-12-04',
      date: '2026-12-04',
      format: 'pioneer',
      deckCount: 3,
    });
    expect(events[2]).toMatchObject({ name: 'Pioneer Challenge 32 2026-12-03', deckCount: 32 });
    expect(nextUrl).toBe(
      'https://www.mtggoldfish.com/tournament_searches/create?tournament_search[name]=&tournament_search[format]=pioneer&tournament_search[date_range]=11%2F04%2F2026+-+12%2F04%2F2026&page=2',
    );
  });

  it('parses a league page (records as finish)', () => {
    const t = parseTournament(league);
    expect(t).toMatchObject({ name: 'Pioneer League 2026-12-04', date: '2026-12-04', format: 'pioneer' });
    expect(t.decks).toEqual([
      { url: 'https://www.mtggoldfish.com/deck/8064331', archetype: 'Selesnya Angels', player: 'ElCucuy', finish: '5-0' },
      { url: 'https://www.mtggoldfish.com/deck/8064105', archetype: 'Temur Lessons', player: 'firstshot', finish: '5-0' },
      { url: 'https://www.mtggoldfish.com/deck/8064199', archetype: 'Selesnya Angels', player: 'itstime', finish: '5-0' },
    ]);
  });

  it('parses a challenge page (places as finish, colour-only archetypes kept raw)', () => {
    const t = parseTournament(challenge);
    expect(t.date).toBe('2026-12-03');
    expect(t.decks.map((d) => d.finish)).toEqual(['1st', '2nd', '3rd', '4th', '5th']);
    expect(t.decks[0]).toMatchObject({ archetype: 'BRG', url: 'https://www.mtggoldfish.com/deck/8063711' });
  });

  it('parses the plain-text deck format (blank line before sideboard)', () => {
    const { main, side } = parseDeck(fixture('mtggoldfish', 'deck.synthetic.txt'));
    expect(main.reduce((s, c) => s + c.qty, 0)).toBe(60);
    expect(side.reduce((s, c) => s + c.qty, 0)).toBe(15);
    expect(main).toContainEqual({ name: 'Swamp', qty: 2 });
    expect(side).toContainEqual({ name: 'Witherbloom Charm', qty: 3 }); // duplicate lines merged
  });

  it('parses a deck page with the hidden deck field, keeping split names', () => {
    const { main, side } = parseDeckPage(fixture('mtggoldfish', 'deck-page.synthetic.html'));
    expect(main).toEqual([
      { name: 'Fire // Ice', qty: 4 },
      { name: 'Brazen Borrower', qty: 4 },
      { name: 'Island', qty: 20 },
      { name: 'Delver of Secrets', qty: 4 },
    ]);
    expect(side).toEqual([
      { name: 'Negate', qty: 3 },
      { name: 'Fire // Ice', qty: 1 },
    ]);
  });

  it('builds search URLs and deck ids', () => {
    expect(searchUrl('standard', '2026-11-04', '2026-12-05')).toContain('tournament_search%5Bdate_range%5D=11%2F04%2F2026+-+12%2F05%2F2026');
    expect(deckIdFromUrl('https://www.mtggoldfish.com/deck/8064331')).toBe('8064331');
  });
});

describe('MtgGoldfishScraper', () => {
  const routes = (): ConstructorParameters<typeof FakeFetcher>[0] => [
    [(u) => u.includes('/tournament_searches/create') && !u.includes('page=2'), searchHtml],
    [(u) => u.includes('page=2'), '<html><body><table></table></body></html>'],
    ['https://www.mtggoldfish.com/tournament/68594', league],
    [(u) => /\/tournament\/\d+$/.test(u), challenge],
  ];

  it('walks search results and tournament pages, stopping at events older than since', async () => {
    const f = new FakeFetcher(routes());
    const s = new MtgGoldfishScraper(f, { now: () => new Date('2026-12-04T12:00:00Z') });
    const refs = await s.listRecent('pioneer', '2026-12-03');
    // Events dated 12-04 and 12-03 (3 of them) are fetched; the 12-02 event ends the walk.
    expect(f.calls.filter((u) => u.includes('/tournament/'))).toEqual([
      'https://www.mtggoldfish.com/tournament/68594',
      'https://www.mtggoldfish.com/tournament/68565',
      'https://www.mtggoldfish.com/tournament/68587',
    ]);
    // The challenge fixture is served for two events; its decks are de-duplicated by URL.
    expect(refs).toHaveLength(3 + 5);
    expect(refs[0]).toEqual({
      site: 'mtggoldfish',
      url: 'https://www.mtggoldfish.com/deck/8064331',
      format: 'pioneer',
      archetypeRaw: 'Selesnya Angels',
      eventName: 'Pioneer League 2026-12-04',
      eventDate: '2026-12-04',
      finish: '5-0',
      player: 'ElCucuy',
    });
  });

  it('stops at the first fully-known event (incremental sync)', async () => {
    const f = new FakeFetcher(routes());
    const s = new MtgGoldfishScraper(f, { now: () => new Date('2026-12-04T12:00:00Z') });
    const refs = await s.listRecent('pioneer', '2026-11-01', (url) => /\/8063[67]\d\d$/.test(url));
    expect(refs.map((r) => r.eventName)).toEqual(['Pioneer League 2026-12-04', 'Pioneer League 2026-12-04', 'Pioneer League 2026-12-04']);
  });

  it('fetches the deck page and parses it', async () => {
    const f = new FakeFetcher([['https://www.mtggoldfish.com/deck/123', fixture('mtggoldfish', 'deck-page.synthetic.html')]]);
    const s = new MtgGoldfishScraper(f);
    const ref = { site: 'mtggoldfish' as const, url: 'https://www.mtggoldfish.com/deck/123', format: 'pioneer' as const, archetypeRaw: null, eventName: null, eventDate: null, finish: null, player: null };
    const deck = await s.fetchDeck(ref);
    expect(deck.main).toHaveLength(4);
    expect(deck.side).toHaveLength(2);
  });
});
