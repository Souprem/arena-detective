import { describe, expect, it } from 'vitest';
import { ArchiveStore } from '../src/core/archive/archiveStore';
import { illegalCards, legalityLookup, refreshLegality } from '../src/core/archive/legality';
import { tx } from '../src/core/db/db';
import { normalizeServerUrl, pullSnapshot } from '../src/core/archive/pull';
import { buildSnapshot, encodeSnapshot, type Manifest } from '../src/core/archive/snapshot';
import type { RawDeck } from '../src/core/archive/types';
import { openDb } from '../src/core/db/db';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const deck = (url: string, archetype: string | null, date: string, main: [string, number][], over: Partial<RawDeck> = {}): RawDeck => ({
  site: 'mtgtop8',
  url,
  format: 'pioneer',
  archetypeRaw: archetype,
  eventName: 'Challenge',
  eventDate: date,
  finish: '1',
  player: url,
  main: main.map(([name, qty]) => ({ name, qty })),
  side: [{ name: 'Duress', qty: 2 }],
  ...over,
});

function serverWith(store: ArchiveStore) {
  const { snapshot } = buildSnapshot(store, { now: NOW });
  const { gz, sha256, version } = encodeSnapshot(snapshot);
  const manifest: Manifest = {
    schema: 1, version, file: 'archive.json.gz', sha256, bytes: gz.length, builtAt: NOW, windowStart: snapshot.windowStart,
    lists: {}, excludedIllegal: {}, sources: [], warnings: [],
  };
  const calls: string[] = [];
  let body: Uint8Array<ArrayBuffer> = new Uint8Array(gz);
  const fetchImpl = (async (url: string | URL) => {
    calls.push(String(url));
    if (String(url).endsWith('/manifest.json')) return new Response(JSON.stringify(manifest));
    if (String(url).endsWith('/archive.json.gz')) return new Response(body);
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  return { manifest, calls, fetchImpl, corrupt: () => (body = new Uint8Array(gz).fill(0, 20, 40)) };
}

describe('snapshot round trip', () => {
  it('publishes recent lists and the app imports them, keeping its own aliases', async () => {
    const server = new ArchiveStore(openDb(':memory:'));
    server.saveDeck(deck('a', 'Izzet Phoenix', '2026-12-01', [['Arclight Phoenix', 4], ['Opt', 4]]));
    server.saveDeck(deck('b', null, '2026-12-02', [['Thoughtseize', 4]], { site: 'mtgo' }));
    server.saveDeck(deck('old', 'Rakdos Midrange', '2026-10-01', [['Thoughtseize', 4]]));
    const srv = serverWith(server);

    const app = new ArchiveStore(openDb(':memory:'));
    app.saveDeck(deck('stale', 'Mono-Red Aggro', '2026-12-01', [['Monastery Swiftspear', 4]]));
    app.addAlias('pioneer', 'Izzet Phoenix', 'Phoenix (mine)');

    const r1 = await pullSnapshot(app, 'archive.example.ts.net', null, { fetchImpl: srv.fetchImpl });
    expect(r1).toMatchObject({ status: 'updated', imported: 2 });
    expect(srv.calls).toEqual(['https://archive.example.ts.net/manifest.json', 'https://archive.example.ts.net/archive.json.gz']);
    const lists = app.candidates('pioneer', '2026-11-01');
    expect(lists.map((l) => [l.url, l.archetype, l.site]).sort()).toEqual([
      ['a', 'Phoenix (mine)', 'mtgtop8'], // the user's alias still applies
      ['b', 'Unknown', 'mtgo'],
    ]);
    expect(app.isKnown('stale')).toBe(false); // replaced wholesale
    expect(lists.find((l) => l.url === 'a')!.side.get('Duress')).toBe(2);

    // Same version: only the manifest is read.
    const r2 = await pullSnapshot(app, 'https://archive.example.ts.net/', r1.manifest.version, { fetchImpl: srv.fetchImpl });
    expect(r2.status).toBe('unchanged');
    expect(srv.calls).toHaveLength(3);
  });

  it('rejects a snapshot whose checksum does not match, leaving the archive untouched', async () => {
    const server = new ArchiveStore(openDb(':memory:'));
    server.saveDeck(deck('a', 'Izzet Phoenix', '2026-12-01', [['Arclight Phoenix', 4]]));
    const srv = serverWith(server);
    srv.corrupt();
    const app = new ArchiveStore(openDb(':memory:'));
    app.saveDeck(deck('keep', 'Mono-Red Aggro', '2026-12-01', [['Monastery Swiftspear', 4]]));
    await expect(pullSnapshot(app, 'http://h:8787', null, { fetchImpl: srv.fetchImpl })).rejects.toThrow(/checksum mismatch/);
    expect(app.isKnown('keep')).toBe(true);
  });

  it('gives the same version for the same content', () => {
    const s = new ArchiveStore(openDb(':memory:'));
    s.saveDeck(deck('a', 'Izzet Phoenix', '2026-12-01', [['Arclight Phoenix', 4]]));
    const v1 = encodeSnapshot(buildSnapshot(s, { now: NOW }).snapshot).version;
    const v2 = encodeSnapshot(buildSnapshot(s, { now: NOW }).snapshot).version;
    expect(v1).toBe(v2);
  });

  it('normalizes server addresses', () => {
    expect(normalizeServerUrl('box.tail1234.ts.net')).toBe('https://box.tail1234.ts.net/');
    expect(normalizeServerUrl(' http://100.64.0.5:8787 ')).toBe('http://100.64.0.5:8787/');
    expect(normalizeServerUrl('https://box.ts.net/archive/manifest.json')).toBe('https://box.ts.net/archive/');
    expect(() => normalizeServerUrl('')).toThrow();
  });
});

describe('card legality', () => {
  it('caches Scryfall lookups and drops lists with known-illegal cards only', async () => {
    const db = openDb(':memory:');
    const store = new ArchiveStore(db);
    store.saveDeck(deck('ok', 'Izzet Phoenix', '2026-12-01', [['Arclight Phoenix', 4], ['Brand New Card', 4]]));
    store.saveDeck(deck('bad', 'Izzet Phoenix', '2026-12-01', [['Murktide Regent', 4]]));
    const bodies: unknown[] = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const ids = (JSON.parse(String(init!.body)) as { identifiers: { name: string }[] }).identifiers.map((i) => i.name);
      bodies.push(ids);
      const legal: Record<string, string> = { 'Arclight Phoenix': 'legal', 'Murktide Regent': 'not_legal', Duress: 'legal' };
      return new Response(JSON.stringify({ data: ids.filter((n) => legal[n]).map((name) => ({ name, legalities: { pioneer: legal[name], standard: 'not_legal' } })) }));
    }) as typeof fetch;
    const names = ['Arclight Phoenix', 'Brand New Card', 'Murktide Regent', 'Duress'];
    expect(await refreshLegality(db, names, { fetchImpl, sleep: async () => {}, now: () => NOW })).toBe(4);
    expect(await refreshLegality(db, names, { fetchImpl, sleep: async () => {}, now: () => NOW + 1000 })).toBe(0); // cached
    expect(bodies).toHaveLength(1);
    const lookup = legalityLookup(db, 'pioneer');
    expect(illegalCards(['Arclight Phoenix', 'Brand New Card', 'Murktide Regent'], lookup)).toEqual(['Murktide Regent']);
    const { snapshot, excludedIllegal } = buildSnapshot(store, { now: NOW, legality: (f) => legalityLookup(db, f) });
    expect(snapshot.formats.pioneer!.map((l) => l.url)).toEqual(['ok']);
    expect(excludedIllegal.pioneer).toBe(1);
  });

  it('keeps lists with cards banned since, and the app leaves them out of playable lists', async () => {
    const db = openDb(':memory:');
    const store = new ArchiveStore(db);
    store.saveDeck(deck('preban', 'Izzet Phoenix', '2026-11-20', [['Arclight Phoenix', 4], ['Expressive Iteration', 4]]));
    store.saveDeck(deck('postban', 'Izzet Phoenix', '2026-12-01', [['Arclight Phoenix', 4]]));
    const set = db.prepare('INSERT INTO card_legality (name, standard, pioneer, fetched_at) VALUES (?, ?, ?, ?)');
    tx(db, () => {
      for (const [n, s] of [['Arclight Phoenix', 'legal'], ['Expressive Iteration', 'banned'], ['Duress', 'legal']] as const) set.run(n, 'not_legal', s, NOW);
    });
    const { snapshot, excludedIllegal } = buildSnapshot(store, { now: NOW, legality: (f) => legalityLookup(db, f) });
    expect(snapshot.formats.pioneer!.map((l) => l.url).sort()).toEqual(['postban', 'preban']);
    expect(excludedIllegal.pioneer).toBe(0);
    expect(snapshot.banned).toEqual({ pioneer: ['Expressive Iteration'] });

    const { gz, sha256, version } = encodeSnapshot(snapshot);
    const manifest = { schema: 1, version, file: 'archive.json.gz', sha256, bytes: gz.length, builtAt: NOW, windowStart: snapshot.windowStart, lists: {}, excludedIllegal: {}, sources: [], warnings: [] };
    const fetchImpl = (async (url: string | URL) =>
      String(url).endsWith('/manifest.json') ? new Response(JSON.stringify(manifest)) : new Response(new Uint8Array(gz))) as typeof fetch;
    const app = new ArchiveStore(openDb(':memory:'));
    await pullSnapshot(app, 'http://h:8787', null, { fetchImpl });
    expect(app.candidates('pioneer', '2026-11-01').map((l) => l.url).sort()).toEqual(['postban', 'preban']);
    expect(app.playable('pioneer', '2026-11-01').map((l) => l.url)).toEqual(['postban']);
  });
});
