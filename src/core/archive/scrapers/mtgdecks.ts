/**
 * mtgdecks.net scraper.
 *
 * Listing: `/<Format>/tournaments` (20 events per page, newest first; next page via `<link rel="next">`,
 * e.g. `/<Format>/tournaments/page:2`) → tournament pages (`/<Format>/<slug>-tournament-<id>`)
 * → deck pages (`/<Format>/<slug>-decklist-by-<player>-<id>`).
 * Decks: parsed from the deck page's Arena export (`textarea#arena_deck`), falling back to the card
 * table rows (`tr.cardItem[data-required][data-card-id]`). The `/txt` export would be simpler, but
 * robots.txt disallows `* /txt`, so it is not used.
 *
 * Note: Cloudflare blocks some HTTP clients outright (curl got "Sorry, you have been blocked" on
 * 2026-12-04) while Node's fetch with the same User-Agent is served normally. If the block extends to
 * our client, the fetcher raises `BlockedError`.
 */
import * as cheerio from 'cheerio';
import type { ArchiveFormat, DeckCard, DeckRef, Fetcher, RawDeck, Scraper } from '../types';
import { addCard, cleanName, cleanText, decodeResidualEntities, parseDeckText } from './common';

export const BASE = 'https://mtgdecks.net';

const FORMAT_PATH: Record<ArchiveFormat, string> = { standard: 'Standard', pioneer: 'Pioneer' };

export function mapFormat(name: string | null | undefined): ArchiveFormat | null {
  const n = (name ?? '').trim().toLowerCase();
  if (n === 'standard') return 'standard';
  if (n === 'pioneer') return 'pioneer';
  return null;
}

