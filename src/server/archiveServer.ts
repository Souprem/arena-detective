/**
 * Arena Detective archive server: scrapes decklists on a schedule and publishes a snapshot the app
 * downloads. Bundled into one file (`npm run build:server` → dist/server/arena-archive.mjs) that
 * needs only Node 22.13+ (for the built-in node:sqlite).
 *
 *   node arena-archive.mjs sync  [--data DIR] [--public DIR] [--site S ...] [--format F ...] [--no-labels]
 *        (archetype names come from MTGGoldfish's tournament pages unless --no-labels)
 *   node arena-archive.mjs build [--data DIR] [--public DIR]          (snapshot only, no scraping)
 *   node arena-archive.mjs serve [--public DIR] [--host H] [--port P]
 *   node arena-archive.mjs status [--data DIR]
 *
 * DIR defaults: --data $ARENA_ARCHIVE_DATA or /var/lib/arena-archive; --public <data>/public.
 * The server's database holds only scraped lists; it never sees anyone's matches or decks.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { ArchiveStore } from '../core/archive/archiveStore';
import { PoliteFetcher } from '../core/archive/http';
import { legalityLookup, refreshLegality } from '../core/archive/legality';
import { DEFAULT_SITES, MtgGoldfishScraper, SITES, createScraper } from '../core/archive/scrapers';
import { MANIFEST_FILE, SNAPSHOT_FILE, buildSnapshot, encodeSnapshot, type Manifest } from '../core/archive/snapshot';
import { ARCHIVE_WINDOW_DAYS, syncArchive, type SyncResult } from '../core/archive/sync';
import type { ArchiveFormat, Site } from '../core/archive/types';
import { openDb } from '../core/db/db';

const FORMATS: ArchiveFormat[] = ['standard', 'pioneer'];

function parseArgs(argv: string[]) {
  const [cmd = 'help', ...rest] = argv;
  const opts = new Map<string, string[]>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) continue;
    const [k, inline] = a.slice(2).split('=', 2) as [string, string | undefined];
    const v = inline ?? (rest[i + 1] && !rest[i + 1]!.startsWith('--') ? rest[++i]! : 'true');
    opts.set(k, [...(opts.get(k) ?? []), v]);
  }
  const one = (k: string) => opts.get(k)?.at(-1);
  const many = (k: string) => opts.get(k)?.flatMap((v) => v.split(',')) ?? [];
  const data = one('data') ?? process.env.ARENA_ARCHIVE_DATA ?? '/var/lib/arena-archive';
  return { cmd, one, many, data, pub: one('public') ?? process.env.ARENA_ARCHIVE_PUBLIC ?? join(data, 'public') };
}

const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

/** Writes atomically (temp file + rename) so the web server never serves a half-written file. */
function writeAtomic(path: string, data: string | Uint8Array) {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/** A lock file holding our pid; a stale lock (process gone) is taken over. */
function acquireLock(path: string): (() => void) | null {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx');
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return () => rmSync(path, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const pid = Number(readFileSync(path, 'utf8').trim());
      let alive = false;
      try {
        if (pid) {
          process.kill(pid, 0);
          alive = true;
        }
      } catch {
        alive = false;
      }
      if (alive) return null;
      rmSync(path, { force: true });
    }
  }
  return null;
}

