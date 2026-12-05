/**
 * MTGGoldfish scraper.
 *
 * Listing: the tournament search (`/tournament_searches/create?...format=<fmt>&date_range=...`), 20 events
 * per page with pagy "next" links, then each `/tournament/<id>` page for its deck table.
 * Decks: the deck page `/deck/<id>`, which embeds the list as plain text in a hidden
 * `deck_input[deck]` field (main, blank line, sideboard).
 *
 * As of 2026-12-04:
 * - the listing pages are served normally;
 * - the plain-text download `/deck/download/<id>` is disallowed by robots.txt (`Disallow: /deck/download*`),
 *   so it is not used;
 * - `/deck/<id>` (allowed) answers automated clients with a Cloudflare JS challenge, so `fetchDeck`
 *   currently fails with a `BlockedError`. `parseDeckPage` follows the site's historical markup and is
 *   UNVERIFIED against a live page.
 */
import * as cheerio from 'cheerio';
import type { ArchiveFormat, DeckRef, Fetcher, RawDeck, Scraper } from '../types';
import { cleanText, isoParts, parseDeckText, todayIso } from './common';

export const BASE = 'https://www.mtggoldfish.com';

const FORMAT_SLUG: Record<ArchiveFormat, string> = { standard: 'standard', pioneer: 'pioneer' };

export function mapFormat(name: string | null | undefined): ArchiveFormat | null {
  const n = (name ?? '').trim().toLowerCase();
  if (n === 'standard') return 'standard';
  if (n === 'pioneer') return 'pioneer';
  return null;
}

export interface GoldfishEventRow {
  url: string;
  name: string | null;
  date: string | null;
  format: ArchiveFormat | null;
  deckCount: number | null;
}

/** Parses one page of tournament search results. */
export function parseTournamentSearch(html: string, baseUrl = BASE): { events: GoldfishEventRow[]; nextUrl: string | null } {
  const $ = cheerio.load(html);
  const events: GoldfishEventRow[] = [];
  $('table tr').each((_, tr) => {
    const tds = $(tr).find('td');
    const link = $(tr).find('a[href*="/tournament/"]').first();
    if (tds.length < 4 || !link.length) return;
    const date = cleanText(tds.eq(0).text());
    const count = Number(cleanText(tds.eq(3).text()));
    events.push({
      url: new URL(link.attr('href')!, baseUrl).toString(),
      name: cleanText(link.text()),
      date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
      format: mapFormat(tds.eq(2).text()),
      deckCount: Number.isFinite(count) ? count : null,
    });
  });
  const next = $('.pagination a[aria-label="Next"], .pagination li.next a').first().attr('href');
  return { events, nextUrl: next ? new URL(next, baseUrl).toString() : null };
}

export interface GoldfishTournament {
  name: string | null;
  date: string | null;
  format: ArchiveFormat | null;
  decks: { url: string; archetype: string | null; player: string | null; finish: string | null }[];
}

/** Parses a `/tournament/<id>` page: header (name, format, date) and the deck table. */
export function parseTournament(html: string, baseUrl = BASE): GoldfishTournament {
  const $ = cheerio.load(html);
  const name = cleanText($('h2').first().text());
  // The info paragraph reads "Format: Pioneer <br> Date: 2026-12-04 <br> Source: ...".
  let format: ArchiveFormat | null = null;
  let date: string | null = null;
  $('p').each((_, p) => {
    const t = $(p).text();
    const f = /Format:\s*([A-Za-z ]+?)\s*(?:\n|Date:|$)/.exec(t);
    const d = /Date:\s*(\d{4}-\d{2}-\d{2})/.exec(t);
    if (f && !format) format = mapFormat(f[1]);
    if (d && !date) date = d[1]!;
  });
  const decks: GoldfishTournament['decks'] = [];
  $('table.table-tournament tr').each((_, tr) => {
    const link = $(tr).find('a[href^="/deck/"]').first();
    if (!link.length) return;
    const href = link.attr('href')!;
    const id = /\/deck\/(\d+)/.exec(href)?.[1];
    if (!id) return;
    const tds = $(tr).find('td');
    const finish = cleanText(tds.eq(0).text())?.replace(/\s*-\s*/g, '-') ?? null;
    decks.push({
      url: `${new URL(baseUrl).origin}/deck/${id}`,
      archetype: cleanText(link.text()),
      player: cleanText($(tr).find('a[href^="/player/"]').first().text()),
      finish,
    });
  });
  return { name, date, format, decks };
}

