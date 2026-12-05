import { createHash } from 'node:crypto';
import { canonicalCardName } from '../cards/arenaCardDb';
import { tx, type Db } from '../db/db';
import { archetypeKey, displayName } from './archetypes';
import type { ArchiveFormat, DeckCard, RawDeck, Site } from './types';

/** A scraped list ready for matching. */
export interface CandidateList {
  id: number;
  site: string;
  url: string;
  archetype: string;
  eventName: string | null;
  eventDate: string | null;
  finish: string | null;
  main: Map<string, number>;
  side: Map<string, number>;
}

export interface ArchiveDeck {
  id: number;
  site: string;
  url: string;
  format: string;
  archetype: string;
  eventName: string | null;
  eventDate: string | null;
  finish: string | null;
  player: string | null;
  main: Array<{ name: string; qty: number }>;
  side: Array<{ name: string; qty: number }>;
}

export class ArchiveStore {
  constructor(readonly db: Db) {}

  isKnown(url: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM source_decks WHERE url = ?').get(url);
  }

  /** Resolves (creating if needed) the archetype id for a raw site name. */
  archetypeId(format: ArchiveFormat, raw: string | null): number | null {
    if (!raw?.trim()) return null;
    const key = archetypeKey(raw);
    if (!key) return null;
    const hit = this.db
      .prepare('SELECT archetype_id AS id FROM archetype_aliases WHERE alias = ? AND format = ?')
      .get(key, format) as { id: number } | undefined;
    if (hit) return hit.id;
    return tx(this.db, () => {
      const name = displayName(key);
      this.db.prepare('INSERT OR IGNORE INTO archetypes (format, canonical_name) VALUES (?, ?)').run(format, name);
      const { id } = this.db
        .prepare('SELECT id FROM archetypes WHERE format = ? AND canonical_name = ?')
        .get(format, name) as { id: number };
      this.db.prepare('INSERT OR IGNORE INTO archetype_aliases (alias, format, archetype_id) VALUES (?, ?, ?)').run(key, format, id);
      return id;
    });
  }

  /** User-defined merge: make `aliasRaw` resolve to the archetype named `targetName`. */
  addAlias(format: ArchiveFormat, aliasRaw: string, targetName: string): void {
    tx(this.db, () => {
      this.db.prepare('INSERT OR IGNORE INTO archetypes (format, canonical_name) VALUES (?, ?)').run(format, targetName);
      const { id } = this.db
        .prepare('SELECT id FROM archetypes WHERE format = ? AND canonical_name = ?')
        .get(format, targetName) as { id: number };
      const key = archetypeKey(aliasRaw);
      this.db
        .prepare(
          `INSERT INTO archetype_aliases (alias, format, archetype_id) VALUES (?, ?, ?)
           ON CONFLICT (alias, format) DO UPDATE SET archetype_id = excluded.archetype_id`,
        )
        .run(key, format, id);
      // Re-point existing decks whose raw name has this key.
      const rows = this.db.prepare('SELECT id, archetype_raw FROM source_decks WHERE format = ?').all(format) as {
        id: number;
        archetype_raw: string | null;
      }[];
      const upd = this.db.prepare('UPDATE source_decks SET archetype_id = ? WHERE id = ?');
      for (const r of rows) if (r.archetype_raw && archetypeKey(r.archetype_raw) === key) upd.run(id, r.id);
    });
  }

