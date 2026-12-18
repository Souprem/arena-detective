import { describe, expect, it } from 'vitest';
import { isColorOnlyName } from '../src/core/archive/archetypes';
import { ArchiveStore, eventKind, goldfishNameFor, playerKey } from '../src/core/archive/archiveStore';
import { buildSnapshot, importSnapshot } from '../src/core/archive/snapshot';
import { syncArchive, type LabelSource } from '../src/core/archive/sync';
import type { ArchiveFormat, DeckRef, RawDeck, Site } from '../src/core/archive/types';
import { openDb } from '../src/core/db/db';

const store = () => new ArchiveStore(openDb(':memory:'));

const CONTROL: [string, number][] = [['Counterspell', 4], ['Cut Down', 4], ['Jace', 3], ['Island', 12], ['Swamp', 10], ['Watery Grave', 4], ['Shoot the Sheriff', 4], ['Deadly Cover-Up', 3], ['Three Steps Ahead', 4], ['Spell Snare', 4], ['Gloomlake Verge', 4], ['Seasoned Cryomancer', 4]];
const AGGRO: [string, number][] = [['Llanowar Elves', 4], ['Forest', 14], ['Plains', 6], ['Temple Garden', 4], ['Ouroboroid', 4], ['Pawpatch Recruit', 4], ['Practiced Offense', 4], ['Bejeweled Warg', 4], ['Surrak', 4], ['Seam Rip', 4], ['Michelangelo', 4], ['Hushwood Verge', 4]];

const deck = (o: Partial<Omit<RawDeck, 'main'>> & { url: string; main: [string, number][] }): RawDeck => ({
  site: 'mtgo' as Site,
  format: 'standard',
  archetypeRaw: null,
  eventName: 'Standard Challenge 32 #1',
  eventDate: '2026-12-04',
  finish: '1st',
  player: 'p',
  ...o,
  main: o.main.map(([name, qty]) => ({ name, qty })),
  side: [],
});

const label = (o: Partial<DeckRef> & { url: string; archetypeRaw: string; player: string }): DeckRef => ({
  site: 'mtggoldfish',
  format: 'standard',
  eventName: 'Standard Challenge 32 2026-12-04',
  eventDate: '2026-12-04',
  finish: '1st',
  ...o,
});

const nameOf = (s: ArchiveStore, url: string) =>
  (s.db.prepare('SELECT a.canonical_name AS n, s.label_source AS src FROM source_decks s LEFT JOIN archetypes a ON a.id = s.archetype_id WHERE s.url = ?').get(url) as {
    n: string | null;
    src: string | null;
  });

describe('goldfish label matching', () => {
  it('normalizes players and event kinds', () => {
    expect(playerKey('_EzMud1')).toBe(playerKey('_ezmud1'));
    expect(eventKind('Standard Challenge 32 #12860523')).toBe('challenge');
    expect(eventKind('MTGO League')).toBe('league');
    expect(eventKind('Last Chance #12859910')).toBe('last chance');
  });

  it('prefers the same day, then a day either side; event kind splits a busy day', () => {
    const labels = [
      { eventName: 'Standard League 2026-12-04', date: '2026-12-04', archetype: 'Dimir Midrange' },
      { eventName: 'Standard Challenge 32 2026-12-04', date: '2026-12-04', archetype: 'Dimir Control' },
      { eventName: 'Standard Challenge 32 2026-12-06', date: '2026-12-06', archetype: 'Izzet Prowess' },
    ];
    expect(goldfishNameFor('Standard Challenge 32 #1', '2026-12-04', labels)).toBe('Dimir Control');
    expect(goldfishNameFor('MTGO League', '2026-12-04', labels)).toBe('Dimir Midrange');
    expect(goldfishNameFor('Some Event', '2026-12-04', labels)).toBeNull(); // ambiguous
    expect(goldfishNameFor('Standard Challenge 32', '2026-12-05', labels)).toBeNull(); // both neighbours, different names
    expect(goldfishNameFor('Standard Challenge 32', '2026-12-07', labels)).toBe('Izzet Prowess');
    expect(goldfishNameFor('x', '2026-12-10', labels)).toBeNull();
  });

  it('treats bare color names as no archetype', () => {
    expect(isColorOnlyName('BRG')).toBe(true);
    expect(isColorOnlyName('WU')).toBe(true);
    expect(isColorOnlyName('Rakdos')).toBe(true);
    expect(isColorOnlyName('Dimir Control')).toBe(false);
    expect(isColorOnlyName('Mono-Red Aggro')).toBe(false);
  });
});

