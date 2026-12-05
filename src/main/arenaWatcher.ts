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
      execFile('/bin/sh', ['-c', 'lsappinfo info -only bundleid,pid "$(lsappinfo front)"'], { timeout: 2000 }, (err, out) => {
        this.busy = false;
        if (err) return;
        const id = /bundleID="([^"]*)"/i.exec(out)?.[1] ?? '';
        const pid = Number(/pid\s*=\s*(\d+)/i.exec(out)?.[1] ?? 0);
        // Our own windows coming forward (e.g. a click on an overlay) don't mean Arena left.
        if (pid === process.pid) return;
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

/**
 * Bounds of Arena's main window in screen points (top-left origin, same space as Electron's
 * `screen`), via CoreGraphics' window list. Window bounds and owner names need no Screen
 * Recording permission. Resolves null if Arena has no on-screen window.
 */
const ARENA_BOUNDS_JXA = `
ObjC.import('CoreGraphics');
var ws = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0))) || [];
var best = null;
ws.forEach(function (w) {
  if (w.kCGWindowOwnerName !== 'MTGA' || w.kCGWindowLayer !== 0) return;
  var b = w.kCGWindowBounds;
  if (!best || b.Width * b.Height > best.Width * best.Height) best = b;
});
JSON.stringify(best ? { x: best.X, y: best.Y, width: best.Width, height: best.Height } : null);
`;

export function arenaWindowBounds(): Promise<{ x: number; y: number; width: number; height: number } | null> {
  if (process.platform !== 'darwin') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('osascript', ['-l', 'JavaScript', '-e', ARENA_BOUNDS_JXA], { timeout: 3000 }, (err, out) => {
      if (err) return resolve(null);
      try {
        const b = JSON.parse(out.trim());
        resolve(b && b.width > 100 && b.height > 100 ? b : null);
      } catch {
        resolve(null);
      }
    });
  });
}
