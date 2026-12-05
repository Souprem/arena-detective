/**
 * MTGTop8 scraper.
 *
 * Listing: the deck search (`/search?format=<code>&date_start=DD/MM/YYYY&current_page=N`), 25 decks per
 * page, newest first, covering MTGO and paper events. Each row already carries archetype, player,
 * event, rank and date, so no per-event request is needed.
 * Decks: the MTGO export `/mtgo?d=<deckId>` ("N Name" lines, a "Sideboard" line, then the sideboard),
 * served as ISO-8859-1.
 *
 * robots.txt asks for `Crawl-delay: 5`, which the PoliteFetcher honours.
 */
import * as cheerio from 'cheerio';
import type { ArchiveFormat, DeckRef, Fetcher, RawDeck, Scraper } from '../types';
import { cleanText, dmyToIso, isoParts, parseDeckText } from './common';

export const BASE = 'https://www.mtgtop8.com';

export const FORMAT_CODE: Record<ArchiveFormat, string> = { standard: 'ST', pioneer: 'PI' };

export function mapFormat(nameOrCode: string | null | undefined): ArchiveFormat | null {
  const n = (nameOrCode ?? '').trim().toLowerCase();
  if (n === 'standard' || n === 'st') return 'standard';
  if (n === 'pioneer' || n === 'pi') return 'pioneer';
  return null;
}

export interface Top8SearchRow {
  url: string;
  deckId: string;
  eventId: string;
  format: ArchiveFormat | null;
  archetype: string | null;
  player: string | null;
  eventName: string | null;
  /** Rank as shown: "1", "2", "3-4", "5-8", ... */
  finish: string | null;
  date: string | null;
}

/** Parses one page of `/search` results. */
export function parseSearchResults(html: string, baseUrl = BASE): { rows: Top8SearchRow[]; hasNext: boolean; total: number | null } {
  const $ = cheerio.load(html);
  const rows: Top8SearchRow[] = [];
  $('tr.hover_tr').each((_, tr) => {
    const tds = $(tr).find('td');
    const deckLink = $(tr).find('a[href*="d="]').first();
    const href = deckLink.attr('href');
    if (!href || tds.length < 8) return;
    const u = new URL(href, baseUrl + '/');
    const deckId = u.searchParams.get('d');
    const eventId = u.searchParams.get('e');
    if (!deckId || !eventId) return;
    const f = u.searchParams.get('f');
    rows.push({
      url: `${BASE}/event?e=${eventId}&d=${deckId}&f=${f ?? ''}`,
      deckId,
      eventId,
      format: mapFormat(f) ?? mapFormat(tds.eq(3).text()),
      archetype: cleanText(deckLink.text()),
      player: cleanText(tds.eq(2).text()),
      eventName: cleanText(tds.eq(4).text()),
      finish: cleanText(tds.eq(6).text()),
      date: dmyToIso(tds.eq(7).text()),
    });
  });
  const hasNext = $('div')
    .filter((_, el) => $(el).text().trim() === 'Next')
    .toArray()
    .some((el) => /PageSubmit\(\d+\)/.test($(el).attr('onclick') ?? ''));
  const total = /(\d+)\s+decks matching/.exec($('.w_title').text())?.[1];
  return { rows, hasNext, total: total ? Number(total) : null };
}

/** MTGO `.txt` export. */
export const parseDeck = parseDeckText;

export function searchUrl(format: ArchiveFormat, since: string, page: number): string {
  const [y, m, d] = isoParts(since);
  return `${BASE}/search?format=${FORMAT_CODE[format]}&date_start=${d}/${m}/${y}&current_page=${page}`;
}

export function deckIdFromUrl(url: string): string {
  const id = new URL(url).searchParams.get('d');
  if (!id) throw new Error(`Not an MTGTop8 deck URL: ${url}`);
  return id;
}

export class MtgTop8Scraper implements Scraper {
  readonly site = 'mtgtop8' as const;

  constructor(
    private readonly fetcher: Fetcher,
    private readonly opts: { maxPages?: number } = {},
  ) {}

  async listRecent(format: ArchiveFormat, since: string, isKnown?: (url: string) => boolean): Promise<DeckRef[]> {
    const maxPages = this.opts.maxPages ?? 100;
    const refs: DeckRef[] = [];
    const seen = new Set<string>();
    for (let page = 1; page <= maxPages; page++) {
      const { rows, hasNext } = parseSearchResults(await this.fetcher.get(searchUrl(format, since, page)));
      const pageRefs: DeckRef[] = rows
        .filter((r) => (!r.date || r.date >= since) && (!r.format || r.format === format) && !seen.has(r.url))
        .map((r) => ({
          site: this.site,
          url: r.url,
          format,
          archetypeRaw: r.archetype,
          eventName: r.eventName,
          eventDate: r.date,
          finish: r.finish,
          player: r.player,
        }));
      if (isKnown && pageRefs.length && pageRefs.every((r) => isKnown(r.url))) break;
      for (const r of pageRefs) seen.add(r.url);
      refs.push(...pageRefs);
      const allOld = rows.length > 0 && rows.every((r) => r.date !== null && r.date < since);
      if (!hasNext || !rows.length || allOld) break;
    }
    return refs;
  }

  async fetchDeck(ref: DeckRef): Promise<RawDeck> {
    const text = await this.fetcher.get(`${BASE}/mtgo?d=${deckIdFromUrl(ref.url)}`);
    if (/^\s*</.test(text)) throw new Error(`Expected a plain-text decklist for ${ref.url}, got HTML`);
    return { ...ref, ...parseDeck(text) };
  }
}
