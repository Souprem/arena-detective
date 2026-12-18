import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, protocol } from 'electron';

/**
 * `card-img://card/<name>` serves a card image for hover previews, and `card-img://art/<name>`
 * just its art (for list thumbnails). Images come from Scryfall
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
/** `card`: the full card; `art`: Scryfall's art crop. */
type Kind = 'card' | 'art';
const VERSION: Record<Kind, string> = { card: 'normal', art: 'art_crop' };
const keyOf = (name: string, kind: Kind) => `${kind}:${name}`;
const inflight = new Map<string, Promise<Buffer | null>>();
/** Images Scryfall doesn't have (this session), so we don't keep asking. */
const missing = new Set<string>();

async function fetchImage(name: string, kind: Kind): Promise<Buffer | null> {
  const wait = last + MIN_INTERVAL_MS - Date.now();
  last = Math.max(Date.now(), last + MIN_INTERVAL_MS);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const url = `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(name)}&format=image&version=${VERSION[kind]}`;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'ArenaDetective/0.1', Accept: 'image/*' } });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}

let dir = '';
const fileFor = (name: string, kind: Kind = 'card') =>
  join(dir, createHash('sha1').update(name.toLowerCase()).digest('hex') + (kind === 'art' ? '.art.jpg' : '.jpg'));

/** Ensures a card's image is on disk (downloading it once). Returns it, or null if unknown. */
async function ensure(name: string, kind: Kind = 'card'): Promise<Buffer | null> {
  const key = keyOf(name, kind);
  if (!name || missing.has(key)) return null;
  const file = fileFor(name, kind);
  if (existsSync(file)) return readFileSync(file);
  let p = inflight.get(key);
  if (!p) {
    p = fetchImage(name, kind)
      .then((img) => {
        if (img) writeFileSync(file, img);
        else missing.add(key);
        return img;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

/**
 * Downloads images for cards that just appeared in a decklist, to disk only: nothing is decoded
 * or held in memory until a card is hovered. Already-cached cards cost a file-exists check.
 */
export function prefetchCardImages(names: Iterable<string>): void {
  if (!dir) return;
  for (const name of new Set(names)) {
    const key = keyOf(name, 'card');
    if (missing.has(key) || inflight.has(key) || existsSync(fileFor(name))) continue;
    void ensure(name);
  }
}

export function handleCardImages(): void {
  dir = join(app.getPath('userData'), 'card-images');
  mkdirSync(dir, { recursive: true });
  protocol.handle(CARD_IMG_SCHEME, async (req) => {
    const url = new URL(req.url);
    const name = decodeURIComponent(url.pathname.replace(/^\//, '')).trim();
    const img = await ensure(name, url.host === 'art' ? 'art' : 'card');
    if (!img) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(img), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=31536000' } });
  });
}
