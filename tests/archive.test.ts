import { describe, expect, it } from 'vitest';
import { archetypeKey, displayName } from '../src/core/archive/archetypes';
import { ArchiveStore } from '../src/core/archive/archiveStore';
import { MtgDecksScraper } from '../src/core/archive/scrapers/mtgdecks';
import { listingStart, syncArchive, syncDue } from '../src/core/archive/sync';
import type { ArchiveFormat, DeckRef, RawDeck, Scraper, Site } from '../src/core/archive/types';
import { openDb } from '../src/core/db/db';
import { FakeFetcher, fixture } from './scrapers/fakes';

describe('archetype normalization', () => {
  it.each([
    [['Rakdos Midrange', 'B/R Midrange', 'BR Midrange', 'Black-Red Midrange'], 'Rakdos Midrange'],
    [['Mono-Red Aggro', 'Mono Red Aggro', 'Red Deck Wins', 'RDW'], 'Mono-Red Aggro'],
    [['Izzet Phoenix', 'UR Phoenix', 'U/R Phoenix'], 'Izzet Phoenix'],
    [['4c Omnath', 'Four-Color Omnath', '4-Color Omnath'], '4c Omnath'],
    [['5c Ramp', 'Five-Color Ramp'], '5c Ramp'],
    [['4/5C Control', '4/5c Control', '4c Control', '4-5C Control', 'Four Color Control'], '4c Control'],
    [['Selesnya Company', 'G/W Company', 'GW Company'], 'Selesnya Company'],
    [['Lotus Field Combo', 'lotus field combo'], 'Lotus Field Combo'],
  ])('%j → %s', (names, expected) => {
    const keys = new Set(names.map(archetypeKey));
    expect(keys.size).toBe(1);
    expect(displayName([...keys][0]!)).toBe(expected);
  });

  it('keeps distinct archetypes apart', () => {
    expect(archetypeKey('Rakdos Midrange')).not.toBe(archetypeKey('Rakdos Sacrifice'));
    expect(archetypeKey('Domain Ramp')).not.toBe(archetypeKey('5c Ramp'));
  });
});

const raw = (url: string, archetype: string, date: string, main: [string, number][], side: [string, number][] = []): RawDeck => ({
  site: 'mtggoldfish',
  url,
  format: 'pioneer',
  archetypeRaw: archetype,
  eventName: 'Challenge',
  eventDate: date,
  finish: '1st',
  player: 'p',
  main: main.map(([name, qty]) => ({ name, qty })),
  side: side.map(([name, qty]) => ({ name, qty })),
});

describe('ArchiveStore', () => {
  it('stores decks with canonical names and merged archetypes', () => {
    const s = new ArchiveStore(openDb(':memory:'));
    s.saveDeck(raw('u1', 'Rakdos Midrange', '2026-12-01', [['Thoughtseize', 4], ['A-Fable of the Mirror-Breaker // Reflection of Kiki-Jiki', 4]]));
    s.saveDeck({ ...raw('u2', 'BR Midrange', '2026-11-20', [['Thoughtseize', 3]]), site: 'mtgtop8' });
    s.saveDeck(raw('u3', 'Izzet Phoenix', '2026-10-01', [['Arclight Phoenix', 4]]));
    const c = s.candidates('pioneer', '2026-11-01');
    expect(c.map((l) => [l.url, l.archetype])).toEqual([
      ['u1', 'Rakdos Midrange'],
      ['u2', 'Rakdos Midrange'],
    ]);
    expect([...c[0]!.main].sort()).toEqual([['Fable of the Mirror-Breaker', 4], ['Thoughtseize', 4]]);
    expect(s.isKnown('u3')).toBe(true);
    expect(s.prune('2026-11-01')).toBe(1);
    expect(s.isKnown('u3')).toBe(false);
  });

  it('re-saving a URL replaces it, and user aliases re-point existing decks', () => {
    const s = new ArchiveStore(openDb(':memory:'));
    s.saveDeck(raw('u1', 'Niv to Light', '2026-12-01', [['Niv-Mizzet Reborn', 1]]));
    s.saveDeck(raw('u1', 'Niv to Light', '2026-12-01', [['Niv-Mizzet Reborn', 2]]));
    s.saveDeck(raw('u2', 'Niv 2 Light', '2026-12-01', [['Niv-Mizzet Reborn', 1]]));
    expect(s.candidates('pioneer', '2026-01-01')).toHaveLength(2);
    s.addAlias('pioneer', 'Niv 2 Light', 'Niv to Light');
    const c = s.candidates('pioneer', '2026-01-01');
    expect(c.map((l) => l.archetype)).toEqual(['Niv to Light', 'Niv to Light']);
    expect(c.find((l) => l.url === 'u1')!.main.get('Niv-Mizzet Reborn')).toBe(2);
  });
});

