/**
 * Official Magic Online results (mtgo.com/decklists), the source MTGGoldfish, MTGTop8 and mtgdecks
 * republish.
 *
 * Listing: `/decklists` for the current month and `/decklists/YYYY/MM` for earlier ones (the current
 * month's archive page is an empty shell until the month is over); each event is a link
 * `/decklist/<format>-<event>-YYYY-MM-DD<id>` with a `<time datetime>`.
 * Event pages embed everything as JSON in `window.MTGO.decklists.data = {...};`: every decklist with
 * exact card names, plus standings / top-8 ranks (challenges) or wins-losses (leagues, all 5-0).
 * One request per event gets all of its lists, so `listRecent` keeps the parsed decks and
 * `fetchDeck` usually needs no request at all.
 *
 * MTGO publishes no archetype names; `archetypeRaw` is null and lists are named afterwards by
 * similarity to named lists (see ArchiveStore.labelUnnamed).
 *
 * Some events are listed before their lists are published; their link redirects to the index, which
 * has no decklist data. Those are skipped (a later sync picks them up while they are within the
 * re-listed days).
 *
 * As of 2026-12-05 the site has no robots.txt (everything allowed) and no bot challenge.
 */
import * as cheerio from 'cheerio';
import type { ArchiveFormat, DeckCard, DeckRef, Fetcher, Listing, RawDeck, Scraper } from '../types';
import { addCard, cleanName, cleanText } from './common';

export const BASE = 'https://www.mtgo.com';

const FORMAT_PREFIX: Record<ArchiveFormat, string> = { standard: 'standard-', pioneer: 'pioneer-' };

export interface MtgoEventLink {
  url: string;
  /** Slug without the date/id suffix, e.g. "pioneer-challenge-32". */
  kind: string;
  date: string | null;
}

