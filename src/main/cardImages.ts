import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, protocol } from 'electron';

/**
 * `card-img://card/<name>` serves a card image for hover previews. Images come from Scryfall
 * (only the card name is sent) and are cached on disk, so each card is fetched once.
 * Scryfall asks API clients for <=10 requests/s and a descriptive User-Agent; we go slower.
 */
export const CARD_IMG_SCHEME = 'card-img';

/** Must run before app 'ready'. */
export function registerCardImageScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: CARD_IMG_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
}

const MIN_INTERVAL_MS = 150;
let last = 0;
const inflight = new Map<string, Promise<Buffer | null>>();
/** Names Scryfall doesn't know (this session), so we don't keep asking. */
const missing = new Set<string>();

async function fetchImage(name: string): Promise<Buffer | null> {
  const wait = last + MIN_INTERVAL_MS - Date.now();
  last = Math.max(Date.now(), last + MIN_INTERVAL_MS);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const url = `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(name)}&format=image&version=normal`;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'ArenaDetective/0.1', Accept: 'image/*' } });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}

export function handleCardImages(): void {
  const dir = join(app.getPath('userData'), 'card-images');
  mkdirSync(dir, { recursive: true });
  protocol.handle(CARD_IMG_SCHEME, async (req) => {
    const name = decodeURIComponent(new URL(req.url).pathname.replace(/^\//, '')).trim();
    if (!name || missing.has(name)) return new Response(null, { status: 404 });
    const file = join(dir, createHash('sha1').update(name.toLowerCase()).digest('hex') + '.jpg');
    let img: Buffer | null = existsSync(file) ? readFileSync(file) : null;
    if (!img) {
      let p = inflight.get(name);
      if (!p) {
        p = fetchImage(name).finally(() => inflight.delete(name));
        inflight.set(name, p);
      }
      img = await p;
      if (!img) {
        missing.add(name);
        return new Response(null, { status: 404 });
      }
      if (!existsSync(file)) writeFileSync(file, img);
    }
    return new Response(new Uint8Array(img), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=31536000' } });
  });
}
