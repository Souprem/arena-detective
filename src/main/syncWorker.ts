/**
 * Runs archive work in an Electron utility process so slow scraping or a big import never blocks
 * the main process. Protocol (parentPort):
 *   in:  { type: 'sync', dbPath, formats?, maxDecks?, sites? }      scrape the sites directly
 *        { type: 'pull', dbPath, serverUrl, knownVersion }          fetch the archive server's snapshot
 *   out: { type: 'progress', progress }
 *        { type: 'done', result }                                   (sync)
 *        { type: 'pulled', result }                                 (pull: PullResult)
 *        { type: 'error', message }
 */
import { ArchiveStore } from '../core/archive/archiveStore';
import { PoliteFetcher } from '../core/archive/http';
import { pullSnapshot } from '../core/archive/pull';
import { DEFAULT_SITES, MtgGoldfishScraper, createScraper } from '../core/archive/scrapers';
import { syncArchive } from '../core/archive/sync';
import type { ArchiveFormat, Site } from '../core/archive/types';
import { openDb } from '../core/db/db';

const port = (process as unknown as { parentPort: Electron.ParentPort }).parentPort;

type Msg =
  | { type: 'sync'; dbPath: string; formats?: ArchiveFormat[]; maxDecks?: number; sites?: Site[] }
  | { type: 'pull'; dbPath: string; serverUrl: string; knownVersion: string | null };

port.on('message', async (e) => {
  const msg = e.data as Msg;
  if (msg.type !== 'sync' && msg.type !== 'pull') return;
  try {
    const db = openDb(msg.dbPath);
    if (msg.type === 'pull') {
      const result = await pullSnapshot(new ArchiveStore(db), msg.serverUrl, msg.knownVersion);
      db.close();
      port.postMessage({ type: 'pulled', result });
      return;
    }
    const fetcher = new PoliteFetcher();
    const scrapers = (msg.sites ?? DEFAULT_SITES).map((s) => createScraper(s, fetcher));
    const result = await syncArchive(new ArchiveStore(db), scrapers, {
      formats: msg.formats,
      maxDecks: msg.maxDecks,
      labels: new MtgGoldfishScraper(fetcher),
      onProgress: (progress) => port.postMessage({ type: 'progress', progress }),
    });
    db.close();
    port.postMessage({ type: 'done', result });
  } catch (err) {
    port.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
});
