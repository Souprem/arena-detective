/**
 * App side of the archive server: reads the manifest and, when its version differs from what the
 * app already imported, downloads the snapshot, verifies its checksum and replaces the archive.
 */
import type { ArchiveStore } from './archiveStore';
import { decodeSnapshot, importSnapshot, MANIFEST_FILE, parseManifest, type Manifest } from './snapshot';

export interface PullResult {
  status: 'updated' | 'unchanged';
  manifest: Manifest;
  /** Lists imported (0 when unchanged). */
  imported: number;
}

/** "host.tailnet.ts.net", "http://x:8787" → a base URL ending in "/". Throws on junk. */
export function normalizeServerUrl(input: string): string {
  let s = input.trim();
  if (!s) throw new Error('empty server address');
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  const u = new URL(s);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`unsupported protocol ${u.protocol}`);
  u.search = '';
  u.hash = '';
  if (u.pathname.endsWith(`/${MANIFEST_FILE}`)) u.pathname = u.pathname.slice(0, -MANIFEST_FILE.length);
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  return u.toString();
}

async function get(fetchImpl: typeof fetch, url: string, timeoutMs: number): Promise<Response> {
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause?.code;
    throw new Error(`can't reach ${new URL(url).host}${cause ? ` (${cause})` : ''}: ${(e as Error).message}`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res;
}

export async function pullSnapshot(
  store: ArchiveStore,
  serverUrl: string,
  knownVersion: string | null,
  opts: { fetchImpl?: typeof fetch; now?: number } = {},
): Promise<PullResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = normalizeServerUrl(serverUrl);
  const manifest = parseManifest(await (await get(fetchImpl, new URL(MANIFEST_FILE, base).toString(), 30_000)).text());
  if (manifest.version === knownVersion) return { status: 'unchanged', manifest, imported: 0 };
  const res = await get(fetchImpl, new URL(manifest.file, base).toString(), 120_000);
  const gz = new Uint8Array(await res.arrayBuffer());
  const snapshot = decodeSnapshot(gz, manifest.sha256);
  const imported = importSnapshot(store, snapshot, opts.now ?? Date.now());
  return { status: 'updated', manifest, imported };
}
