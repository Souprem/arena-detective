import type { Fetcher, Scraper, Site } from '../types';
import { MtgDecksScraper } from './mtgdecks';
import { MtgGoldfishScraper } from './mtggoldfish';
import { MtgTop8Scraper } from './mtgtop8';

export { MtgDecksScraper } from './mtgdecks';
export { MtgGoldfishScraper } from './mtggoldfish';
export { MtgTop8Scraper } from './mtgtop8';

export const SITES: readonly Site[] = ['mtggoldfish', 'mtgtop8', 'mtgdecks'];

export function createScraper(site: Site, fetcher: Fetcher): Scraper {
  switch (site) {
    case 'mtggoldfish':
      return new MtgGoldfishScraper(fetcher);
    case 'mtgtop8':
      return new MtgTop8Scraper(fetcher);
    case 'mtgdecks':
      return new MtgDecksScraper(fetcher);
  }
}

export function createScrapers(fetcher: Fetcher): Scraper[] {
  return SITES.map((s) => createScraper(s, fetcher));
}
