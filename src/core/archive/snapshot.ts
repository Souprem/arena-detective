/**
 * Archive snapshots: the server scrapes and publishes `archive.json.gz` + `manifest.json`; the app
 * downloads the snapshot when the manifest's version changes and replaces its archive tables.
 *
 * Only scraped archive data travels this way (decklists and their archetype names). The app's own
 * tables (matches, decks, rank, settings, user archetype aliases) are never part of a snapshot.
 */
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { tx } from '../db/db';
import type { ArchiveStore } from './archiveStore';
import { illegalCards, type Legality } from './legality';
import { ARCHIVE_WINDOW_DAYS } from './sync';
import type { ArchiveFormat, Site } from './types';

export const SNAPSHOT_SCHEMA = 1;
export const SNAPSHOT_FILE = 'archive.json.gz';
export const MANIFEST_FILE = 'manifest.json';
/** The app warns when the newest snapshot is older than this. */
export const SNAPSHOT_STALE_MS = 2 * 86_400_000;

export interface SnapshotList {
  site: Site;
  url: string;
  /** Archetype name, or null when no name could be given. */
  archetype: string | null;
  eventName: string | null;
  eventDate: string | null;
  finish: string | null;
  player: string | null;
  main: Array<[string, number]>;
  side: Array<[string, number]>;
}

export interface Snapshot {
  schema: number;
  /** Oldest event date included (YYYY-MM-DD). */
  windowStart: string;
  formats: Partial<Record<ArchiveFormat, SnapshotList[]>>;
}

export interface SourceStatus {
  site: string;
  format: string;
  /** Lists from this source in the snapshot. */
  lists: number;
  lastRunAt: number | null;
  error: string | null;
}

export interface Manifest {
  schema: number;
  /** Changes whenever the snapshot's content changes. */
  version: string;
  file: string;
  sha256: string;
  bytes: number;
  /** Epoch ms. */
  builtAt: number;
  windowStart: string;
  lists: Partial<Record<ArchiveFormat, number>>;
  /** Lists dropped because they contained cards not legal in their format. */
  excludedIllegal: Partial<Record<ArchiveFormat, number>>;
  sources: SourceStatus[];
  warnings: string[];
}

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * Builds a snapshot of the last ARCHIVE_WINDOW_DAYS from the store (lists deduped across sites),
 * dropping lists with cards known to be illegal in their format when `legality` is given.
 */
export function buildSnapshot(
  store: ArchiveStore,
  opts: { now?: number; formats?: ArchiveFormat[]; legality?: (format: ArchiveFormat) => (name: string) => Legality | null } = {},
): { snapshot: Snapshot; excludedIllegal: Partial<Record<ArchiveFormat, number>> } {
  const now = opts.now ?? Date.now();
  const windowStart = isoDay(now - ARCHIVE_WINDOW_DAYS * 86_400_000);
  const formats = opts.formats ?? ['standard', 'pioneer'];
  const snapshot: Snapshot = { schema: SNAPSHOT_SCHEMA, windowStart, formats: {} };
  const excludedIllegal: Partial<Record<ArchiveFormat, number>> = {};
  for (const format of formats) {
    const lookup = opts.legality?.(format);
    let excluded = 0;
    const lists: SnapshotList[] = [];
    for (const l of store.candidates(format, windowStart)) {
      if (lookup && illegalCards([...l.main.keys(), ...l.side.keys()], lookup).length) {
        excluded++;
        continue;
      }
      const byName = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      lists.push({
        site: l.site as Site,
        url: l.url,
        archetype: l.archetype === 'Unknown' ? null : l.archetype,
        eventName: l.eventName,
        eventDate: l.eventDate,
        finish: l.finish,
        player: l.player ?? null,
        main: byName(l.main),
        side: byName(l.side),
      });
    }
    // Stable order so identical content gives identical bytes (and the same version).
    lists.sort((a, b) => (b.eventDate ?? '').localeCompare(a.eventDate ?? '') || a.url.localeCompare(b.url));
    snapshot.formats[format] = lists;
    excludedIllegal[format] = excluded;
  }
  return { snapshot, excludedIllegal };
}

/** Gzipped JSON plus its checksum. The version is derived from the content alone. */
export function encodeSnapshot(snapshot: Snapshot): { gz: Buffer; sha256: string; version: string } {
  const gz = gzipSync(Buffer.from(JSON.stringify(snapshot)), { level: 9 });
  const sha256 = createHash('sha256').update(gz).digest('hex');
  return { gz, sha256, version: sha256.slice(0, 16) };
}

/** Verifies the checksum and parses. Throws on a mismatch or an unknown schema. */
export function decodeSnapshot(gz: Uint8Array, expectedSha256: string): Snapshot {
  const sha = createHash('sha256').update(gz).digest('hex');
  if (sha !== expectedSha256) throw new Error(`snapshot checksum mismatch (expected ${expectedSha256.slice(0, 12)}…, got ${sha.slice(0, 12)}…)`);
  const s = JSON.parse(gunzipSync(gz).toString('utf8')) as Snapshot;
  if (s.schema !== SNAPSHOT_SCHEMA) throw new Error(`unsupported snapshot schema ${s.schema} (this app reads ${SNAPSHOT_SCHEMA})`);
  return s;
}

export function parseManifest(text: string): Manifest {
  const m = JSON.parse(text) as Manifest;
  if (m.schema !== SNAPSHOT_SCHEMA) throw new Error(`unsupported manifest schema ${m.schema} (this app reads ${SNAPSHOT_SCHEMA})`);
  if (!m.version || !m.sha256 || !m.file) throw new Error('manifest is missing version, sha256 or file');
  return m;
}

/**
 * Replaces every stored list with the snapshot's, in one transaction (all or nothing).
 * Archetype names go through the normal name resolution, so the user's own aliases still apply.
 * Coverage is cleared: if the app later scrapes on its own, it lists the full window again.
 */
export function importSnapshot(store: ArchiveStore, snapshot: Snapshot, fetchedAt = Date.now()): number {
  let n = 0;
  tx(store.db, () => {
    store.db.exec('DELETE FROM source_decks; DELETE FROM sync_coverage;');
    for (const [format, lists] of Object.entries(snapshot.formats) as [ArchiveFormat, SnapshotList[]][]) {
      for (const l of lists ?? []) {
        if (!l.main?.length) continue;
        store.saveDeck(
          {
            site: l.site,
            url: l.url,
            format,
            archetypeRaw: l.archetype,
            eventName: l.eventName,
            eventDate: l.eventDate,
            finish: l.finish,
            player: l.player,
            main: l.main.map(([name, qty]) => ({ name, qty })),
            side: l.side.map(([name, qty]) => ({ name, qty })),
          },
          fetchedAt,
        );
        n++;
      }
    }
  });
  return n;
}