class FakeScraper implements Scraper {
  fetched: string[] = [];
  listedSince: string[] = [];
  onFetch?: (url: string) => void;
  constructor(readonly site: Site, private refs: DeckRef[], private failOn = new Set<string>()) {}
  async listRecent(format: ArchiveFormat, since: string) {
    this.listedSince.push(since);
    return { refs: this.refs.filter((r) => r.format === format && (r.eventDate ?? '') >= since), complete: true };
  }
  async fetchDeck(ref: DeckRef): Promise<RawDeck> {
    this.fetched.push(ref.url);
    this.onFetch?.(ref.url);
    if (this.failOn.has(ref.url)) throw new Error('boom');
    return { ...ref, main: [{ name: 'Card', qty: 4 }], side: [] };
  }
}

describe('syncArchive', () => {
  const ref = (site: Site, url: string, date: string): DeckRef => ({
    site, url, format: 'pioneer', archetypeRaw: 'X', eventName: null, eventDate: date, finish: null, player: null,
  });
  const now = Date.parse('2026-12-04T12:00:00Z');

  it('fetches new decks incrementally and isolates failures', async () => {
    const s = new ArchiveStore(openDb(':memory:'));
    const a = new FakeScraper('mtggoldfish', [ref('mtggoldfish', 'a1', '2026-12-01'), ref('mtggoldfish', 'a2', '2026-10-01')]);
    const b = new FakeScraper('mtgtop8', [ref('mtgtop8', 'b1', '2026-12-02'), ref('mtgtop8', 'b2', '2026-12-02')], new Set(['b2']));
    const bad: Scraper = { site: 'mtgdecks', listRecent: async () => { throw new Error('403'); }, fetchDeck: async () => { throw new Error(); } };
    const r1 = await syncArchive(s, [a, b, bad], { formats: ['pioneer'], now });
    expect(r1.added).toBe(2); // a2 is outside the 30-day window; b2 failed
    expect(r1.errors).toEqual([{ site: 'mtgdecks', format: 'pioneer', error: '403' }]);
    const r2 = await syncArchive(s, [a, b], { formats: ['pioneer'], now });
    expect(r2.added).toBe(0);
    expect(a.fetched).toEqual(['a1']);
    expect(s.syncStatus().map((x) => [x.site, x.total, x.error])).toEqual([
      ['mtgdecks', 0, '403'],
      ['mtggoldfish', 1, null],
      ['mtgtop8', 1, null],
    ]);
  });

  // One deck a day for 40 days back from 2026-12-04, newest first.
  const daily = (site: Site) =>
    Array.from({ length: 40 }, (_, i) => ref(site, `${site}-${i}`, new Date(now - i * 86400_000).toISOString().slice(0, 10)));

  it('backfills older decks even when the newest ones are already stored', async () => {
    const s = new ArchiveStore(openDb(':memory:'));
    // An earlier run stored only the 3 newest decks before it was interrupted.
    for (const r of daily('mtgtop8').slice(0, 3)) s.saveDeck({ ...r, main: [{ name: 'Card', qty: 4 }], side: [] });
    const sc = new FakeScraper('mtgtop8', daily('mtgtop8'));
    const r = await syncArchive(s, [sc], { formats: ['pioneer'], now });
    expect(sc.listedSince).toEqual(['2026-11-04']);
    expect(r).toEqual({ added: 28, errors: [], warnings: [] }); // days 3..30 of the window
    expect(sc.fetched[0]).toBe('mtgtop8-3');
    expect(s.coverage('mtgtop8', 'pioneer')).toEqual({ since: '2026-11-04', until: '2026-12-04' });
  });

  it('resumes an interrupted run, then re-lists only recent days', async () => {
    const s = new ArchiveStore(openDb(':memory:'));
    const sc = new FakeScraper('mtgtop8', daily('mtgtop8'));
    const ctl = new AbortController();
    sc.onFetch = () => sc.fetched.length === 5 && ctl.abort();
    const r1 = await syncArchive(s, [sc], { formats: ['pioneer'], now, signal: ctl.signal });
    expect(r1.added).toBe(5);
    expect(s.coverage('mtgtop8', 'pioneer')).toBeNull(); // cut short: nothing marked covered
    expect(s.syncStatus()[0]!.error).toBe('cancelled');

    sc.fetched = [];
    const r2 = await syncArchive(s, [sc], { formats: ['pioneer'], now });
    expect(r2.added).toBe(31 - 5);
    expect(sc.fetched[0]).toBe('mtgtop8-5'); // picks up where the first run stopped
    expect(s.coverage('mtgtop8', 'pioneer')).toEqual({ since: '2026-11-04', until: '2026-12-04' });

    // Next day: only the last week (plus the new day) is listed again.
    const r3 = await syncArchive(s, [sc], { formats: ['pioneer'], now: now + 86400_000 });
    expect(sc.listedSince.at(-1)).toBe('2026-11-27');
    expect(r3).toEqual({ added: 0, errors: [], warnings: [] });
    expect(s.coverage('mtgtop8', 'pioneer')).toEqual({ since: '2026-11-04', until: '2026-12-05' });
  });

  it('chooses where to stop listing from coverage', () => {
    expect(listingStart(null, '2026-11-04')).toEqual({ since: '2026-11-04', incremental: false });
    // Covered range starts after the window start: the gap must be backfilled.
    expect(listingStart({ since: '2026-11-20', until: '2026-12-03' }, '2026-11-04').incremental).toBe(false);
    // Covered range ended before the window start (app unused for weeks): full listing.
    expect(listingStart({ since: '2026-09-01', until: '2026-10-01' }, '2026-11-04').incremental).toBe(false);
    expect(listingStart({ since: '2026-11-01', until: '2026-12-03' }, '2026-11-04')).toEqual({ since: '2026-11-26', incremental: true });
    expect(listingStart({ since: '2026-11-01', until: '2026-11-06' }, '2026-11-04')).toEqual({ since: '2026-11-04', incremental: true });
  });

  it('reports a listing with nothing in it as an error', async () => {
    const s = new ArchiveStore(openDb(':memory:'));
    const r = await syncArchive(s, [new FakeScraper('mtgdecks', [])], { formats: ['pioneer'], now });
    expect(r.errors).toEqual([{ site: 'mtgdecks', format: 'pioneer', error: 'listing returned no decks since 2026-11-04 (page layout changed?)' }]);
    expect(s.coverage('mtgdecks', 'pioneer')).toBeNull();
  });

  it('marks runs left unfinished by an earlier session as interrupted', async () => {
    const s = new ArchiveStore(openDb(':memory:'));
    s.startRun('mtgdecks', 'pioneer', now - 3600_000);
    await syncArchive(s, [], { formats: ['pioneer'], now });
    expect(s.syncStatus()).toMatchObject([{ site: 'mtgdecks', error: 'interrupted before finishing' }]);
  });

  describe('against saved mtgdecks pages', () => {
    const NOW = Date.parse('2026-12-04T12:00:00Z');
    const pages = (tournament: string) =>
      new FakeFetcher([
        ['https://mtgdecks.net/Pioneer/tournaments', fixture('mtgdecks', 'tournaments.html')],
        ['https://mtgdecks.net/Pioneer/tournaments/page:2', '<html><body></body></html>'],
        [(u) => u.includes('-tournament-'), tournament],
        [(u) => u.includes('-decklist-by-'), fixture('mtgdecks', 'deck-3206155.html')],
      ]);

    it('fetches the decks behind an already-stored newest deck', async () => {
      const s = new ArchiveStore(openDb(':memory:'));
      const known = 'https://mtgdecks.net/Pioneer/jund-sacrifice-decklist-by-moreno13-3206155';
      s.saveDeck({ ...ref('mtgdecks', known, '2026-12-03'), main: [{ name: 'Card', qty: 4 }], side: [] });
      const f = pages(fixture('mtgdecks', 'tournament.html'));
      const r = await syncArchive(s, [new MtgDecksScraper(f, { now: () => new Date(NOW) })], { formats: ['pioneer'], now: NOW });
      expect(r).toEqual({ added: 3, errors: [], warnings: [] });
      expect(f.calls).not.toContain(known);
    });

    it('reports tournament pages without decks as an error', async () => {
      const s = new ArchiveStore(openDb(':memory:'));
      const empty = fixture('mtgdecks', 'tournament.html').replace(/-decklist-by-/g, '-something-else-');
      const r = await syncArchive(s, [new MtgDecksScraper(pages(empty), { now: () => new Date(NOW) })], { formats: ['pioneer'], now: NOW });
      expect(r.errors).toHaveLength(1);
      expect(r.errors[0]!.error).toMatch(/listing returned no decks/);
    });
  });

  it('knows when the daily sync is due', () => {
    expect(syncDue(null, now)).toBe(true);
    expect(syncDue(now - 3600_000, now)).toBe(false);
    expect(syncDue(now - 25 * 3600_000, now)).toBe(true);
  });
});

