import type { ArchiveStore } from './archiveStore';
import type { ArchiveFormat, Listing, Scraper } from './types';

/** Lists archetype labels without fetching decks (MTGGoldfish's tournament pages). */
export interface LabelSource {
  readonly site: 'mtggoldfish';
  listRecent(format: ArchiveFormat, since: string): Promise<Listing>;
}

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
  /** Non-fatal problems (e.g. events whose lists weren't published yet). */
  warnings: Array<{ site: string; format: ArchiveFormat; warning: string }>;
}

const DAY_MS = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => isoDay(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS);

/**
 * Days re-listed behind the covered range on an incremental sync: sites post some events (paper
 * results, late MTGO dumps) a few days after they happened.
 */
export const RELIST_OVERLAP_DAYS = 7;

/**
 * Where a site/format's listing walk should stop. Lists the whole window unless an earlier complete
 * run already covers it, in which case only the recent days (plus overlap) are re-listed.
 */
export function listingStart(coverage: { since: string; until: string } | null, windowStart: string): { since: string; incremental: boolean } {
  if (!coverage || coverage.since > windowStart || coverage.until < windowStart) return { since: windowStart, incremental: false };
  const s = addDays(coverage.until, -RELIST_OVERLAP_DAYS);
  return { since: s > windowStart ? s : windowStart, incremental: true };
}

/**
 * Pulls the last ~30 days of lists from every scraper for every format.
 * Sites run concurrently (each Fetcher rate-limits per host); a failing site or deck never
 * aborts the others.
 *
 * Every run lists back to the window start unless `sync_coverage` shows an earlier run already
 * fetched that range, and fetches only decks not yet stored. Decks are saved as they arrive, so an
 * interrupted run resumes where it stopped; coverage advances only when a run lists and fetches its
 * whole range.
 */
export async function syncArchive(
  store: ArchiveStore,
  scrapers: Scraper[],
  opts: {
    formats?: ArchiveFormat[];
    now?: number;
    onProgress?: (p: SyncProgress) => void;
    signal?: AbortSignal;
    /** Cap per site/format, mainly for tests and sample runs. A capped run does not advance coverage. */
    maxDecks?: number;
    /** Where archetype names come from (MTGGoldfish). Labels already stored are applied either way. */
    labels?: LabelSource;
  } = {},
): Promise<SyncResult> {
  const now = opts.now ?? Date.now();
  const formats = opts.formats ?? ['standard', 'pioneer'];
  const windowStart = isoDay(now - ARCHIVE_WINDOW_DAYS * DAY_MS);
  const today = isoDay(now);
  const result: SyncResult = { added: 0, errors: [], warnings: [] };
  store.closeAbandonedRuns();
  store.relabelDecks();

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
          const coverage = store.coverage(scraper.site, format);
          const start = listingStart(coverage, windowStart);
          const listing = await scraper.listRecent(format, start.since);
          // MTGO alone posts several events a day, so a listing with nothing in it means the site
          // changed its layout or is serving us something else, not that there were no events.
          if (!listing.refs.length) throw new Error(`listing returned no decks since ${start.since} (page layout changed?)`);
          const todo = listing.refs.filter((r) => !store.isKnown(r.url));
          const refs = todo.slice(0, opts.maxDecks ?? Infinity);
          let aborted = false;
          for (const [i, ref] of refs.entries()) {
            if (opts.signal?.aborted) {
              aborted = true;
              break;
            }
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
          let error = failures >= 3 && !added ? `all ${failures} deck fetches failed` : null;
          // An incomplete listing the scraper explained (warnings) is reported as such, not as an error.
          if (!error && !listing.complete && !listing.warnings?.length) error = `listing stopped before ${start.since} (page limit reached)`;
          for (const w of listing.warnings ?? []) {
            console.warn(`[sync] ${scraper.site} ${format}: ${w}`);
            result.warnings.push({ site: scraper.site, format, warning: w });
          }
          if (!error && !aborted && refs.length === todo.length && !listing.warnings?.length) {
            store.setCoverage(scraper.site, format, start.incremental && coverage ? coverage.since : start.since, today);
          }
          store.finishRun(run, added, error ?? (aborted ? 'cancelled' : null), Date.now());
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
  if (opts.labels && !opts.signal?.aborted) await syncLabels(store, opts.labels, formats, windowStart, today, result, opts.onProgress);
  for (const format of formats) {
    store.applyGoldfishLabels(format, windowStart);
    store.labelUnnamed(format, windowStart);
  }
  store.prune(isoDay(now - RETAIN_DAYS * DAY_MS));
  return result;
}

/** Lists recent archetype labels (same coverage rules as deck listings) and stores them. */
async function syncLabels(
  store: ArchiveStore,
  source: LabelSource,
  formats: ArchiveFormat[],
  windowStart: string,
  today: string,
  result: SyncResult,
  onProgress?: (p: SyncProgress) => void,
): Promise<void> {
  for (const format of formats) {
    const run = store.startRun(source.site, format, Date.now());
    const report = (p: Omit<SyncProgress, 'site' | 'format'>) => onProgress?.({ site: source.site, format, ...p });
    try {
      report({ phase: 'listing', done: 0, total: 0 });
      const coverage = store.coverage(source.site, format);
      const start = listingStart(coverage, windowStart);
      const listing = await source.listRecent(format, start.since);
      if (!listing.refs.length) throw new Error(`no archetype labels listed since ${start.since} (page layout changed?)`);
      const n = store.saveGoldfishLabels(listing.refs);
      for (const w of listing.warnings ?? []) result.warnings.push({ site: source.site, format, warning: w });
      const error = listing.complete ? null : `listing stopped before ${start.since}`;
      if (!error && !listing.warnings?.length) store.setCoverage(source.site, format, start.incremental && coverage ? coverage.since : start.since, today);
      store.finishRun(run, n, error, Date.now());
      if (error) result.errors.push({ site: source.site, format, error });
      report({ phase: 'done', done: n, total: n });
    } catch (e) {
      store.finishRun(run, 0, errMsg(e), Date.now());
      result.errors.push({ site: source.site, format, error: errMsg(e) });
      report({ phase: 'error', done: 0, total: 0, error: errMsg(e) });
    }
  }
}

/** True when the daily background sync is due. */
export function syncDue(lastSuccess: number | null, now = Date.now()): boolean {
  return lastSuccess === null || now - lastSuccess >= SYNC_INTERVAL_MS;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
