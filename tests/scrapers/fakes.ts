import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Fetcher } from '../../src/core/archive/types';

export function fixture(site: string, name: string, encoding: BufferEncoding = 'utf8'): string {
  return readFileSync(join(__dirname, '..', 'fixtures', 'scrapers', site, name), encoding);
}

/** Fetcher that serves canned bodies; URLs are matched by exact string or by predicate. Never hits the network. */
export class FakeFetcher implements Fetcher {
  readonly calls: string[] = [];
  constructor(private readonly routes: Array<[string | ((url: string) => boolean), string]>) {}
  async get(url: string): Promise<string> {
    this.calls.push(url);
    for (const [match, body] of this.routes) {
      if (typeof match === 'string' ? match === url : match(url)) return body;
    }
    throw new Error(`FakeFetcher: no route for ${url}`);
  }
}