describe('labelMyDecks', () => {
  it('stores an automatic archetype label for my decks', async () => {
    const { Store } = await import('../src/core/db/store');
    const { labelMyDecks } = await import('../src/core/matching/labelDecks');
    const db = openDb(':memory:');
    const archive = new ArchiveStore(db);
    const today = new Date().toISOString().slice(0, 10);
    archive.saveDeck(raw('p1', 'Izzet Phoenix', today, [['Arclight Phoenix', 4], ['Opt', 4], ['Island', 8]]));
    archive.saveDeck(raw('r1', 'Rakdos Midrange', today, [['Thoughtseize', 4], ['Swamp', 8]]));
    const store = new Store(db);
    store.upsertDeckVersion({ deckId: 'mine', name: 'Birds', arenaVersion: 1, main: [{ grpId: 1, qty: 4 }, { grpId: 2, qty: 4 }, { grpId: 3, qty: 8 }], side: [] }, 1);
    const names: Record<number, string> = { 1: 'Arclight Phoenix', 2: 'Opt', 3: 'Island' };
    expect(labelMyDecks(db, archive, (id) => names[id] ?? null)).toBe(1);
    expect(db.prepare('SELECT archetype_auto FROM decks').get()).toEqual({ archetype_auto: 'Izzet Phoenix' });
  });
});

