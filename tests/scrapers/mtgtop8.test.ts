import { describe, expect, it } from 'vitest';
import { MtgTop8Scraper, mapFormat, parseDeck, parseSearchResults, searchUrl } from '../../src/core/archive/scrapers/mtgtop8';
import { FakeFetcher, fixture } from './fakes';

const search = fixture('mtgtop8', 'search.html');
const deckTxt = fixture('mtgtop8', 'deck-919490.txt', 'latin1');

describe('mtgtop8 parsers', () => {
  it('parses search result rows', () => {
    const { rows, hasNext, total } = parseSearchResults(search);
    expect(total).toBe(357);
    expect(hasNext).toBe(true);
    expect(rows).toHaveLength(7);
    expect(rows[1]).toEqual({
      url: 'https://www.mtgtop8.com/event?e=94800&d=919490&f=PI',
      deckId: '919490',
      eventId: '94800',
      format: 'pioneer',
      archetype: 'Jund Biotech Sacrifice',
      player: 'Capitano_CL',
      eventName: 'MTGO Last Chance',
      finish: '1',
      date: '2026-12-02',
    });
    const paper = rows.at(-1)!;
    expect(paper.eventName).toBe('Weekly Event @ Redraft Store (Katowice, Poland)');
    expect(paper.date).toBe('2026-11-30');
  });

  it('detects the last page', () => {
    const last = search.replace(/<div class=Nav_norm onclick=PageSubmit\(2\)>Next<\/div>/, '<div class=Nav_PN_no>Next</div>');
    expect(parseSearchResults(last).hasNext).toBe(false);
  });

  it('parses the MTGO export with main and sideboard separated', () => {
    const { main, side } = parseDeck(deckTxt);
    expect(main.reduce((s, c) => s + c.qty, 0)).toBe(60);
    expect(side.reduce((s, c) => s + c.qty, 0)).toBe(15);
    expect(main).toContainEqual({ name: 'Swamp', qty: 2 });
    expect(main).toContainEqual({ name: "Witch's Oven", qty: 4 });
    expect(side).toContainEqual({ name: 'Ygra, Eater of All', qty: 2 });
    expect(main.find((c) => c.name === 'Thoughtseize')?.qty).toBe(2);
    expect(side.find((c) => c.name === 'Thoughtseize')?.qty).toBe(2);
  });

  it('maps format names and codes', () => {
    expect(mapFormat('PI')).toBe('pioneer');
    expect(mapFormat('Standard')).toBe('standard');
    expect(mapFormat('Modern')).toBeNull();
    expect(searchUrl('standard', '2026-11-04', 2)).toBe('https://www.mtgtop8.com/search?format=ST&date_start=04/11/2026&current_page=2');
  });
});

describe('MtgTop8Scraper', () => {
  it('lists refs, filters by date and fetches the MTGO export', async () => {
    const page2 = search.replace(/<div class=Nav_norm onclick=PageSubmit\(2\)>Next<\/div>/, '');
    const f = new FakeFetcher([
      [(u) => u.endsWith('current_page=1'), search],
      [(u) => u.endsWith('current_page=2'), page2],
      ['https://www.mtgtop8.com/mtgo?d=919490', deckTxt],
    ]);
    const s = new MtgTop8Scraper(f);
    const { refs, complete } = await s.listRecent('pioneer', '2026-12-01');
    expect(complete).toBe(true);
    // Page 1 is fetched, page 2 too (has next); 30/11 rows are filtered out, duplicates across pages dropped.
    expect(f.calls).toEqual([
      'https://www.mtgtop8.com/search?format=PI&date_start=01/12/2026&current_page=1',
      'https://www.mtgtop8.com/search?format=PI&date_start=01/12/2026&current_page=2',
    ]);
    expect(refs).toHaveLength(6);
    expect(refs.every((r) => r.site === 'mtgtop8' && r.format === 'pioneer' && r.eventDate! >= '2026-12-01')).toBe(true);

    const deck = await s.fetchDeck(refs[1]!);
    expect(deck.player).toBe('Capitano_CL');
    expect(deck.main).toHaveLength(18);
    expect(deck.side).toHaveLength(7);
  });

  it('reports an incomplete listing when it hits the page cap', async () => {
    const f = new FakeFetcher([[() => true, search]]);
    const { refs, complete } = await new MtgTop8Scraper(f, { maxPages: 2 }).listRecent('pioneer', '2026-11-01');
    expect(complete).toBe(false);
    expect(refs.length).toBeGreaterThan(0);
    expect(f.calls).toHaveLength(2);
  });
});