export function monthIndexUrl(year: number, month: number): string {
  return `${BASE}/decklists/${year}/${String(month).padStart(2, '0')}`;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** "YYYY-MM" of an index page, from its title ("November 2026 Decklists | ..."); null if not an index. */
export function indexMonth(html: string): string | null {
  const m = /<title>\s*([A-Za-z]+)\s+(\d{4})\s+Decklists/i.exec(html);
  const mon = m ? MONTHS.indexOf(m[1]!.toLowerCase()) : -1;
  return m && mon >= 0 ? `${m[2]}-${String(mon + 1).padStart(2, '0')}` : null;
}

/** "YYYY-MM" for each URL of monthIndexUrls. */
export function monthsBack(since: string, now: Date): string[] {
  const out: string[] = [];
  let y = now.getUTCFullYear();
  let m = now.getUTCMonth() + 1;
  const [sy, sm] = since.split('-').map(Number) as [number, number];
  while (y > sy || (y === sy && m >= sm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    if (--m === 0) {
      m = 12;
      y--;
    }
  }
  return out;
}

/**
 * Index URLs from the month of `now` back through the month of `since`, newest first: `/decklists`
 * for the current month, `/decklists/YYYY/MM` for earlier ones.
 */
export function monthIndexUrls(since: string, now: Date): string[] {
  return monthsBack(since, now).map((ym, i) => (i === 0 ? `${BASE}/decklists` : monthIndexUrl(Number(ym.slice(0, 4)), Number(ym.slice(5)))));
}

/** Splits "pioneer-challenge-32-2026-12-0312860516" into kind, date and id. */
export function parseSlug(slug: string): { kind: string; date: string; id: string } | null {
  const m = /^(.*)-(\d{4}-\d{2}-\d{2})(\d+)$/.exec(slug);
  return m ? { kind: m[1]!, date: m[2]!, id: m[3]! } : null;
}

/** Parses a month index page into event links. */
export function parseIndex(html: string, baseUrl = BASE): MtgoEventLink[] {
  const $ = cheerio.load(html);
  const out: MtgoEventLink[] = [];
  const seen = new Set<string>();
  $('a[href*="/decklist/"]').each((_, a) => {
    const href = $(a).attr('href')!;
    const url = new URL(href, baseUrl).toString().replace(/[?#].*$/, '');
    if (seen.has(url)) return;
    seen.add(url);
    const slug = url.split('/decklist/')[1] ?? '';
    const parsed = parseSlug(slug);
    const time = $(a).find('time').attr('datetime') ?? $(a).closest('li').find('time').attr('datetime');
    out.push({ url, kind: parsed?.kind ?? slug, date: parsed?.date ?? (time ? time.slice(0, 10) : null) });
  });
  return out;
}

interface MtgoCardRow {
  qty: string | number;
  sideboard?: string | boolean;
  card_attributes?: { card_name?: string };
}

interface MtgoDecklist {
  loginid: string | number;
  player: string;
  decktournamentid?: string;
  wins?: { wins: string; losses: string };
  main_deck: MtgoCardRow[];
  sideboard_deck: MtgoCardRow[];
}

interface MtgoEventData {
  description?: string;
  name?: string;
  starttime?: string;
  publish_date?: string;
  site_name?: string;
  decklists?: MtgoDecklist[];
  final_rank?: { loginid: string | number; rank: string | number }[];
  standings?: { loginid: string | number; rank: string | number }[];
}

const DATA_MARKER = 'window.MTGO.decklists.data';

/** False for pages without lists (e.g. an event whose lists aren't published, redirected to the index). */
export function hasEventData(html: string): boolean {
  return html.includes(DATA_MARKER);
}

/** Extracts the JSON object assigned to `window.MTGO.decklists.data`. */
export function extractEventData(html: string): MtgoEventData {
  const at = html.indexOf(DATA_MARKER);
  if (at < 0) throw new Error('MTGO event page has no decklist data (page layout changed?)');
  const start = html.indexOf('{', at);
  // Walk to the matching brace (strings may contain braces).
  let depth = 0;
  let inStr = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (ch === '\\') i++;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return JSON.parse(html.slice(start, i + 1)) as MtgoEventData;
  }
  throw new Error('MTGO event data is truncated');
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;

/** Challenge placing: "1st", "2nd", "Top 4", "Top 8" for the playoffs, else the Swiss rank ("9th"). */
export function finishFromRank(finalRank: number | null, swissRank: number | null): string | null {
  if (finalRank !== null) {
    if (finalRank <= 2) return ordinal(finalRank);
    if (finalRank <= 4) return 'Top 4';
    if (finalRank <= 8) return 'Top 8';
    return ordinal(finalRank);
  }
  return swissRank !== null ? ordinal(swissRank) : null;
}

function cards(rows: MtgoCardRow[]): DeckCard[] {
  const out: DeckCard[] = [];
  for (const r of rows) {
    const name = cleanName(r.card_attributes?.card_name ?? '');
    const qty = Number(r.qty);
    if (name && qty > 0) addCard(out, name, qty); // the same card can appear in several rows
  }
  return out;
}

/** All decks of one event page. `eventUrl` is the page URL; each deck gets `<eventUrl>#<deck id>`. */
export function parseEvent(html: string, eventUrl: string, format: ArchiveFormat): RawDeck[] {
  const d = extractEventData(html);
  const slug = parseSlug(d.site_name ?? eventUrl.split('/decklist/')[1] ?? '');
  const date = slug?.date ?? d.publish_date ?? d.starttime?.slice(0, 10) ?? null;
  const name = cleanText(d.description ?? d.name) ?? null;
  const eventName = name && slug && !name.includes(slug.id) && !/league/i.test(name) ? `${name} #${slug.id}` : name;
  const rankOf = (xs: MtgoEventData['final_rank']) => new Map((xs ?? []).map((x) => [String(x.loginid), Number(x.rank)]));
  const finals = rankOf(d.final_rank);
  const swiss = rankOf(d.standings);
  return (d.decklists ?? []).map((l, i) => {
    const id = String(l.loginid);
    const finish = l.wins
      ? `${l.wins.wins}-${l.wins.losses}`
      : finishFromRank(finals.get(id) ?? null, swiss.get(id) ?? null);
    // Rows carry their own `sideboard` flag; trust it over which array they came in.
    const rows = [...(l.main_deck ?? []), ...(l.sideboard_deck ?? []).map((r) => ({ ...r, sideboard: r.sideboard ?? 'true' }))];
    const isSide = (r: MtgoCardRow) => String(r.sideboard) === 'true';
    return {
      site: 'mtgo' as const,
      url: `${eventUrl}#${l.decktournamentid ?? `${id}-${i}`}`,
      format,
      archetypeRaw: null,
      eventName,
      eventDate: date,
      finish,
      player: cleanText(l.player),
      main: cards(rows.filter((r) => !isSide(r))),
      side: cards(rows.filter(isSide)),
    };
  });
}

export class MtgoScraper implements Scraper {
  readonly site = 'mtgo' as const;
  /** Decks parsed while listing, by deck URL, so fetchDeck needs no request. */
  private readonly decks = new Map<string, RawDeck>();

  constructor(
    private readonly fetcher: Fetcher,
    private readonly opts: { now?: () => Date; tries?: number } = {},
  ) {}

  /**
   * Fetches `url` until `ok(body)` holds, up to `tries` times. On 2026-12-05 mtgo.com sometimes
   * answered an index or event URL with a different page (another month's index, or the current
   * index instead of an event); a later request for the same URL was fine.
   */
  private async getChecked(url: string, ok: (body: string) => boolean, tries = this.opts.tries ?? 3): Promise<string | null> {
    for (let i = 0; i < tries; i++) {
      const body = await this.fetcher.get(url);
      if (ok(body)) return body;
    }
    return null;
  }

  async listRecent(format: ArchiveFormat, since: string): Promise<Listing> {
    const now = this.opts.now?.() ?? new Date();
    const events: MtgoEventLink[] = [];
    const seen = new Set<string>();
    const warnings: string[] = [];
    let complete = true;
    const urls = monthIndexUrls(since, now);
    const months = monthsBack(since, now);
    for (const [i, url] of urls.entries()) {
      const month = months[i]!;
      const html = await this.getChecked(url, (b) => indexMonth(b) === month);
      if (html === null) {
        // Without this month's index the range has a hole; report it and don't mark it covered.
        complete = false;
        warnings.push(`index for ${month} (${url}) kept returning another page`);
        continue;
      }
      for (const ev of parseIndex(html)) {
        if (seen.has(ev.url) || !ev.kind.startsWith(FORMAT_PREFIX[format])) continue;
        if (ev.date && ev.date < since) continue;
        seen.add(ev.url);
        events.push(ev);
      }
    }
    events.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
    const refs: DeckRef[] = [];
    for (const ev of events) {
      const html = await this.getChecked(ev.url, hasEventData);
      if (html === null) {
        warnings.push(`no lists for ${ev.url} (not published yet?)`);
        continue;
      }
      for (const deck of parseEvent(html, ev.url, format)) {
        this.decks.set(deck.url, deck);
        const { main: _m, side: _s, ...ref } = deck;
        refs.push(ref);
      }
    }
    return { refs, complete, warnings };
  }

  async fetchDeck(ref: DeckRef): Promise<RawDeck> {
    let deck = this.decks.get(ref.url);
    if (!deck) {
      const eventUrl = ref.url.replace(/#.*$/, '');
      const html = await this.getChecked(eventUrl, hasEventData);
      if (html) for (const d of parseEvent(html, eventUrl, ref.format)) this.decks.set(d.url, d);
      deck = this.decks.get(ref.url);
    }
    if (!deck?.main.length) throw new Error(`No decklist for ${ref.url}`);
    this.decks.delete(ref.url);
    return deck;
  }
}
