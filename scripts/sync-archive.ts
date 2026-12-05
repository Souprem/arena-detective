/**
 * Run an archive sync from the command line (same code the app's background sync uses).
 *
 *   npm run sync-archive -- <db path> [--max N] [--format standard|pioneer] [--site mtgtop8 ...]
 */
import { ArchiveStore } from '../src/core/archive/archiveStore';
import { PoliteFetcher } from '../src/core/archive/http';
import { DEFAULT_SITES, createScraper } from '../src/core/archive/scrapers';
import { syncArchive } from '../src/core/archive/sync';
import type { ArchiveFormat, Site } from '../src/core/archive/types';
import { openDb } from '../src/core/db/db';

const args = process.argv.slice(2);
const opt = (name: string) => args.flatMap((a, i) => (a === `--${name}` ? [args[i + 1]!] : []));
const dbPath = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
if (!dbPath) {
  console.error('usage: sync-archive <db path> [--max N] [--format f] [--site s]');
  process.exit(1);
}
const sites = (opt('site').length ? opt('site') : DEFAULT_SITES) as Site[];
const formats = (opt('format').length ? opt('format') : ['standard', 'pioneer']) as ArchiveFormat[];
const max = opt('max')[0] ? Number(opt('max')[0]) : undefined;

const fetcher = new PoliteFetcher();
const res = await syncArchive(new ArchiveStore(openDb(dbPath)), sites.map((s) => createScraper(s, fetcher)), {
  formats,
  maxDecks: max,
  onProgress: (p) => p.phase !== 'fetching' && console.log(`[${p.site} ${p.format}] ${p.phase}${p.error ? `: ${p.error}` : ''}`),
});
console.log(`added ${res.added}; errors: ${JSON.stringify(res.errors)}`);
