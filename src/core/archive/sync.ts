import type { ArchiveStore } from './archiveStore';
import type { ArchiveFormat, Scraper } from './types';

export const ARCHIVE_WINDOW_DAYS = 30;
/** Decks are kept a little longer than the matching window, then pruned. */
const RETAIN_DAYS = 45;
export const SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface SyncProgress {
  site: string;
  format: ArchiveFormat;
  phase: 'listing' | 'fetching' | 'done' | 'error';
  done: number;
  total: number;
  error?: string;
}

export interface SyncResult {
  added: number;
  errors: Array<{ site: string; format: ArchiveFormat; error: string }>;
}

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * Pulls the last ~30 days of lists from every scraper for every format.
 * Sites run concurrently (each Fetcher rate-limits per host); a failing site or deck never
 * aborts the others. Incremental: already-stored URLs are skipped.
 */
export async function syncArchive(
  store: ArchiveStore,
  scrapers: Scraper[],
  opts: {
    formats?: ArchiveFormat[];
    now?: number;
    onProgress?: (p: SyncProgress) => void;
    signal?: AbortSignal;
    /** Cap per site/format, mainly for tests and sample runs. */
    maxDecks?: number;
  } = {},
): Promise<SyncResult> {
  const now = opts.now ?? Date.now();
  const formats = opts.formats ?? ['standard', 'pioneer'];
  const since = isoDay(now - ARCHIVE_WINDOW_DAYS * 86400_000);
  const result: SyncResult = { added: 0, errors: [] };

  await Promise.all(
    scrapers.map(async (scraper) => {
      for (const format of formats) {
        if (opts.signal?.aborted) return;
        const run = store.startRun(scraper.site, format, Date.now());
        let added = 0;
        let failures = 0;
        const report = (p: Omit<SyncProgress, 'site' | 'format'>) => opts.onProgress?.({ site: scraper.site, format, ...p });
        try {
          report({ phase: 'listing', done: 0, total: 0 });
          const refs = (await scraper.listRecent(format, since, (u) => store.isKnown(u)))
            .filter((r) => !store.isKnown(r.url))
            .slice(0, opts.maxDecks ?? Infinity);
          for (const [i, ref] of refs.entries()) {
            if (opts.signal?.aborted) break;
            report({ phase: 'fetching', done: i, total: refs.length });
            try {
              const deck = await scraper.fetchDeck(ref);
              if (deck.main.length) {
                store.saveDeck(deck);
                added++;
              }
            } catch (e) {
              failures++;
              console.warn(`[sync] ${scraper.site} ${ref.url}: ${errMsg(e)}`);
            }
          }
          // A single dead deck link shouldn't flag the whole site; repeated failures likely mean breakage.
          const error = failures >= 3 && !added ? `all ${failures} deck fetches failed` : null;
          store.finishRun(run, added, error, Date.now());
          if (error) result.errors.push({ site: scraper.site, format, error });
          report({ phase: 'done', done: refs.length, total: refs.length });
        } catch (e) {
          store.finishRun(run, added, errMsg(e), Date.now());
          result.errors.push({ site: scraper.site, format, error: errMsg(e) });
          report({ phase: 'error', done: 0, total: 0, error: errMsg(e) });
        }
        result.added += added;
      }
    }),
  );
  store.prune(isoDay(now - RETAIN_DAYS * 86400_000));
  return result;
}

/** True when the daily background sync is due. */
export function syncDue(lastSuccess: number | null, now = Date.now()): boolean {
  return lastSuccess === null || now - lastSuccess >= SYNC_INTERVAL_MS;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
