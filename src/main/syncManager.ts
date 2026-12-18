import { join } from 'node:path';
import { utilityProcess, type UtilityProcess } from 'electron';
import type { ArchiveStore } from '../core/archive/archiveStore';
import type { PullResult } from '../core/archive/pull';
import { normalizeServerUrl } from '../core/archive/pull';
import { SNAPSHOT_STALE_MS, type Manifest } from '../core/archive/snapshot';
import { syncDue, type SyncProgress, type SyncResult } from '../core/archive/sync';
import type { ServerSyncView, SyncStatusView } from '../shared/ipc';

/** How often the app checks the archive server for a new snapshot. */
const SERVER_CHECK_MS = 6 * 60 * 60_000;
const URL_KEY = 'archive_server_url';
const STATE_KEY = 'archive_server_state';

interface ServerState {
  /** Version of the snapshot currently imported. */
  version: string | null;
  manifest: Manifest | null;
  lastCheck: number | null;
  lastError: string | null;
  lastImport: number | null;
}

const EMPTY_STATE: ServerState = { version: null, manifest: null, lastCheck: null, lastError: null, lastImport: null };

/**
 * Keeps the archive fresh, one job at a time, in a utility process.
 * - Server mode (an archive server address is set, or $ARENA_DETECTIVE_ARCHIVE_SERVER): on launch and
 *   every 6 hours, read the server's manifest and import its snapshot when the version changed.
 * - Local mode (no server): scrape the sites directly once a day, as before.
 * "Sync now" does whichever applies; `syncNow({ local: true })` scrapes locally even in server mode
 * (the fallback when the server is unreachable or stale).
 */
