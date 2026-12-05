import { describe, expect, it } from 'vitest';
import { BlockedError, HttpError, PoliteFetcher, RobotsDisallowedError } from '../../src/core/archive/http';
import { parseRobots } from '../../src/core/archive/robots';
import { fixture } from './fakes';

const UA = 'ArenaDetective/0.1 (personal deck tracker)';

type Reply = { status?: number; body?: string | Uint8Array<ArrayBuffer>; headers?: Record<string, string> };

/** Fake clock + fake fetch: sleeping advances the clock instantly; every request is logged with its time. */
function harness(handler: (url: string, n: number) => Reply, opts: { jitterMs?: number; random?: () => number } = {}) {
  let now = 1_000_000;
  const log: { url: string; at: number; ua: string | null }[] = [];
  const sleeps: number[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    log.push({ url, at: now, ua: new Headers(init?.headers).get('user-agent') });
    const r = handler(url, log.filter((l) => l.url === url).length);
    return new Response(r.body ?? '', { status: r.status ?? 200, headers: r.headers ?? { 'content-type': 'text/html; charset=utf-8' } });
  }) as typeof fetch;
  const fetcher = new PoliteFetcher({
    fetchImpl,
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    random: opts.random ?? (() => 0.5),
    jitterMs: opts.jitterMs ?? 1000,
    backoffBaseMs: 5000,
  });
  return { fetcher, log, sleeps, advance: (ms: number) => (now += ms) };
}

const robotsOk = (url: string): Reply | null => (url.endsWith('/robots.txt') ? { body: 'User-agent: *\nDisallow: /private\n' } : null);