describe('cross-site dedupe', () => {
  it('returns a list mirrored on two sites once, but keeps different players', () => {
    const s = new ArchiveStore(openDb(':memory:'));
    s.saveDeck(raw('g1', 'Rakdos Midrange', '2026-12-01', [['Thoughtseize', 4]]));
    s.saveDeck({ ...raw('t1', 'BR Midrange', '2026-12-01', [['thoughtseize', 4]]), site: 'mtgtop8' });
    s.saveDeck({ ...raw('t2', 'Rakdos Midrange', '2026-12-01', [['Thoughtseize', 4]]), site: 'mtgtop8', player: 'someone else' });
    expect(s.candidates('pioneer', '2026-11-01').map((l) => l.url)).toEqual(['g1', 't2']);
  });
});

describe('labelUnnamed', () => {
  const card = (n: string, q = 4): [string, number] => [n, q];
  const izzet = [card('Arclight Phoenix'), card('Opt'), card('Consider'), card('Spikefield Hazard'), card('Steam Vents'), card('Island', 8)];
  const rakdos = [card('Thoughtseize'), card('Fatal Push'), card('Bloodtithe Harvester'), card('Blood Crypt'), card('Swamp', 8)];
  const mtgo = (url: string, main: [string, number][], player = 'p') => ({ ...raw(url, '', '2026-12-01', main), site: 'mtgo' as const, archetypeRaw: null, player });

  it('names MTGO lists from an exact twin, else from similar named lists', () => {
    const s = new ArchiveStore(openDb(':memory:'));
    s.saveDeck({ ...raw('t1', 'UR Phoenix', '2026-12-01', izzet), site: 'mtgtop8', player: 'alice' });
    s.saveDeck({ ...raw('t2', 'Rakdos Midrange', '2026-12-01', rakdos), site: 'mtgtop8', player: 'bob' });
    s.saveDeck(mtgo('m-twin', izzet, 'alice')); // same 75 + player as t1
    s.saveDeck(mtgo('m-close', [...rakdos.slice(0, 4), card('Swamp', 6), card('Duress', 2)], 'carol'));
    s.saveDeck(mtgo('m-other', [card('Lotus Field'), card('Hidden Strings'), card('Forest', 12)], 'dave'));
    expect(s.labelUnnamed('pioneer', '2026-11-01')).toBe(2);
    const arch = (url: string) => s.candidates('pioneer', '2026-11-01').find((l) => l.url === url)?.archetype;
    expect(arch('m-close')).toBe('Rakdos Midrange');
    expect(arch('m-other')).toBe('Unknown');
    // The twin is deduped out of candidates, but carries the name in the DB.
    expect(s.deck(s.candidates('pioneer', '2026-11-01').find((l) => l.url === 't1')!.id)!.archetype).toBe('Izzet Phoenix');
    const twin = s.db.prepare("SELECT a.canonical_name AS n FROM source_decks d JOIN archetypes a ON a.id = d.archetype_id WHERE url = 'm-twin'").get() as { n: string };
    expect(twin.n).toBe('Izzet Phoenix');
    // relabelDecks leaves them named.
    s.relabelDecks();
    expect(arch('m-close')).toBe('Rakdos Midrange');
  });
});

