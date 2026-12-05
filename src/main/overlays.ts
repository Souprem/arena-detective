import { BrowserWindow, globalShortcut, screen, type Rectangle } from 'electron';
import type { Store } from '../core/db/store';
import type { OverlayKind, OverlayMode } from '../shared/ipc';

const HEADER_HEIGHT = 30;
const DEFAULT_SIZE: Record<OverlayKind, { width: number; height: number }> = {
  library: { width: 260, height: 520 },
  opponent: { width: 380, height: 560 },
};
/** In auto mode, overlays stay up this long after a match ends. */
const AUTO_HIDE_DELAY_MS = 60_000;

interface OverlayState {
  win: BrowserWindow;
  collapsed: boolean;
  expandedHeight: number;
}

/**
 * The two in-game panels (library left, opponent right): frameless, transparent, always on top
 * of full-screen Arena, movable/resizable/collapsible with positions persisted in settings.
 */
export class OverlayManager {
  private overlays = new Map<OverlayKind, OverlayState>();
  private mode: OverlayMode;
  private inMatch = false;
  private hideTimer: NodeJS.Timeout | null = null;
  private clickThrough = false;

  constructor(
    private readonly store: Store,
    private readonly load: (win: BrowserWindow, view: string) => void,
    private readonly preload: string,
    private readonly onModeChange: (m: OverlayMode) => void,
  ) {
    this.mode = (store.getSetting('overlay.mode') as OverlayMode | null) ?? 'auto';
  }

  create(): void {
    for (const kind of ['library', 'opponent'] as const) this.overlays.set(kind, this.createOne(kind));
    // ⌥⌘O: let clicks pass through the overlays to Arena (or not).
    globalShortcut.register('CommandOrControl+Alt+O', () => this.toggleClickThrough());
    this.applyVisibility();
  }

  private createOne(kind: OverlayKind): OverlayState {
    const saved = this.readJson<{ bounds: Rectangle; collapsed: boolean; expandedHeight: number }>(`overlay.${kind}`);
    const bounds = saved?.bounds && this.onScreen(saved.bounds) ? saved.bounds : this.defaultBounds(kind);
    const win = new BrowserWindow({
      ...bounds,
      // NSPanel on macOS: floats over other apps' fullscreen Spaces and doesn't activate our app
      // when clicked, so Arena keeps keyboard focus.
      ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      minWidth: 200,
      minHeight: HEADER_HEIGHT,
      title: kind === 'library' ? 'Library' : 'Opponent',
      webPreferences: { preload: this.preload, contextIsolation: true, sandbox: false },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.load(win, kind);
    const state: OverlayState = { win, collapsed: saved?.collapsed ?? false, expandedHeight: saved?.expandedHeight ?? bounds.height };
    let t: NodeJS.Timeout | null = null;
    const persist = () => {
      if (t) clearTimeout(t);
      t = setTimeout(() => {
        if (win.isDestroyed()) return;
        const b = win.getBounds();
        if (!state.collapsed) state.expandedHeight = b.height;
        this.store.setSetting(`overlay.${kind}`, JSON.stringify({ bounds: b, collapsed: state.collapsed, expandedHeight: state.expandedHeight }));
      }, 300);
    };
    win.on('moved', persist);
    win.on('resized', persist);
    return state;
  }

  private defaultBounds(kind: OverlayKind): Rectangle {
    const area = screen.getPrimaryDisplay().workArea;
    const { width, height } = DEFAULT_SIZE[kind];
    const x = kind === 'library' ? area.x + 16 : area.x + area.width - width - 16;
    return { x, y: area.y + 96, width, height: Math.min(height, area.height - 120) };
  }

  private onScreen(b: Rectangle): boolean {
    return screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return b.x + 40 > a.x && b.x < a.x + a.width - 40 && b.y >= a.y - 10 && b.y < a.y + a.height - 20;
    });
  }

  setCollapsed(kind: OverlayKind, collapsed: boolean): void {
    const o = this.overlays.get(kind);
    if (!o || o.collapsed === collapsed) return;
    const b = o.win.getBounds();
    if (collapsed) o.expandedHeight = b.height;
    o.collapsed = collapsed;
    o.win.setBounds({ ...b, height: collapsed ? HEADER_HEIGHT : o.expandedHeight });
    this.store.setSetting(`overlay.${kind}`, JSON.stringify({ bounds: o.win.getBounds(), collapsed, expandedHeight: o.expandedHeight }));
  }

  getMode(): OverlayMode {
    return this.mode;
  }

  setMode(mode: OverlayMode): void {
    this.mode = mode;
    this.store.setSetting('overlay.mode', mode);
    this.applyVisibility();
    this.onModeChange(mode);
  }

  matchStarted(): void {
    this.inMatch = true;
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.applyVisibility();
  }

  matchEnded(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      this.inMatch = false;
      this.applyVisibility();
    }, AUTO_HIDE_DELAY_MS);
  }

  /** For a match already in progress when the app starts. */
  setInMatch(v: boolean): void {
    this.inMatch = v;
    this.applyVisibility();
  }

  private applyVisibility() {
    const show = this.mode === 'shown' || (this.mode === 'auto' && this.inMatch);
    for (const { win } of this.overlays.values()) {
      if (win.isDestroyed()) continue;
      if (show && !win.isVisible()) win.showInactive(); // never steal focus from Arena
      if (!show && win.isVisible()) win.hide();
    }
  }

  private toggleClickThrough() {
    this.clickThrough = !this.clickThrough;
    for (const { win } of this.overlays.values()) win.setIgnoreMouseEvents(this.clickThrough, { forward: true });
  }

  windows(): Array<[OverlayKind, BrowserWindow]> {
    return [...this.overlays].map(([k, o]) => [k, o.win]);
  }

  broadcast(channel: string, payload: unknown): void {
    for (const { win } of this.overlays.values()) if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }

  destroy(): void {
    globalShortcut.unregisterAll();
    for (const { win } of this.overlays.values()) if (!win.isDestroyed()) win.destroy();
  }

  private readJson<T>(key: string): T | null {
    try {
      const v = this.store.getSetting(key);
      return v ? (JSON.parse(v) as T) : null;
    } catch {
      return null;
    }
  }
}
