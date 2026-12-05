import { join } from 'node:path';
import { utilityProcess, type UtilityProcess } from 'electron';
import type { ArchiveStore } from '../core/archive/archiveStore';
import { syncDue, type SyncProgress, type SyncResult } from '../core/archive/sync';
import type { SyncStatusView } from '../shared/ipc';

/** Schedules the daily archive sync and runs "Sync now", one sync at a time. */
export class SyncManager {
  private child: UtilityProcess | null = null;
  private progress: SyncProgress | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly dbPath: string,
    private readonly archive: ArchiveStore,
    private readonly hooks: { onStatus: (s: SyncStatusView) => void; onDone: (r: SyncResult) => void },
  ) {}

  /** Checks hourly whether the daily sync is due (first check shortly after launch). */
  startSchedule(): void {
    const check = () => {
      if (syncDue(this.archive.lastSuccessfulSync())) this.syncNow();
    };
    setTimeout(check, 30_000);
    this.timer = setInterval(check, 60 * 60_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.child?.kill();
  }

  get running(): boolean {
    return this.child !== null;
  }

  syncNow(): void {
    if (this.child) return;
    const child = utilityProcess.fork(join(import.meta.dirname, 'syncWorker.js'), [], { serviceName: 'Arena Detective sync' });
    this.child = child;
    this.progress = null;
    this.emit();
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
    child.on('exit', () => {
      if (this.child === child) this.finish();
    });
    child.postMessage({ type: 'sync', dbPath: this.dbPath });
  }

  private finish() {
    this.child = null;
    this.progress = null;
    this.emit();
  }

  status(): SyncStatusView {
    return {
      running: this.running,
      lastSuccess: this.archive.lastSuccessfulSync(),
      sites: this.archive.syncStatus(),
      progress: this.progress,
    };
  }

  private emit() {
    this.hooks.onStatus(this.status());
  }
}
