import { app, BrowserWindow, globalShortcut, screen, type Display, type Rectangle } from 'electron';
import type { Store } from '../core/db/store';
import { IPC, type OverlayKind, type OverlayMode } from '../shared/ipc';

const HEADER_HEIGHT = 30;
const DEFAULT_SIZE: Record<OverlayKind, { width: number; height: number }> = {
  library: { width: 260, height: 560 },
  opponent: { width: 380, height: 620 },
};
/** Which screen edge each panel docks to by default: my deck left, the opponent right. */
const DEFAULT_SIDE: Record<OverlayKind, Side> = { library: 'left', opponent: 'right' };

type Side = 'left' | 'right';

/**
 * Panels are docked flush to a display edge (library left, opponent right) and follow Arena to
 * whichever display it is on; only their width, height and top are adjustable.
 */
interface Placement {
  side: Side;
  /** Distance from the docked edge. */
  inset: number;
  /** Distance from the top of the display's work area. */
  top: number;
  width: number;
  height: number;
}

interface OverlayState {
  kind: OverlayKind;
  win: BrowserWindow;
  placement: Placement;
  collapsed: boolean;
  /** Set while we move the window ourselves, so 'moved' doesn't re-derive the placement. */
  placing: boolean;
}

/**
 * The two in-game panels (library on the left edge, opponent on the right edge): frameless,
 * transparent, always on top of full-screen Arena, movable/resizable/collapsible.
 */
export class OverlayManager {
  private overlays = new Map<OverlayKind, OverlayState>();
  private mode: OverlayMode;
  private arenaInFront = false;
  private inMatch = false;
  private clickThrough = false;
  private display: Display | null = null;

  constructor(
    private readonly store: Store,
    private readonly load: (win: BrowserWindow, view: string) => void,
    private readonly preload: string,
    private readonly onModeChange: (m: OverlayMode) => void,
  ) {
    this.mode = (store.getSetting('overlay.mode') as OverlayMode | null) ?? 'auto';
  }

  create(): void {
    this.display = screen.getPrimaryDisplay();
    for (const kind of ['library', 'opponent'] as const) this.overlays.set(kind, this.createOne(kind));
    // ⌥⌘O: let clicks pass through the overlays to Arena (or not).
    globalShortcut.register('CommandOrControl+Alt+O', () => this.toggleClickThrough());
    // Panels already float over fullscreen Spaces; make sure nothing left us without a Dock icon.
    void app.dock?.show();
    screen.on('display-removed', () => this.placeOn(screen.getPrimaryDisplay()));
    this.applyVisibility();
  }

  private createOne(kind: OverlayKind): OverlayState {
    const placement = this.readPlacement(kind) ?? this.defaultPlacement(kind);
    const win = new BrowserWindow({
      ...this.boundsFor(placement, this.display!),
      // NSPanel on macOS: floats over other apps' fullscreen Spaces and doesn't activate our app
      // when clicked, so Arena keeps keyboard focus.
      ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: true,
      // Docked to the screen edge: resize (width, height, top edge) but never drag around.
      movable: false,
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
    // skipTransformProcessType: Electron otherwise flips the app to a UI-element process to join
    // fullscreen Spaces, which removes the Dock icon. The NSPanel type covers fullscreen already.
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    this.load(win, kind);
    // Panels always open expanded (the renderer starts expanded too).
    const state: OverlayState = { kind, win, placement, collapsed: false, placing: false };
    let t: NodeJS.Timeout | null = null;
    const persist = () => {
      if (state.placing) return;
      if (t) clearTimeout(t);
      t = setTimeout(() => {
        if (win.isDestroyed()) return;
        const prevHeight = state.placement.height;
        state.placement = this.placementFrom(kind, win.getBounds(), this.display!);
        if (state.collapsed) state.placement.height = prevHeight;
        this.store.setSetting(`overlay.v3.${kind}`, JSON.stringify(state.placement));
        // Snap back to the edge (resizing the docked edge would pull the panel off it).
        this.apply(state);
      }, 200);
    };
    win.on('resized', persist);
    return state;
  }

  private defaultPlacement(kind: OverlayKind): Placement {
    const area = screen.getPrimaryDisplay().workArea;
    const { width, height } = DEFAULT_SIZE[kind];
    return { side: DEFAULT_SIDE[kind], inset: 0, top: 48, width, height: Math.min(height, area.height - 96) };
  }

  /** Absolute bounds for a placement on a display, clamped to its work area. */
  private boundsFor(p: Placement, d: Display): Rectangle {
    const a = d.workArea;
    const width = Math.min(p.width, a.width / 3);
    const height = Math.min(p.height, a.height);
    const inset = Math.max(0, Math.min(p.inset, a.width - width));
    const x = p.side === 'left' ? a.x + inset : a.x + a.width - width - inset;
    const y = a.y + Math.max(0, Math.min(p.top, a.height - HEADER_HEIGHT));
    return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
  }

  /** Placement after a resize: same edge, new size and top. */
  private placementFrom(kind: OverlayKind, b: Rectangle, d: Display): Placement {
    const a = d.workArea;
    return { side: DEFAULT_SIDE[kind], inset: 0, top: Math.max(0, b.y - a.y), width: b.width, height: b.height };
  }

  /** Moves both panels onto a display (e.g. the one Arena is on), keeping their docked edges. */
  placeOn(d: Display): void {
    this.display = d;
    for (const o of this.overlays.values()) this.apply(o);
  }

  /** Puts both panels back at their defaults: my library left, opponent right. */
  resetPositions(): void {
    for (const o of this.overlays.values()) {
      o.placement = this.defaultPlacement(o.kind);
      o.collapsed = false;
      this.store.setSetting(`overlay.v3.${o.kind}`, JSON.stringify(o.placement));
      this.apply(o);
      if (!o.win.isDestroyed()) o.win.webContents.send(IPC.overlayExpanded);
    }
  }

  private apply(o: OverlayState) {
    if (o.win.isDestroyed() || !this.display) return;
    const b = this.boundsFor(o.placement, this.display);
    o.placing = true;
    o.win.setBounds(o.collapsed ? { ...b, height: HEADER_HEIGHT } : b);
    setTimeout(() => (o.placing = false), 400);
  }

  setCollapsed(kind: OverlayKind, collapsed: boolean): void {
    const o = this.overlays.get(kind);
    if (!o || o.collapsed === collapsed) return;
    o.collapsed = collapsed;
    this.apply(o);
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

  /** Auto mode follows Arena: visible while Arena is the frontmost app (and a match is on). */
  setArenaInFront(v: boolean): void {
    this.arenaInFront = v;
    this.applyVisibility();
  }

  /** Auto mode only shows the panels during a match. */
  setInMatch(v: boolean): void {
    this.inMatch = v;
    this.applyVisibility();
  }

  private applyVisibility() {
    const show = this.mode === 'shown' || (this.mode === 'auto' && this.arenaInFront && this.inMatch);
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

  private readPlacement(kind: OverlayKind): Placement | null {
    try {
      const v = this.store.getSetting(`overlay.v3.${kind}`);
      const p = v ? (JSON.parse(v) as Placement) : null;
      return p && p.width > 0 && p.height > HEADER_HEIGHT ? { ...p, side: DEFAULT_SIDE[kind], inset: 0 } : null;
    } catch {
      return null;
    }
  }
}