export class SyncManager {
  private child: UtilityProcess | null = null;
  private progress: SyncProgress | null = null;
  private job: 'sync' | 'pull' | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly dbPath: string,
    private readonly archive: ArchiveStore,
    private readonly hooks: { onStatus: (s: SyncStatusView) => void; onDone: (r: SyncResult) => void },
  ) {}

  // --- settings ------------------------------------------------------------------------------

  private getSetting(key: string): string | null {
    const r = this.archive.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value ?? null;
  }

  private setSetting(key: string, value: string | null): void {
    if (value === null) this.archive.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    else this.archive.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  /** The archive server's base URL, or null for local scraping. */
  serverUrl(): string | null {
    const v = this.getSetting(URL_KEY) ?? process.env.ARENA_DETECTIVE_ARCHIVE_SERVER ?? null;
    if (!v?.trim()) return null;
    try {
      return normalizeServerUrl(v);
    } catch {
      return null;
    }
  }

  /** Sets (or clears, with an empty string) the server address, then checks it right away. */
  setServerUrl(input: string): { ok: boolean; error?: string } {
    let url: string | null = null;
    if (input.trim()) {
      try {
        url = normalizeServerUrl(input);
      } catch (e) {
        return { ok: false, error: `Not a valid address: ${(e as Error).message}` };
      }
    }
    this.setSetting(URL_KEY, url ?? '');
    // A new server: forget the old one's version so its snapshot is downloaded.
    this.setState(EMPTY_STATE);
    this.emit();
    if (url) this.pullNow();
    return { ok: true };
  }

  private state(): ServerState {
    try {
      return { ...EMPTY_STATE, ...(JSON.parse(this.getSetting(STATE_KEY) ?? '{}') as Partial<ServerState>) };
    } catch {
      return { ...EMPTY_STATE };
    }
  }

  private setState(s: ServerState): void {
    this.setSetting(STATE_KEY, JSON.stringify(s));
  }

  // --- scheduling ----------------------------------------------------------------------------

  /** First check shortly after launch, then hourly: pull when due (server mode) or sync daily (local). */
  startSchedule(): void {
    const check = () => {
      if (this.serverUrl()) {
        const s = this.state();
        // After a failure, retry at the next hourly check instead of waiting 6 hours.
        if (s.lastCheck === null || s.lastError || Date.now() - s.lastCheck >= SERVER_CHECK_MS) this.pullNow();
      } else if (syncDue(this.archive.lastSuccessfulSync())) {
        this.syncNow({ local: true });
      }
    };
    setTimeout(check, 5_000);
    this.timer = setInterval(check, 60 * 60_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.child?.kill();
  }

  get running(): boolean {
    return this.child !== null;
  }

  /** "Sync now": pull from the server when one is set, else scrape. `local` forces scraping. */
  syncNow(opts: { local?: boolean } = {}): void {
    if (this.serverUrl() && !opts.local) {
      this.pullNow();
      return;
    }
    const child = this.fork('sync');
    if (!child) return;
    child.on('message', (m: { type: string; progress?: SyncProgress; result?: SyncResult; message?: string }) => {
      if (m.type === 'progress') {
        this.progress = m.progress!;
        this.emit();
      } else if (m.type === 'done' || m.type === 'error') {
        if (m.type === 'error') console.error('[sync] failed:', m.message);
        child.kill();
        this.finish();
        if (m.result) this.hooks.onDone(m.result);
      }
    });
    child.postMessage({ type: 'sync', dbPath: this.dbPath });
  }

  private pullNow(): void {
    const url = this.serverUrl();
    if (!url) return;
    const child = this.fork('pull');
    if (!child) return;
    child.on('message', (m: { type: string; result?: PullResult; message?: string }) => {
      if (m.type !== 'pulled' && m.type !== 'error') return;
      const prev = this.state();
      const now = Date.now();
      if (m.type === 'pulled') {
        const r = m.result!;
        this.setState({
          version: r.manifest.version,
          manifest: r.manifest,
          lastCheck: now,
          lastError: null,
          lastImport: r.status === 'updated' ? now : prev.lastImport,
        });
        if (r.status === 'updated') console.log(`[archive] imported snapshot ${r.manifest.version}: ${r.imported} lists`);
      } else {
        console.error('[archive] server check failed:', m.message);
        this.setState({ ...prev, lastCheck: now, lastError: m.message ?? 'unknown error' });
      }
      child.kill();
      this.finish();
      if (m.type === 'pulled' && m.result!.status === 'updated') this.hooks.onDone({ added: m.result!.imported, errors: [], warnings: [] });
    });
    child.postMessage({ type: 'pull', dbPath: this.dbPath, serverUrl: url, knownVersion: this.state().version });
  }

  private fork(job: 'sync' | 'pull'): UtilityProcess | null {
    if (this.child) return null;
    const child = utilityProcess.fork(join(import.meta.dirname, 'syncWorker.js'), [], { serviceName: 'Arena Detective sync' });
    this.child = child;
    this.job = job;
    this.progress = null;
    this.emit();
    child.on('exit', () => {
      if (this.child === child) this.finish();
    });
    return child;
  }

  private finish() {
    this.child = null;
    this.job = null;
    this.progress = null;
    this.emit();
  }

  // --- status --------------------------------------------------------------------------------

  private serverView(): ServerSyncView | null {
    const url = this.serverUrl();
    if (!url) return null;
    const s = this.state();
    const m = s.manifest;
    return {
      url,
      version: s.version,
      builtAt: m?.builtAt ?? null,
      lists: m ? Object.values(m.lists).reduce((a, b) => a + (b ?? 0), 0) : null,
      sources: m?.sources.map((x) => ({ site: x.site, format: x.format, lists: x.lists, labels: x.labels, lastRunAt: x.lastRunAt, error: x.error })) ?? [],
      warnings: m?.warnings ?? [],
      excludedIllegal: m ? Object.values(m.excludedIllegal).reduce((a, b) => a + (b ?? 0), 0) : 0,
      lastCheck: s.lastCheck,
      lastError: s.lastError,
      stale: !m || Date.now() - m.builtAt > SNAPSHOT_STALE_MS,
    };
  }

  status(): SyncStatusView {
    return {
      running: this.running,
      job: this.job,
      lastSuccess: this.archive.lastSuccessfulSync(),
      sites: this.archive.syncStatus(),
      progress: this.progress,
      server: this.serverView(),
    };
  }

  private emit() {
    this.hooks.onStatus(this.status());
  }
}
