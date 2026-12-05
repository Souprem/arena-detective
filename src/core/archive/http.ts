/**
 * Polite HTTP fetcher for the decklist scrapers.
 *
 * - At most one request per `minIntervalMs` (+ random jitter) per host; requests to the same host are
 *   serialized. A robots.txt `Crawl-delay` longer than the interval is honoured.
 * - robots.txt is fetched once per host (through the same rate limiter) and disallowed paths are
 *   refused with a `RobotsDisallowedError`.
 * - 429 / 5xx responses are retried with exponential backoff (honouring `Retry-After`).
 * - Cloudflare challenge / block pages raise `BlockedError` and are never retried or worked around.
 * - Bodies are decoded using the charset from Content-Type (MTGTop8 serves ISO-8859-1).
 */
import { ALLOW_ALL, parseRobots, type RobotsPolicy } from './robots';
import type { Fetcher } from './types';

export const DEFAULT_USER_AGENT = 'ArenaDetective/0.1 (personal deck tracker)';

export class HttpError extends Error {
  constructor(
    message: string,
    readonly url: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/** The site answered with an anti-bot challenge or block page (e.g. Cloudflare). */
export class BlockedError extends HttpError {
  constructor(url: string, status: number, detail: string) {
    super(`Blocked by ${detail} (HTTP ${status}) fetching ${url}; not retrying or working around it`, url, status);
    this.name = 'BlockedError';
  }
}

export class RobotsDisallowedError extends Error {
  constructor(readonly url: string) {
    super(`robots.txt disallows fetching ${url}`);
    this.name = 'RobotsDisallowedError';
  }
}

export interface PoliteFetcherOptions {
  userAgent?: string;
  /** Minimum gap between requests to the same host. Default 3000 ms. */
  minIntervalMs?: number;
  /** Extra random delay added to each gap, in [0, jitterMs). Default 1000 ms. */
  jitterMs?: number;
  /** Retries after the first attempt for 429/5xx/network errors. Default 3. */
  maxRetries?: number;
  /** Base backoff for retries (doubles each attempt). Default 5000 ms. */
  backoffBaseMs?: number;
  /** Ignore robots.txt Crawl-delay values above this (seconds). Default 30. */
  maxCrawlDelaySec?: number;
  /** Abort a request (connect + body) after this long; it is then retried like a network error. Default 60 s. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

interface HostState {
  /** Tail of the serialized request chain for this host. */
  queue: Promise<unknown>;
  lastRequestAt: number | null;
  robots: Promise<RobotsPolicy> | null;
  crawlDelayMs: number;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Detects anti-bot interstitials so callers get a clear error instead of parsing garbage. */
export function detectBlock(status: number, headers: Headers, body: string): string | null {
  if (headers.get('cf-mitigated') === 'challenge') return 'Cloudflare challenge';
  if (status !== 403 && status !== 429 && status !== 503) return null;
  if (/<title>Just a moment\.\.\.<\/title>/i.test(body) || /challenges\.cloudflare\.com/.test(body)) {
    return 'Cloudflare challenge';
  }
  if (/Attention Required! \| Cloudflare/i.test(body) || /Sorry, you have been blocked/i.test(body)) {
    return 'Cloudflare block';
  }
  return null;
}

function decodeBody(buf: ArrayBuffer, contentType: string | null): string {
  const m = /charset=["']?([^;"'\s]+)/i.exec(contentType ?? '');
  const label = m?.[1]?.toLowerCase() ?? 'utf-8';
  try {
    return new TextDecoder(label).decode(buf);
  } catch {
    return new TextDecoder('utf-8').decode(buf);
  }
}

function parseRetryAfter(value: string | null, now: number): number | null {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

export class PoliteFetcher implements Fetcher {
  readonly userAgent: string;
  private readonly minIntervalMs: number;
  private readonly jitterMs: number;
  private readonly maxRetries: number;
  private readonly backoffBaseMs: number;
  private readonly maxCrawlDelaySec: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly hosts = new Map<string, HostState>();

  constructor(opts: PoliteFetcherOptions = {}) {
    this.userAgent = opts.userAgent ?? DEFAULT_USER_AGENT;
    this.minIntervalMs = opts.minIntervalMs ?? 3000;
    this.jitterMs = opts.jitterMs ?? 1000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.backoffBaseMs = opts.backoffBaseMs ?? 5000;
    this.maxCrawlDelaySec = opts.maxCrawlDelaySec ?? 30;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? realSleep;
    this.random = opts.random ?? Math.random;
  }

  async get(url: string): Promise<string> {
    const u = new URL(url);
    const host = this.host(u.host);
    const robots = await this.robotsFor(u, host);
    if (!robots.isAllowed(u.pathname + u.search)) throw new RobotsDisallowedError(url);

    for (let attempt = 0; ; attempt++) {
      let res: { status: number; headers: Headers; body: string };
      try {
        res = await this.request(host, url);
      } catch (err) {
        if (attempt >= this.maxRetries) throw err;
        await this.sleep(this.backoff(attempt, null));
        continue;
      }
      const blocked = detectBlock(res.status, res.headers, res.body);
      if (blocked) throw new BlockedError(url, res.status, blocked);
      if (res.status >= 200 && res.status < 300) return res.body;
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= this.maxRetries) {
        throw new HttpError(`HTTP ${res.status} fetching ${url}`, url, res.status);
      }
      await this.sleep(this.backoff(attempt, parseRetryAfter(res.headers.get('retry-after'), this.now())));
    }
  }

  private backoff(attempt: number, retryAfterMs: number | null): number {
    const exp = this.backoffBaseMs * 2 ** attempt + this.random() * this.jitterMs;
    return Math.max(exp, retryAfterMs ?? 0);
  }

  private host(name: string): HostState {
    let h = this.hosts.get(name);
    if (!h) {
      h = { queue: Promise.resolve(), lastRequestAt: null, robots: null, crawlDelayMs: 0 };
      this.hosts.set(name, h);
    }
    return h;
  }

  private robotsFor(u: URL, host: HostState): Promise<RobotsPolicy> {
    if (!host.robots) {
      const robotsUrl = `${u.protocol}//${u.host}/robots.txt`;
      host.robots = this.loadRobots(robotsUrl, host).catch((err) => {
        host.robots = null; // let a later call try again
        throw err;
      });
    }
    return host.robots;
  }

  private async loadRobots(robotsUrl: string, host: HostState): Promise<RobotsPolicy> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.request(host, robotsUrl);
      if (res.status >= 200 && res.status < 300) {
        const policy = parseRobots(res.body, this.userAgent);
        if (policy.crawlDelay !== null) {
          host.crawlDelayMs = Math.min(policy.crawlDelay, this.maxCrawlDelaySec) * 1000;
        }
        return policy;
      }
      // RFC 9309: 4xx (no robots.txt) means everything is allowed ...
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        if (detectBlock(res.status, res.headers, res.body)) throw new BlockedError(robotsUrl, res.status, 'Cloudflare');
        return ALLOW_ALL;
      }
      // ... while an unreachable robots.txt (5xx / 429) means nothing is.
      if (attempt >= this.maxRetries) {
        throw new HttpError(`robots.txt unavailable (HTTP ${res.status}) at ${robotsUrl}; refusing to crawl`, robotsUrl, res.status);
      }
      await this.sleep(this.backoff(attempt, parseRetryAfter(res.headers.get('retry-after'), this.now())));
    }
  }

  /** Runs one request in the host's serialized queue, waiting out the rate limit first. */
  private request(host: HostState, url: string): Promise<{ status: number; headers: Headers; body: string }> {
    const run = async () => {
      if (host.lastRequestAt !== null) {
        const gap = Math.max(this.minIntervalMs, host.crawlDelayMs) + this.random() * this.jitterMs;
        const wait = host.lastRequestAt + gap - this.now();
        if (wait > 0) await this.sleep(wait);
      }
      host.lastRequestAt = this.now();
      try {
        // A stalled connection would otherwise hold this host's queue (and the whole sync) forever.
        // The signal also covers reading the body.
        const res = await this.fetchImpl(url, {
          headers: { 'User-Agent': this.userAgent, Accept: 'text/html,text/plain;q=0.9,*/*;q=0.5' },
          redirect: 'follow',
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const body = decodeBody(await res.arrayBuffer(), res.headers.get('content-type'));
        return { status: res.status, headers: res.headers, body };
      } finally {
        host.lastRequestAt = this.now();
      }
    };
    const p = host.queue.then(run, run);
    host.queue = p.catch(() => undefined);
    return p;
  }
}