describe('robots.txt parsing', () => {
  it('merges repeated User-agent: * groups (mtgdecks) and supports wildcards', () => {
    const p = parseRobots(fixture('mtgdecks', 'robots.txt'), UA);
    expect(p.isAllowed('/Pioneer/tournaments')).toBe(true);
    expect(p.isAllowed('/Pioneer/jund-sacrifice-decklist-by-x-3206155')).toBe(true);
    expect(p.isAllowed('/Pioneer/jund-sacrifice-decklist-by-x-3206155/txt')).toBe(false);
    expect(p.isAllowed('/main/tournaments/Pioneer/page:1/sort:name/direction:asc')).toBe(false);
    expect(p.isAllowed('/users/foo')).toBe(false);
  });

  it('applies MTGGoldfish rules (deck download disallowed)', () => {
    const p = parseRobots(fixture('mtggoldfish', 'robots.txt'), UA);
    expect(p.isAllowed('/tournament_searches/create?tournament_search[format]=pioneer')).toBe(true);
    expect(p.isAllowed('/deck/8064331')).toBe(true);
    expect(p.isAllowed('/deck/download/8064331')).toBe(false);
    // Groups for other bots don't apply to us.
    expect(parseRobots(fixture('mtggoldfish', 'robots.txt'), 'ClaudeBot/1.0').isAllowed('/deck/1')).toBe(false);
  });

  it('reads Crawl-delay (MTGTop8) and longest-match / Allow precedence', () => {
    const t8 = parseRobots(fixture('mtgtop8', 'robots.txt'), UA);
    expect(t8.crawlDelay).toBe(5);
    expect(t8.isAllowed('/compare')).toBe(false);
    expect(t8.isAllowed('/mtgo?d=1')).toBe(true);
    const p = parseRobots('User-agent: *\nDisallow: /a\nAllow: /a/b\nDisallow: /*.pdf$\n', UA);
    expect(p.isAllowed('/a/x')).toBe(false);
    expect(p.isAllowed('/a/b/c')).toBe(true);
    expect(p.isAllowed('/x.pdf')).toBe(false);
    expect(p.isAllowed('/x.pdf?y')).toBe(true);
    // A group naming our product token wins over *.
    expect(parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: arenadetective\nAllow: /\n', UA).isAllowed('/x')).toBe(true);
  });
});

describe('PoliteFetcher', () => {
  it('fetches robots.txt once per host and spaces same-host requests by >= 3 s + jitter', async () => {
    const h = harness((u) => robotsOk(u) ?? { body: `ok ${u}` });
    const urls = ['https://a.test/1', 'https://a.test/2', 'https://b.test/1', 'https://a.test/3'];
    const bodies = await Promise.all(urls.map((u) => h.fetcher.get(u)));
    expect(bodies).toEqual(urls.map((u) => `ok ${u}`));
    expect(h.log.filter((l) => l.url.endsWith('/robots.txt')).map((l) => l.url)).toEqual(['https://a.test/robots.txt', 'https://b.test/robots.txt']);
    expect(h.log.every((l) => l.ua === UA)).toBe(true);
    for (const host of ['a.test', 'b.test']) {
      const times = h.log.filter((l) => new URL(l.url).host === host).map((l) => l.at);
      for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(3000 + 500);
    }
    // a.test made 4 requests (robots + 3): with random()=0.5 each gap is exactly 3.5 s.
    const aTimes = h.log.filter((l) => l.url.startsWith('https://a.test')).map((l) => l.at);
    expect(aTimes.map((t) => t - aTimes[0]!)).toEqual([0, 3500, 7000, 10500]);
  });

  it('applies random jitter between 0 and jitterMs', async () => {
    const rs = [0, 0.99];
    let i = 0;
    const h = harness((u) => robotsOk(u) ?? { body: 'x' }, { random: () => rs[i++ % rs.length]! });
    await h.fetcher.get('https://a.test/1');
    await h.fetcher.get('https://a.test/2');
    const t = h.log.map((l) => l.at);
    expect(t[1]! - t[0]!).toBe(3000); // random 0
    expect(t[2]! - t[1]!).toBeCloseTo(3990); // random 0.99
  });

  it('honours a longer robots Crawl-delay', async () => {
    const h = harness((u) => (u.endsWith('/robots.txt') ? { body: 'User-agent: *\nCrawl-delay: 5\n' } : { body: 'x' }));
    await h.fetcher.get('https://t8.test/1');
    await h.fetcher.get('https://t8.test/2');
    const t = h.log.map((l) => l.at);
    expect(t[2]! - t[1]!).toBe(5500);
  });

  it('refuses robots-disallowed paths without requesting them', async () => {
    const h = harness((u) => robotsOk(u) ?? { body: 'x' });
    await expect(h.fetcher.get('https://a.test/private/x')).rejects.toBeInstanceOf(RobotsDisallowedError);
    await expect(h.fetcher.get('https://a.test/private/x')).rejects.toThrow('robots.txt disallows fetching https://a.test/private/x');
    expect(h.log.map((l) => l.url)).toEqual(['https://a.test/robots.txt']);
  });

  it('treats a missing robots.txt as allow-all and an unreachable one as disallow', async () => {
    const h = harness((u) => (u.endsWith('/robots.txt') ? { status: 404 } : { body: 'x' }));
    await expect(h.fetcher.get('https://a.test/anything')).resolves.toBe('x');
    const h2 = harness((u) => (u.endsWith('/robots.txt') ? { status: 503 } : { body: 'x' }));
    await expect(h2.fetcher.get('https://a.test/anything')).rejects.toThrow(/robots.txt unavailable/);
    expect(h2.log.every((l) => l.url.endsWith('/robots.txt'))).toBe(true);
  });

  it('retries 429/5xx with exponential backoff and Retry-After', async () => {
    const h = harness((u, n) => {
      if (u.endsWith('/robots.txt')) return { body: '' };
      if (n === 1) return { status: 503 };
      if (n === 2) return { status: 429, headers: { 'retry-after': '60' } };
      return { body: 'finally' };
    });
    await expect(h.fetcher.get('https://a.test/x')).resolves.toBe('finally');
    const t = h.log.filter((l) => l.url.endsWith('/x')).map((l) => l.at);
    expect(t).toHaveLength(3);
    expect(t[1]! - t[0]!).toBeGreaterThanOrEqual(5000); // base backoff
    expect(t[2]! - t[1]!).toBeGreaterThanOrEqual(60_000); // Retry-After wins over 10 s backoff
  });

  it('gives up after maxRetries and does not retry other 4xx', async () => {
    const h = harness((u) => (u.endsWith('/robots.txt') ? { body: '' } : u.endsWith('/gone') ? { status: 404 } : { status: 500 }));
    await expect(h.fetcher.get('https://a.test/gone')).rejects.toMatchObject({ name: 'HttpError', status: 404 });
    await expect(h.fetcher.get('https://a.test/err')).rejects.toBeInstanceOf(HttpError);
    expect(h.log.filter((l) => l.url.endsWith('/gone'))).toHaveLength(1);
    expect(h.log.filter((l) => l.url.endsWith('/err'))).toHaveLength(4);
  });

  it('raises BlockedError on Cloudflare challenge / block pages without retrying', async () => {
    const h = harness((u) =>
      u.endsWith('/robots.txt')
        ? { body: '' }
        : u.includes('challenge')
          ? { status: 403, body: fixture('mtggoldfish', 'cloudflare-challenge.html') }
          : { status: 403, body: fixture('mtgdecks', 'cloudflare-block.html') },
    );
    await expect(h.fetcher.get('https://a.test/challenge')).rejects.toBeInstanceOf(BlockedError);
    await expect(h.fetcher.get('https://a.test/block')).rejects.toThrow(/Cloudflare block/);
    expect(h.log.filter((l) => !l.url.endsWith('/robots.txt'))).toHaveLength(2);
  });

  it('decodes ISO-8859-1 bodies using the Content-Type charset', async () => {
    const latin1 = new Uint8Array([0x31, 0x20, 0x4a, 0xf6, 0x74, 0x75, 0x6e, 0x20, 0x53, 0x70, 0x69, 0x72, 0x69, 0x74]); // "1 Jötun Spirit"
    const h = harness((u) => robotsOk(u) ?? { body: latin1, headers: { 'content-type': 'text/plain;charset=ISO-8859-1' } });
    await expect(h.fetcher.get('https://a.test/mtgo')).resolves.toBe('1 Jötun Spirit');
  });
});

describe('PoliteFetcher timeouts', () => {
  it('aborts a stalled request and retries it instead of hanging the host queue', async () => {
    let calls = 0;
    const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/robots.txt')) return Promise.resolve(new Response('User-agent: *\nAllow: /\n'));
      calls++;
      // First attempt never answers (until aborted); the retry succeeds.
      if (calls === 1) {
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
      }
      return Promise.resolve(new Response('ok'));
    }) as typeof fetch;
    const f = new PoliteFetcher({ fetchImpl, timeoutMs: 20, sleep: async () => {}, minIntervalMs: 0, jitterMs: 0 });
    await expect(f.get('https://example.test/page')).resolves.toBe('ok');
    expect(calls).toBe(2);
  });
});