/** MTGGoldfish `.txt` deck format: "N Name" lines, blank line (or "Sideboard"), sideboard. */
export const parseDeck = parseDeckText;

/** Extracts the decklist from a `/deck/<id>` page (hidden `deck_input[deck]` input, else a textarea). */
export function parseDeckPage(html: string): ReturnType<typeof parseDeckText> {
  const $ = cheerio.load(html);
  const candidates = [
    $('input[name="deck_input[deck]"]').attr('value'),
    $('#deck_input_deck').attr('value'),
    ...$('textarea').toArray().map((t) => $(t).text()),
  ];
  for (const text of candidates) {
    if (!text) continue;
    const parsed = parseDeckText(text);
    if (parsed.main.length) return parsed;
  }
  return { main: [], side: [] };
}

export function deckIdFromUrl(url: string): string {
  const id = /\/deck\/(?:download\/)?(\d+)/.exec(url)?.[1];
  if (!id) throw new Error(`Not an MTGGoldfish deck URL: ${url}`);
  return id;
}

/** Search URL for `format` between two ISO dates (inclusive). The site expects MM/DD/YYYY. */
export function searchUrl(format: ArchiveFormat, since: string, until: string): string {
  const us = (iso: string) => {
    const [y, m, d] = isoParts(iso);
    return `${m}/${d}/${y}`;
  };
  const q = new URLSearchParams({
    'tournament_search[name]': '',
    'tournament_search[format]': FORMAT_SLUG[format],
    'tournament_search[date_range]': `${us(since)} - ${us(until)}`,
  });
  return `${BASE}/tournament_searches/create?${q.toString()}`;
}

export class MtgGoldfishScraper implements Scraper {
  readonly site = 'mtggoldfish' as const;

  constructor(
    private readonly fetcher: Fetcher,
    private readonly opts: { now?: () => Date } = {},
  ) {}

  async listRecent(format: ArchiveFormat, since: string, isKnown?: (url: string) => boolean): Promise<DeckRef[]> {
    const now = this.opts.now?.() ?? new Date();
    const until = todayIso(new Date(now.getTime() + 86_400_000)); // +1 day: site dates are US-local
    const refs: DeckRef[] = [];
    const seen = new Set<string>();
    let pageUrl: string | null = searchUrl(format, since, until);
    const visited = new Set<string>();
    while (pageUrl && !visited.has(pageUrl)) {
      visited.add(pageUrl);
      const page = parseTournamentSearch(await this.fetcher.get(pageUrl));
      for (const ev of page.events) {
        if (ev.date && ev.date < since) return refs;
        if (ev.format && ev.format !== format) continue;
        if (ev.deckCount === 0) continue;
        const t = parseTournament(await this.fetcher.get(ev.url));
        if (t.format && t.format !== format) continue;
        const eventRefs: DeckRef[] = t.decks
          .filter((d) => !seen.has(d.url))
          .map((d) => ({
            site: this.site,
            url: d.url,
            format,
            archetypeRaw: d.archetype,
            eventName: t.name ?? ev.name,
            eventDate: t.date ?? ev.date,
            finish: d.finish,
            player: d.player,
          }));
        if (isKnown && eventRefs.length && eventRefs.every((r) => isKnown(r.url))) return refs;
        for (const r of eventRefs) seen.add(r.url);
        refs.push(...eventRefs);
      }
      pageUrl = page.nextUrl;
    }
    return refs;
  }

  async fetchDeck(ref: DeckRef): Promise<RawDeck> {
    const deck = parseDeckPage(await this.fetcher.get(`${BASE}/deck/${deckIdFromUrl(ref.url)}`));
    if (!deck.main.length) throw new Error(`No decklist found on ${ref.url} (page layout changed?)`);
    return { ...ref, ...deck };
  }
}
