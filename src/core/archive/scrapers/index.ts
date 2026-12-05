import type { Fetcher, Scraper, Site } from '../types';
import { MtgDecksScraper } from './mtgdecks';
import { MtgGoldfishScraper } from './mtggoldfish';
import { MtgoScraper } from './mtgo';
import { MtgTop8Scraper } from './mtgtop8';

export { MtgDecksScraper } from './mtgdecks';
export { MtgGoldfishScraper } from './mtggoldfish';
export { MtgoScraper } from './mtgo';
export { MtgTop8Scraper } from './mtgtop8';

export const SITES: readonly Site[] = ['mtgo', 'mtggoldfish', 'mtgtop8', 'mtgdecks'];

/**
 * Sources a sync uses unless told otherwise.
 * - mtgo: official MTGO results, the primary source.
 * - mtgtop8: adds paper events.
 * Off: MTGGoldfish (deck pages are Cloudflare-challenged, downloads robots-disallowed) and mtgdecks
 * (on 2026-12-05 most of its deck pages held lists from other events and formats: 27/30 sampled
 * Standard lists contained non-Standard cards).
 */
export const DEFAULT_SITES: readonly Site[] = ['mtgo', 'mtgtop8'];

export function createScraper(site: Site, fetcher: Fetcher): Scraper {
  switch (site) {
    case 'mtgo':
      return new MtgoScraper(fetcher);
    case 'mtggoldfish':
      return new MtgGoldfishScraper(fetcher);
    case 'mtgtop8':
      return new MtgTop8Scraper(fetcher);
    case 'mtgdecks':
      return new MtgDecksScraper(fetcher);
  }
}

export function createScrapers(fetcher: Fetcher, sites: readonly Site[] = DEFAULT_SITES): Scraper[] {
  return sites.map((s) => createScraper(s, fetcher));
}
