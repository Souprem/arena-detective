import { describe, expect, it } from 'vitest';
import { archetypeKey, displayName } from '../src/core/archive/archetypes';
import { ArchiveStore } from '../src/core/archive/archiveStore';
import { syncArchive, syncDue } from '../src/core/archive/sync';
import type { ArchiveFormat, DeckRef, RawDeck, Scraper, Site } from '../src/core/archive/types';
import { openDb } from '../src/core/db/db';

describe('archetype normalization', () => {
  it.each([
    [['Rakdos Midrange', 'B/R Midrange', 'BR Midrange', 'Black-Red Midrange'], 'Rakdos Midrange'],
    [['Mono-Red Aggro', 'Mono Red Aggro', 'Red Deck Wins', 'RDW'], 'Mono-Red Aggro'],
    [['Izzet Phoenix', 'UR Phoenix', 'U/R Phoenix'], 'Izzet Phoenix'],
    [['4c Omnath', 'Four-Color Omnath', '4-Color Omnath'], '4c Omnath'],
    [['5c Ramp', 'Five-Color Ramp'], '5c Ramp'],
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
  constructor(readonly site: Site, private refs: DeckRef[], private failOn = new Set<string>()) {}
  async listRecent(format: ArchiveFormat, since: string) {
    return this.refs.filter((r) => r.format === format && (r.eventDate ?? '') >= since);
  }
  async fetchDeck(ref: DeckRef): Promise<RawDeck> {
    this.fetched.push(ref.url);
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
