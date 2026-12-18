/**
 * Format legality per card, from Scryfall's collection endpoint, cached in `card_legality`.
 *
 * Used to drop lists that cannot be what they claim: on 2026-12-05 most mtgdecks "Standard" and
 * "Pioneer" pages held Modern/Legacy/old-Standard lists. A list is rejected only on positive
 * evidence (a card Scryfall says is not legal); cards Scryfall doesn't know (brand-new printings,
 * odd names) never reject a list.
 *
 * Scryfall asks for <= 10 requests/s, a User-Agent and an Accept header:
 * https://scryfall.com/docs/api
 */
import type { Db } from '../db/db';
import { tx } from '../db/db';
import type { ArchiveFormat } from './types';

export type Legality = 'legal' | 'not_legal' | 'banned' | 'restricted';

const COLLECTION_URL = 'https://api.scryfall.com/cards/collection';
const BATCH = 75; // Scryfall's maximum identifiers per request
/** Re-check cached legality this often (bans, rotation). */
export const LEGALITY_TTL_MS = 7 * 86_400_000;

export interface LegalityOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  userAgent?: string;
}

interface ScryCard {
  name: string;
  card_faces?: { name: string }[];
  legalities?: Partial<Record<ArchiveFormat, Legality>>;
}

/**
 * Makes sure every name in `names` has a fresh cache entry. Returns how many names were looked up.
 * Network failures throw; entries fetched before the failure are kept.
 */
export async function refreshLegality(db: Db, names: Iterable<string>, opts: LegalityOptions = {}): Promise<number> {
  const now = opts.now ?? Date.now;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const fresh = new Set(
    (db.prepare('SELECT name FROM card_legality WHERE fetched_at >= ?').all(now() - LEGALITY_TTL_MS) as { name: string }[]).map((r) => r.name),
  );
  const todo = [...new Set(names)].filter((n) => n && !fresh.has(n));
  const upsert = db.prepare(
    `INSERT INTO card_legality (name, standard, pioneer, fetched_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET standard = excluded.standard, pioneer = excluded.pioneer, fetched_at = excluded.fetched_at`,
  );
  for (let i = 0; i < todo.length; i += BATCH) {
    if (i) await sleep(150);
    const batch = todo.slice(i, i + BATCH);
    const res = await fetchImpl(COLLECTION_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': opts.userAgent ?? 'ArenaDetectiveArchive/0.1',
      },
      body: JSON.stringify({ identifiers: batch.map((name) => ({ name })) }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`Scryfall collection lookup failed: HTTP ${res.status}`);
    const body = (await res.json()) as { data?: ScryCard[] };
    // Match results back to our names: full name ("A // B") or any face name.
    const byName = new Map<string, ScryCard>();
    for (const c of body.data ?? []) {
      byName.set(c.name.toLowerCase(), c);
      for (const f of c.card_faces ?? []) byName.set(f.name.toLowerCase(), c);
      byName.set(c.name.split(' // ')[0]!.toLowerCase(), c);
    }
    tx(db, () => {
      for (const name of batch) {
        const c = byName.get(name.toLowerCase());
        upsert.run(name, c?.legalities?.standard ?? null, c?.legalities?.pioneer ?? null, now());
      }
    });
  }
  return todo.length;
}

/** Cached legality lookup: name -> status for `format` (null when unknown). */
export function legalityLookup(db: Db, format: ArchiveFormat): (name: string) => Legality | null {
  const rows = db.prepare(`SELECT name, ${format === 'standard' ? 'standard' : 'pioneer'} AS s FROM card_legality`).all() as {
    name: string;
    s: Legality | null;
  }[];
  const m = new Map(rows.map((r) => [r.name, r.s]));
  return (name) => m.get(name) ?? null;
}

/**
 * Cards in the list that were never legal in the format (the list can't be what it claims).
 * Banned cards don't count: they were legal until the ban, so a list from before it is genuine.
 */
export function illegalCards(cards: Iterable<string>, lookup: (name: string) => Legality | null): string[] {
  const out: string[] = [];
  for (const c of cards) if (lookup(c) === 'not_legal') out.push(c);
  return out;
}

/** Cards in the list that are banned in the format now. */
export function bannedCards(cards: Iterable<string>, lookup: (name: string) => Legality | null): string[] {
  const out: string[] = [];
  for (const c of cards) if (lookup(c) === 'banned') out.push(c);
  return out;
}

/**
 * Lists still playable today: none of their cards is banned in the format. Pre-ban lists stay in
 * the archive (tournament history) but shouldn't steer opponent guesses or metagame shares.
 */
export function playableLists<T extends { main: Map<string, number>; side: Map<string, number> }>(lists: T[], lookup: (name: string) => Legality | null): T[] {
  return lists.filter((l) => !bannedCards(l.main.keys(), lookup).length && !bannedCards(l.side.keys(), lookup).length);
}
