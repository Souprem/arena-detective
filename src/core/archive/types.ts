/** Shared types for the decklist archive (scraped MTGO / paper tournament lists). */

export type ArchiveFormat = 'standard' | 'pioneer';
export type Site = 'mtgo' | 'mtggoldfish' | 'mtgtop8' | 'mtgdecks';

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

/** Result of walking a site's listings back to a date. */
export interface Listing {
  /** Every deck ref from events on or after `since`, newest first, already-stored ones included. */
  refs: DeckRef[];
  /**
   * True when the walk reached `since` (or the end of the listings). False when it stopped early,
   * e.g. at a page cap, so the range was not fully covered.
   */
  complete: boolean;
  /**
   * Problems that didn't stop the listing but leave the range possibly short (e.g. an event whose
   * lists weren't published yet). The sync reports them and does not mark the range as covered.
   */
  warnings?: string[];
}

export interface Scraper {
  readonly site: Site;
  /**
   * Deck refs for `format` from events on or after `since` (ISO date), newest first.
   * Implementations page through listings until events are older than `since`. They do not stop at
   * already-stored decks: the sync decides what to fetch, and an earlier interrupted run may have
   * left gaps behind the newest events.
   */
  listRecent(format: ArchiveFormat, since: string): Promise<Listing>;
  fetchDeck(ref: DeckRef): Promise<RawDeck>;
}