  /** Inserts a scraped deck (replacing any previous copy of the same URL). Returns its id. */
  saveDeck(d: RawDeck, fetchedAt = Date.now()): number {
    return tx(this.db, () => {
      this.db.prepare('DELETE FROM source_decks WHERE url = ?').run(d.url);
      const main = mergeCards(d.main);
      const side = mergeCards(d.side);
      const r = this.db
        .prepare(
          `INSERT INTO source_decks (site, url, format, archetype_raw, archetype_id, event_name, event_date, finish, player, fetched_at, content_hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          d.site, d.url, d.format, d.archetypeRaw, this.archetypeId(d.format, d.archetypeRaw), d.eventName, d.eventDate,
          d.finish, d.player, fetchedAt, dedupeKey(main, side, d.player),
        );
      const id = Number(r.lastInsertRowid);
      const ins = this.db.prepare(
        `INSERT INTO source_deck_cards (source_deck_id, card_name, qty, board) VALUES (?, ?, ?, ?)
         ON CONFLICT (source_deck_id, board, card_name) DO UPDATE SET qty = qty + excluded.qty`,
      );
      for (const [board, cards] of [['main', main], ['side', side]] as const) {
        for (const c of cards) ins.run(id, c.name, c.qty, board);
      }
      return id;
    });
  }

  /**
   * Lists for `format` with event_date >= since (YYYY-MM-DD), newest first. The same MTGO list
   * is mirrored by several sites; copies (same 75, same player, same day) are returned once.
   */
  candidates(format: ArchiveFormat, since: string): CandidateList[] {
    const decks = this.db
      .prepare(
        `SELECT s.id, s.site, s.url, s.event_name, s.event_date, s.finish, s.archetype_raw,
                a.canonical_name AS archetype
         FROM source_decks s LEFT JOIN archetypes a ON a.id = s.archetype_id
         WHERE s.id IN (SELECT MIN(id) FROM source_decks WHERE format = ? AND event_date >= ?
                        GROUP BY COALESCE(content_hash, url), event_date)
         ORDER BY s.event_date DESC, s.id`,
      )
      .all(format, since) as any[];
    const byId = new Map<number, CandidateList>();
    for (const d of decks) {
      byId.set(d.id, {
        id: d.id,
        site: d.site,
        url: d.url,
        archetype: d.archetype ?? d.archetype_raw ?? 'Unknown',
        eventName: d.event_name,
        eventDate: d.event_date,
        finish: d.finish,
        main: new Map(),
        side: new Map(),
      });
    }
    const cards = this.db
      .prepare(
        `SELECT c.source_deck_id AS id, c.card_name AS name, c.qty, c.board FROM source_deck_cards c
         JOIN source_decks s ON s.id = c.source_deck_id WHERE s.format = ? AND s.event_date >= ?`,
      )
      .all(format, since) as { id: number; name: string; qty: number; board: 'main' | 'side' }[];
    for (const c of cards) byId.get(c.id)?.[c.board].set(c.name, c.qty);
    return [...byId.values()];
  }

  /** One stored list with its cards (main and sideboard), for display. */
  deck(id: number): ArchiveDeck | null {
    const d = this.db
      .prepare(
        `SELECT s.id, s.site, s.url, s.format, s.event_name, s.event_date, s.finish, s.player, s.archetype_raw,
                a.canonical_name AS archetype
         FROM source_decks s LEFT JOIN archetypes a ON a.id = s.archetype_id WHERE s.id = ?`,
      )
      .get(id) as any;
    if (!d) return null;
    const cards = this.db
      .prepare('SELECT card_name AS name, qty, board FROM source_deck_cards WHERE source_deck_id = ? ORDER BY qty DESC, card_name')
      .all(id) as { name: string; qty: number; board: 'main' | 'side' }[];
    return {
      id: d.id,
      site: d.site,
      url: d.url,
      format: d.format,
      archetype: d.archetype ?? d.archetype_raw ?? 'Unknown',
      eventName: d.event_name,
      eventDate: d.event_date,
      finish: d.finish,
      player: d.player ?? null,
      main: cards.filter((c) => c.board === 'main').map(({ name, qty }) => ({ name, qty })),
      side: cards.filter((c) => c.board === 'side').map(({ name, qty }) => ({ name, qty })),
    };
  }

  /** Deletes decks with events older than `before` (YYYY-MM-DD). Returns rows removed. */
  prune(before: string): number {
    return Number(this.db.prepare('DELETE FROM source_decks WHERE event_date < ?').run(before).changes);
  }

  startRun(site: Site, format: ArchiveFormat, at = Date.now()): number {
    return Number(this.db.prepare('INSERT INTO sync_runs (site, format, started_at) VALUES (?, ?, ?)').run(site, format, at).lastInsertRowid);
  }

  finishRun(id: number, decksAdded: number, error: string | null, at = Date.now()): void {
    this.db.prepare('UPDATE sync_runs SET finished_at = ?, decks_added = ?, error = ? WHERE id = ?').run(at, decksAdded, error, id);
  }

  lastSuccessfulSync(): number | null {
    const r = this.db.prepare('SELECT MAX(finished_at) AS t FROM sync_runs WHERE error IS NULL AND finished_at IS NOT NULL').get() as { t: number | null };
    return r.t;
  }

  /** Latest run per site/format, for a sync status view. */
  syncStatus(): Array<{ site: string; format: string; startedAt: number; finishedAt: number | null; decksAdded: number; error: string | null; total: number }> {
    return this.db
      .prepare(
        `SELECT r.site, r.format, r.started_at AS startedAt, r.finished_at AS finishedAt, r.decks_added AS decksAdded, r.error,
                (SELECT COUNT(*) FROM source_decks s WHERE s.site = r.site AND s.format = r.format) AS total
         FROM sync_runs r
         WHERE r.id = (SELECT MAX(id) FROM sync_runs r2 WHERE r2.site = r.site AND r2.format = r.format)
         ORDER BY r.site, r.format`,
      )
      .all() as any[];
  }
}

/** Same 75 + same player = the same list mirrored by another site. */
function dedupeKey(main: DeckCard[], side: DeckCard[], player: string | null): string {
  const sig = (cs: DeckCard[]) => cs.map((c) => `${c.qty} ${c.name.toLowerCase()}`).sort().join('|');
  return createHash('sha1').update(`${sig(main)}#${sig(side)}#${(player ?? '').trim().toLowerCase()}`).digest('hex');
}

/** Archetype share of the (deduped) archive for a format, for the Archive page. */
export function metaShare(lists: CandidateList[]): Array<{ archetype: string; decks: number; share: number }> {
  const n = new Map<string, number>();
  for (const l of lists) n.set(l.archetype, (n.get(l.archetype) ?? 0) + 1);
  return [...n]
    .map(([archetype, decks]) => ({ archetype, decks, share: decks / Math.max(1, lists.length) }))
    .sort((a, b) => b.decks - a.decks);
}

/** Canonicalizes names and merges duplicates (e.g. "A // B" and "A" listed separately). */
function mergeCards(cards: DeckCard[]): DeckCard[] {
  const m = new Map<string, number>();
  for (const c of cards) {
    const name = canonicalCardName(c.name);
    if (name && c.qty > 0) m.set(name, (m.get(name) ?? 0) + c.qty);
  }
  return [...m].map(([name, qty]) => ({ name, qty }));
}