describe('applyGoldfishLabels', () => {
  it('names matched lists after Goldfish, others by resemblance, and leaves strangers alone', () => {
    const s = store();
    s.saveDeck(deck({ url: 'mtgo/1', player: 'Alice', main: CONTROL }));
    s.saveDeck(deck({ url: 'mtgo/2', player: 'Bob', main: AGGRO }));
    // Paper list with its own (different) site name, same deck as Alice's.
    s.saveDeck(deck({ url: 'top8/1', site: 'mtgtop8', player: 'Carol', eventName: 'RCQ', archetypeRaw: 'UB Control', main: CONTROL.slice(0, 11) }));
    // Unrelated paper list keeps its name.
    s.saveDeck(deck({ url: 'top8/2', site: 'mtgtop8', player: 'Dan', archetypeRaw: 'Mono-Red Aggro', main: [['Mountain', 20], ['Shock', 4], ['Monastery Swiftspear', 4]] }));
    s.saveGoldfishLabels([
      label({ url: 'gf/1', player: 'alice', archetypeRaw: 'Dimir Control' }),
      label({ url: 'gf/2', player: 'Bob', archetypeRaw: 'WG', eventDate: '2026-12-05' }), // colors only: ignored
    ]);
    const r = s.applyGoldfishLabels('standard', '2026-11-05');
    expect(r).toEqual({ direct: 1, similar: 1 });
    expect(nameOf(s, 'mtgo/1')).toEqual({ n: 'Dimir Control', src: 'goldfish' });
    expect(nameOf(s, 'top8/1')).toEqual({ n: 'Dimir Control', src: 'similar' });
    expect(nameOf(s, 'mtgo/2')).toEqual({ n: null, src: null });
    expect(nameOf(s, 'top8/2')).toEqual({ n: 'Mono-Red Aggro', src: null });
  });

  it('keeps Goldfish spelling over a generated display name, and through a snapshot', () => {
    const s = store();
    // An earlier site name created "Azorius Momo" from key "WU momo"; Goldfish spells it differently.
    s.saveDeck(deck({ url: 'top8/1', site: 'mtgtop8', archetypeRaw: 'UW Momo', player: 'x', main: CONTROL }));
    s.saveDeck(deck({ url: 'mtgo/1', player: 'Eve', main: CONTROL }));
    s.saveGoldfishLabels([label({ url: 'gf/1', player: 'Eve', archetypeRaw: 'Azorius Momo Tempo' })]);
    s.applyGoldfishLabels('standard', '2026-11-05');
    expect(nameOf(s, 'mtgo/1').n).toBe('Azorius Momo Tempo');

    const other = store();
    importSnapshot(other, buildSnapshot(s, { now: Date.parse('2026-12-05T12:00:00Z') }).snapshot);
    expect(nameOf(other, 'mtgo/1').n).toBe('Azorius Momo Tempo');
  });

  it('sync lists labels and applies them', async () => {
    const s = store();
    s.saveDeck(deck({ url: 'mtgo/1', player: 'Alice', main: CONTROL }));
    const labels: LabelSource = {
      site: 'mtggoldfish',
      listRecent: async (format: ArchiveFormat) =>
        format === 'standard' ? { refs: [label({ url: 'gf/1', player: 'Alice', archetypeRaw: 'Dimir Control' })], complete: true } : { refs: [], complete: true },
    };
    const r = await syncArchive(s, [], { formats: ['standard'], now: Date.parse('2026-12-05T12:00:00Z'), labels });
    expect(r.errors).toEqual([]);
    expect(nameOf(s, 'mtgo/1').n).toBe('Dimir Control');
    expect(s.coverage('mtggoldfish', 'standard')).not.toBeNull();
  });
});
