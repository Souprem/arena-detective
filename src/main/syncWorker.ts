/**
 * Runs an archive sync in an Electron utility process so slow, rate-limited scraping never
 * blocks the main process. Protocol (parentPort):
 *   in:  { type: 'sync', dbPath, formats?, maxDecks? }
 *   out: { type: 'progress', progress } | { type: 'done', result } | { type: 'error', message }
 */
import { ArchiveStore } from '../core/archive/archiveStore';
import { PoliteFetcher } from '../core/archive/http';
import { createScraper } from '../core/archive/scrapers';
import { syncArchive } from '../core/archive/sync';
import type { ArchiveFormat, Site } from '../core/archive/types';
import { openDb } from '../core/db/db';

/** MTGGoldfish deck pages are robots-disallowed / Cloudflare-challenged, so it's off by default. */
export const DEFAULT_SITES: Site[] = ['mtgtop8', 'mtgdecks'];

const port = (process as unknown as { parentPort: Electron.ParentPort }).parentPort;

port.on('message', async (e) => {
  const msg = e.data as { type: 'sync'; dbPath: string; formats?: ArchiveFormat[]; maxDecks?: number; sites?: Site[] };
  if (msg.type !== 'sync') return;
  try {
    const db = openDb(msg.dbPath);
    const fetcher = new PoliteFetcher();
    const scrapers = (msg.sites ?? DEFAULT_SITES).map((s) => createScraper(s, fetcher));
    const result = await syncArchive(new ArchiveStore(db), scrapers, {
      formats: msg.formats,
      maxDecks: msg.maxDecks,
      onProgress: (progress) => port.postMessage({ type: 'progress', progress }),
    });
    db.close();
    port.postMessage({ type: 'done', result });
  } catch (err) {
    port.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
});