describe('labelOpponents', () => {
  it('labels stored matches from revealed cards', async () => {
    const { Store } = await import('../src/core/db/store');
    const { labelOpponents } = await import('../src/core/matching/labelDecks');
    const { fixtureLines, runTracker, testFrontFace } = await import('./helpers');
    const db = openDb(':memory:');
    const store = new Store(db);
    const m = runTracker(fixtureLines('bo3-explorer-win.log.gz'), { frontFace: testFrontFace }).events.find((e) => e.kind === 'matchEnded')!.match;
    const names: Record<number, string> = {};
    for (const g of m.games) for (const id of g.oppSeen.keys()) names[id] = `Card${id}`;
    store.saveMatch(m, { cardName: (id) => names[id] });
    const archive = new ArchiveStore(db);
    const today = new Date().toISOString().slice(0, 10);
    const ids = Object.keys(names).map(Number);
    archive.saveDeck(raw('bg', 'Golgari Explorer', today, ids.slice(0, 12).map((id) => [`Card${id}`, 4] as [string, number])));
    archive.saveDeck(raw('ur', 'Izzet Phoenix', today, [['Arclight Phoenix', 4]]));
    expect(labelOpponents(db, archive)).toBe(1);
    expect(db.prepare('SELECT opp_archetype FROM matches').get()).toEqual({ opp_archetype: 'Golgari Explorer' });
    // Re-saving the match (log replay) keeps the label.
    store.saveMatch(m, { cardName: (id) => names[id] });
    expect(db.prepare('SELECT opp_archetype FROM matches').get()).toEqual({ opp_archetype: 'Golgari Explorer' });
  });
});
