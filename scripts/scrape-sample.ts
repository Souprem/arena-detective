/**
 * Small live run of one decklist scraper, using the real PoliteFetcher (rate-limited, robots-aware).
 *
 *   npx tsx scripts/scrape-sample.ts <mtggoldfish|mtgtop8|mtgdecks> <standard|pioneer> [maxDecks=3]
 *
 * Lists deck refs since 30 days ago, fetches up to maxDecks of them and prints a summary.
 */
import { PoliteFetcher } from '../src/core/archive/http';
import { createScraper, SITES } from '../src/core/archive/scrapers';
import type { ArchiveFormat, DeckRef, Site } from '../src/core/archive/types';

const [site, format, maxArg] = process.argv.slice(2);
if (!site || !SITES.includes(site as Site) || (format !== 'standard' && format !== 'pioneer')) {
  console.error(`usage: npx tsx scripts/scrape-sample.ts <${SITES.join('|')}> <standard|pioneer> [maxDecks]`);
  process.exit(2);
}
const maxDecks = Number(maxArg ?? 3);

// Count requests (incl. robots.txt) so the summary shows how expensive a run is.
let requests = 0;
const fetcher = new PoliteFetcher({
  fetchImpl: (input, init) => {
    requests++;
    console.error(`  GET ${String(input)}`);
    return fetch(input, init);
  },
});
const scraper = createScraper(site as Site, fetcher);
const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);

// Keep the live run small: scrapers call isKnown() once per event / listing page (Array.every stops at
// the first false), so answering "known" from the third call on stops paging after ~2 events or pages,
// via the same mechanism incremental sync uses.
let isKnownCalls = 0;
const isKnown = () => ++isKnownCalls > 2;

const t0 = Date.now();
let refs: DeckRef[] = [];
try {
  refs = await scraper.listRecent(format as ArchiveFormat, since, isKnown);
} catch (err) {
  console.error(`listRecent failed: ${(err as Error).message}`);
  process.exit(1);
}
console.log(`\n${site} ${format}: ${refs.length} refs since ${since} (listing capped at ~2 events/pages; ${requests} requests so far)`);
const byArch = new Map<string, number>();
for (const r of refs) byArch.set(r.archetypeRaw ?? '?', (byArch.get(r.archetypeRaw ?? '?') ?? 0) + 1);
console.log('  top archetypes:', [...byArch].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([a, n]) => `${a} (${n})`).join(', '));
console.log('  first refs:');
for (const r of refs.slice(0, 5)) console.log(`   ${r.eventDate} | ${r.eventName} | ${r.finish} | ${r.archetypeRaw} | ${r.player} | ${r.url}`);

let failed = 0;
for (const ref of refs.slice(0, maxDecks)) {
  try {
    const d = await scraper.fetchDeck(ref);
    const n = (l: { qty: number }[]) => l.reduce((s, c) => s + c.qty, 0);
    console.log(`\n  ${d.archetypeRaw} by ${d.player} (${d.finish}, ${d.eventDate}): main ${n(d.main)} / side ${n(d.side)}`);
    console.log(`    main: ${d.main.map((c) => `${c.qty} ${c.name}`).join('; ')}`);
    console.log(`    side: ${d.side.map((c) => `${c.qty} ${c.name}`).join('; ')}`);
  } catch (err) {
    failed++;
    console.error(`  fetchDeck ${ref.url} failed: ${(err as Error).message}`);
  }
}
console.log(`\nDone in ${((Date.now() - t0) / 1000).toFixed(0)} s, ${requests} requests, ${failed} deck fetch failures.`);
process.exit(failed ? 1 : 0);
