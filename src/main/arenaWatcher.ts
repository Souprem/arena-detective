import { execFile } from 'node:child_process';

const ARENA_BUNDLE_ID = 'com.wizards.mtga';

/**
 * Polls which app is frontmost (via `lsappinfo`, which needs no Accessibility/Automation
 * permission) and reports whether Arena is in front.
 */
export class ArenaWatcher {
  private timer: NodeJS.Timeout | null = null;
  private front = false;
  private busy = false;

  constructor(private readonly onChange: (arenaInFront: boolean) => void, private readonly intervalMs = 1000) {}

  get arenaInFront(): boolean {
    return this.front;
  }

  start(): void {
    if (process.platform !== 'darwin') return;
    const tick = () => {
      if (this.busy) return;
      this.busy = true;
      execFile('/bin/sh', ['-c', 'lsappinfo info -only bundleid "$(lsappinfo front)"'], { timeout: 2000 }, (err, out) => {
        this.busy = false;
        if (err) return;
        const id = /bundleID="([^"]*)"/i.exec(out)?.[1] ?? '';
        const front = id === ARENA_BUNDLE_ID;
        if (front !== this.front) {
          this.front = front;
          this.onChange(front);
        }
      });
    };
    tick();
    this.timer = setInterval(tick, this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