/** Builds the snapshot from the database and publishes it (snapshot first, then the manifest). */
async function publish(store: ArchiveStore, pub: string, sync: SyncResult | null, sites: readonly string[] = DEFAULT_SITES): Promise<Manifest> {
  const now = Date.now();
  const since = new Date(now - ARCHIVE_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const warnings: string[] = [];

  // Card legality for every card in the window (cached; only new or week-old names are looked up).
  const names = (store.db
    .prepare('SELECT DISTINCT c.card_name AS n FROM source_deck_cards c JOIN source_decks s ON s.id = c.source_deck_id WHERE s.event_date >= ?')
    .all(since) as { n: string }[]).map((r) => r.n);
  try {
    const looked = await refreshLegality(store.db, names);
    if (looked) log(`legality: looked up ${looked} card names`);
  } catch (e) {
    warnings.push(`card legality refresh failed (${(e as Error).message}); filtered with cached data only`);
  }

  const { snapshot, excludedIllegal } = buildSnapshot(store, { now, formats: FORMATS, legality: (f) => legalityLookup(store.db, f) });
  const { gz, sha256, version } = encodeSnapshot(snapshot);

  const counts = new Map<string, number>();
  for (const [format, lists] of Object.entries(snapshot.formats)) {
    for (const l of lists ?? []) counts.set(`${l.site} ${format}`, (counts.get(`${l.site} ${format}`) ?? 0) + 1);
  }
  // Sources this server uses, plus any others that still have lists in the window.
  const sources = store
    .syncStatus()
    .filter((s) => sites.includes(s.site) || s.site === 'mtggoldfish' || counts.has(`${s.site} ${s.format}`))
    .map((s) => ({
    site: s.site,
    format: s.format,
    lists: counts.get(`${s.site} ${s.format}`) ?? 0,
    ...(s.site === 'mtggoldfish' && { labels: store.goldfishLabelCount(s.format as ArchiveFormat, snapshot.windowStart) }),
    lastRunAt: s.finishedAt,
    error: s.error,
  }));
  for (const w of sync?.warnings ?? []) warnings.push(`${w.site} ${w.format}: ${w.warning}`);

  const manifest: Manifest = {
    schema: snapshot.schema,
    version,
    file: SNAPSHOT_FILE,
    sha256,
    bytes: gz.length,
    builtAt: now,
    windowStart: snapshot.windowStart,
    lists: Object.fromEntries(Object.entries(snapshot.formats).map(([f, l]) => [f, l?.length ?? 0])),
    excludedIllegal,
    sources,
    warnings,
  };
  mkdirSync(pub, { recursive: true });
  writeAtomic(join(pub, SNAPSHOT_FILE), gz);
  writeAtomic(join(pub, MANIFEST_FILE), JSON.stringify(manifest, null, 2));
  log(
    `published ${version}: ${Object.entries(manifest.lists).map(([f, n]) => `${f} ${n}`).join(', ')} lists ` +
      `(${(gz.length / 1024).toFixed(0)} KB; dropped as illegal: ${JSON.stringify(excludedIllegal)})`,
  );
  return manifest;
}

async function cmdSync(a: ReturnType<typeof parseArgs>) {
  mkdirSync(a.data, { recursive: true });
  const release = acquireLock(join(a.data, 'sync.lock'));
  if (!release) {
    log('another sync is running; exiting');
    return 0;
  }
  const ctl = new AbortController();
  const stop = (sig: string) => {
    log(`${sig}: stopping after the current request`);
    ctl.abort();
  };
  process.once('SIGTERM', () => stop('SIGTERM'));
  process.once('SIGINT', () => stop('SIGINT'));
  try {
    const sites = (a.many('site').length ? a.many('site') : DEFAULT_SITES) as Site[];
    for (const s of sites) if (!SITES.includes(s)) throw new Error(`unknown site "${s}" (known: ${SITES.join(', ')})`);
    const formats = (a.many('format').length ? a.many('format') : FORMATS) as ArchiveFormat[];
    const store = new ArchiveStore(openDb(join(a.data, 'archive.db')));
    const fetcher = new PoliteFetcher();
    log(`sync: ${sites.join(', ')} × ${formats.join(', ')}`);
    const result = await syncArchive(store, sites.map((s) => createScraper(s, fetcher)), {
      formats,
      // Archetype names: MTGGoldfish's tournament pages (labels only; its deck pages are never fetched).
      labels: a.one('no-labels') ? undefined : new MtgGoldfishScraper(fetcher),
      signal: ctl.signal,
      onProgress: (p) => {
        if (p.phase !== 'fetching') log(`[${p.site} ${p.format}] ${p.phase}${p.error ? `: ${p.error}` : ''}`);
        else if (p.done % 100 === 0 && p.total) log(`[${p.site} ${p.format}] fetching ${p.done}/${p.total}`);
      },
    });
    log(`sync done: ${result.added} new lists, ${result.errors.length} errors, ${result.warnings.length} warnings`);
    for (const e of result.errors) log(`  error ${e.site} ${e.format}: ${e.error}`);
    if (ctl.signal.aborted) {
      log('stopped early; publishing what is stored');
    }
    await publish(store, a.pub, result, sites);
    store.db.close();
    // Non-zero only when nothing worked, so a timer's failure state means "look at this".
    return result.errors.length >= sites.length * formats.length ? 1 : 0;
  } finally {
    release();
  }
}

async function cmdBuild(a: ReturnType<typeof parseArgs>) {
  const path = join(a.data, 'archive.db');
  if (!existsSync(path)) throw new Error(`no database at ${path}; run "sync" first`);
  const store = new ArchiveStore(openDb(path));
  await publish(store, a.pub, null);
  store.db.close();
  return 0;
}

function cmdStatus(a: ReturnType<typeof parseArgs>) {
  const mf = join(a.pub, MANIFEST_FILE);
  if (!existsSync(mf)) {
    console.log(`no manifest at ${mf}`);
    return 1;
  }
  const m = JSON.parse(readFileSync(mf, 'utf8')) as Manifest;
  const ageH = (Date.now() - m.builtAt) / 3_600_000;
  console.log(`snapshot ${m.version}, built ${ageH.toFixed(1)} h ago, ${(m.bytes / 1024).toFixed(0)} KB`);
  console.log(`lists: ${JSON.stringify(m.lists)}; dropped as illegal: ${JSON.stringify(m.excludedIllegal)}`);
  for (const s of m.sources) console.log(`  ${s.site.padEnd(10)} ${s.format.padEnd(9)} ${String(s.lists).padStart(5)} lists  ${s.error ? `ERROR: ${s.error}` : 'ok'}`);
  for (const w of m.warnings) console.log(`  warning: ${w}`);
  return ageH > 48 ? 1 : 0;
}

/** Serves only the manifest, the snapshot and a health check, read-only. */
function cmdServe(a: ReturnType<typeof parseArgs>) {
  const host = a.one('host') ?? process.env.ARENA_ARCHIVE_HOST ?? '127.0.0.1';
  const port = Number(a.one('port') ?? process.env.ARENA_ARCHIVE_PORT ?? 8787);
  const files: Record<string, string> = {
    [`/${MANIFEST_FILE}`]: 'application/json; charset=utf-8',
    [`/${SNAPSHOT_FILE}`]: 'application/gzip',
  };
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    if (path === '/health') {
      const mf = join(a.pub, MANIFEST_FILE);
      const m = existsSync(mf) ? (JSON.parse(readFileSync(mf, 'utf8')) as Manifest) : null;
      const ageMs = m ? Date.now() - m.builtAt : null;
      const ok = ageMs !== null && ageMs < 2 * 86_400_000;
      res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok, builtAt: m?.builtAt ?? null, version: m?.version ?? null }));
      return;
    }
    const type = files[path];
    const file = type ? join(a.pub, path.slice(1)) : null;
    if (!file || !existsSync(file)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
      return;
    }
    const body = readFileSync(file);
    res.writeHead(200, {
      'Content-Type': type!,
      'Content-Length': body.length,
      'Cache-Control': 'no-cache',
      'Last-Modified': statSync(file).mtime.toUTCString(),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
  server.listen(port, host, () => log(`serving ${a.pub} on http://${host}:${port}/ (${Object.keys(files).join(', ')}, /health)`));
  const shutdown = () => server.close(() => process.exit(0));
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  return new Promise<number>(() => {});
}

const HELP = `Arena Detective archive server

  sync    scrape all sources, then publish the snapshot
  build   publish the snapshot from what is stored (no scraping)
  serve   serve the snapshot read-only over HTTP
  status  print the published manifest (exit 1 if older than 48 h)

Options: --data DIR (default $ARENA_ARCHIVE_DATA or /var/lib/arena-archive)
         --public DIR (default <data>/public)
         --site mtgo,mtgtop8   --format standard,pioneer
         --host 127.0.0.1 --port 8787 (serve)`;

async function main() {
  const a = parseArgs(process.argv.slice(2));
  switch (a.cmd) {
    case 'sync':
      return cmdSync(a);
    case 'build':
      return cmdBuild(a);
    case 'serve':
      return cmdServe(a);
    case 'status':
      return cmdStatus(a);
    default:
      console.log(HELP);
      return a.cmd === 'help' || a.cmd === '--help' ? 0 : 2;
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? (e.stack ?? e.message) : e);
    process.exit(1);
  },
);