const text = (s: string | null | undefined) => {
  const t = cleanText(s);
  return t ? decodeResidualEntities(t) : null;
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Listing dates are "03-Dec" with no year. Picks the most recent such date not after `ref` (+1 day of
 * slack for time zones), i.e. "28-Dec" seen on 2027-01-02 means 2026-12-28.
 */
export function inferDayMonth(s: string, ref: Date): string | null {
  const m = /(\d{1,2})-([A-Za-z]{3})/.exec(s);
  const mon = m ? MONTHS.indexOf(m[2]!.toLowerCase()) : -1;
  if (!m || mon < 0) return null;
  const day = Number(m[1]);
  const limit = ref.getTime() + 86_400_000;
  let year = ref.getUTCFullYear();
  if (Date.UTC(year, mon, day) > limit) year--;
  return `${year}-${String(mon + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export interface MtgDecksEventRow {
  url: string;
  name: string | null;
  date: string | null;
  format: ArchiveFormat | null;
}

/** Parses `/<Format>/tournaments`: one row per event with a "DD-Mon" date and the format label. */
export function parseEventList(html: string, ref: Date, baseUrl = BASE): { events: MtgDecksEventRow[]; nextUrl: string | null } {
  const $ = cheerio.load(html);
  const events: MtgDecksEventRow[] = [];
  const seen = new Set<string>();
  $('tr').each((_, tr) => {
    const a = $(tr).find('a[href*="-tournament-"]').first();
    if (!a.length) return;
    const url = new URL(a.attr('href')!, baseUrl).toString().replace(/[?#].*$/, '');
    if (seen.has(url)) return;
    seen.add(url);
    events.push({
      url,
      name: text(a.text()),
      date: inferDayMonth($(tr).find('td').first().find('strong').first().text() || $(tr).find('td').first().text(), ref),
      format: mapFormat($(tr).find('.letterize .hidden-xs').first().text()),
    });
  });
  const next = $('link[rel="next"]').attr('href') ?? $('.pagination a.next, .pagination li.next a').first().attr('href');
  return { events, nextUrl: next ? new URL(next, baseUrl).toString() : null };
}

export interface MtgDecksTournament {
  name: string | null;
  date: string | null;
  decks: { url: string; archetype: string | null; deckName: string | null; player: string | null; finish: string | null }[];
}

/** "1st (8 - 1) 88%" -> "1st (8-1)"; "5-0" stays; "Top8 (5 - 2) 71%" -> "Top8 (5-2)". */
export function normalizeFinish(raw: string | null): string | null {
  if (!raw) return null;
  const t = raw.replace(/\s*-\s*/g, '-').replace(/\d+%/g, '').replace(/\s+/g, ' ').trim();
  const m = /^(\S+?)\s*\(([\d-]+)\)/.exec(t);
  return m ? `${m[1]} (${m[2]})` : t || null;
}

/** Parses a tournament page: name, date and the standings table (rank, deck, player, archetype). */
export function parseTournament(html: string, baseUrl = BASE): MtgDecksTournament {
  const $ = cheerio.load(html);
  const name = text($('h1').first().text());
  const body = $('body').text();
  const date =
    /Tournament\s*\|\s*(\d{4}-\d{2}-\d{2})/.exec(body)?.[1] ??
    /\bon (\d{4}-\d{2}-\d{2})/.exec($('meta[name="description"]').attr('content') ?? '')?.[1] ??
    null;
  const decks: MtgDecksTournament['decks'] = [];
  const seen = new Set<string>();
  $('table tr').each((_, tr) => {
    const row = $(tr);
    const a = row.find('a[href*="-decklist-by-"]').first();
    if (!a.length) return;
    const url = new URL(a.attr('href')!, baseUrl).toString().replace(/[?#].*$/, '');
    if (seen.has(url)) return;
    seen.add(url);
    const tds = row.find('td');
    const deckName = text(a.text());
    const archetype = text(tds.eq(2).find('.small').first().text()) ?? deckName;
    const by = row.find('span.text-capitalize').filter((_, el) => /^\s*by\s/i.test($(el).text())).first().text();
    decks.push({
      url,
      archetype,
      deckName,
      player: text(by.replace(/^\s*by\s+/i, '')),
      finish: normalizeFinish(cleanText(tds.eq(0).text())),
    });
  });
  return { name, date, decks };
}

/** Parses a deck page: Arena export textarea first, then the card table. */
export function parseDeckPage(html: string): { main: DeckCard[]; side: DeckCard[] } {
  const $ = cheerio.load(html);
  const arena = $('textarea#arena_deck').text();
  if (arena) {
    const parsed = parseDeckText(arena);
    if (parsed.main.length) return parsed;
  }
  const main: DeckCard[] = [];
  const side: DeckCard[] = [];
  let inSide = false;
  $('tr').each((_, tr) => {
    const row = $(tr);
    const th = row.find('th.type');
    if (th.length) {
      inSide = th.hasClass('Sideboard') || /^\s*Sideboard\b/i.test(th.text());
      return;
    }
    if (!row.hasClass('cardItem')) return;
    const name = cleanName(row.attr('data-card-id') ?? row.find('a').first().text());
    const qty = Number(row.attr('data-required'));
    if (!name || !Number.isFinite(qty) || qty <= 0) return;
    addCard(inSide ? side : main, name, qty);
  });
  return { main, side };
}

export function eventListUrl(format: ArchiveFormat): string {
  return `${BASE}/${FORMAT_PATH[format]}/tournaments`;
}

export class MtgDecksScraper implements Scraper {
  readonly site = 'mtgdecks' as const;

  constructor(
    private readonly fetcher: Fetcher,
    private readonly opts: { maxPages?: number; now?: () => Date } = {},
  ) {}

  async listRecent(format: ArchiveFormat, since: string, isKnown?: (url: string) => boolean): Promise<DeckRef[]> {
    const maxPages = this.opts.maxPages ?? 20;
    const now = this.opts.now?.() ?? new Date();
    const refs: DeckRef[] = [];
    const seen = new Set<string>();
    let pageUrl: string | null = eventListUrl(format);
    for (let page = 0; pageUrl && page < maxPages; page++) {
      const { events, nextUrl } = parseEventList(await this.fetcher.get(pageUrl), now);
      if (!events.length) break;
      for (const ev of events) {
        if (ev.date && ev.date < since) return refs;
        if (ev.format && ev.format !== format) continue;
        const t = parseTournament(await this.fetcher.get(ev.url));
        const eventDate = t.date ?? ev.date;
        if (eventDate && eventDate < since) return refs;
        const eventRefs: DeckRef[] = t.decks
          .filter((d) => !seen.has(d.url))
          .map((d) => ({
            site: this.site,
            url: d.url,
            format,
            archetypeRaw: d.archetype,
            eventName: t.name ?? ev.name,
            eventDate,
            finish: d.finish,
            player: d.player,
          }));
        if (isKnown && eventRefs.length && eventRefs.every((r) => isKnown(r.url))) return refs;
        for (const r of eventRefs) seen.add(r.url);
        refs.push(...eventRefs);
      }
      pageUrl = nextUrl;
    }
    return refs;
  }

  async fetchDeck(ref: DeckRef): Promise<RawDeck> {
    const deck = parseDeckPage(await this.fetcher.get(ref.url));
    if (!deck.main.length) throw new Error(`No cards found on ${ref.url} (page layout changed?)`);
    return { ...ref, ...deck };
  }
}
