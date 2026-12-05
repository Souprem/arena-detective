/** Shared types for the decklist archive (scraped MTGO / paper tournament lists). */

export type ArchiveFormat = 'standard' | 'pioneer';
export type Site = 'mtggoldfish' | 'mtgtop8' | 'mtgdecks';

export interface DeckCard {
  /** Card name as printed on the site; normalized later (front face, no "A-"). */
  name: string;
  qty: number;
}

/** A pointer to a deck found on a listing page, before fetching the list itself. */
export interface DeckRef {
  site: Site;
  /** Canonical absolute URL of the deck page; unique key in the DB. */
  url: string;
  format: ArchiveFormat;
  archetypeRaw: string | null;
  eventName: string | null;
  /** ISO date (YYYY-MM-DD) of the event, if known. */
  eventDate: string | null;
  /** Placing as shown by the site, e.g. "1st", "Top 8", "5-0". */
  finish: string | null;
  player: string | null;
}

export interface RawDeck extends DeckRef {
  main: DeckCard[];
  side: DeckCard[];
}

/** Minimal HTTP abstraction so scrapers are testable against saved fixtures. */
export interface Fetcher {
  /** Returns the response body as text; throws on non-2xx. */
  get(url: string): Promise<string>;
}

export interface Scraper {
  readonly site: Site;
  /**
   * Deck refs for `format` from events on or after `since` (ISO date), newest first.
   * Implementations page through listings and stop once events are older than `since`
   * or once `isKnown(url)` returns true for an entire page (incremental sync).
   */
  listRecent(format: ArchiveFormat, since: string, isKnown?: (url: string) => boolean): Promise<DeckRef[]>;
  fetchDeck(ref: DeckRef): Promise<RawDeck>;
}
