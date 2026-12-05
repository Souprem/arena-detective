import { app, BrowserWindow, globalShortcut, screen, type Display, type Rectangle } from 'electron';
import type { Store } from '../core/db/store';
import { IPC, type OverlayKind, type OverlayMode, type OverlayState as PanelsState } from '../shared/ipc';

const HEADER_HEIGHT = 30;
/** Edge badge: a small tab flush with each display's left edge, near the bottom. */
const BADGE = { width: 22, height: 38, fromBottom: 96 };
/** Card preview beside a panel (Scryfall 'normal' images are 488×680). */
const PREVIEW = { width: 170, height: Math.round((170 * 680) / 488), gap: 6 };
const DEFAULT_SIZE: Record<OverlayKind, { width: number; height: number }> = {
  library: { width: 240, height: 560 },
  opponent: { width: 250, height: 520 },
};
/** Panels that start as a one-line bar (click the bar to open). */
const START_COLLAPSED: Record<OverlayKind, boolean> = { library: false, opponent: true };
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
  /** Height the content needs (hover-expand panels fit it, up to the placement height). */
  contentHeight: number | null;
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
  /** One badge per display, keyed by display id. */
  private badges = new Map<number, BrowserWindow>();
  private preview: BrowserWindow | null = null;
  private previewName: string | null = null;
  private cursorTimer: NodeJS.Timeout | null = null;
  /** Last cursor position sent to each panel (null = outside it). */
  private cursorIn = new Map<OverlayKind, string | null>();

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
    screen.on('display-removed', () => (this.placeOn(screen.getPrimaryDisplay()), this.syncBadges()));
    screen.on('display-added', () => this.syncBadges());
    screen.on('display-metrics-changed', () => this.syncBadges());
    this.syncBadges();
    this.createPreview();
    this.applyVisibility();
  }

  /**
   * macOS doesn't reliably deliver mouse-move/hover events to windows of an app that isn't
   * frontmost, so while the panels are visible we poll the cursor and tell each panel where it
   * is (panel-relative CSS px); the page finds the card name under it.
   */
  private trackCursor(on: boolean) {
    if (on && !this.cursorTimer) {
      this.cursorTimer = setInterval(() => {
        const p = screen.getCursorScreenPoint();
        for (const [kind, o] of this.overlays) {
          if (o.win.isDestroyed() || !o.win.isVisible()) continue;
          const b = o.win.getBounds();
          const inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
          const key = inside ? `${p.x - b.x},${p.y - b.y}` : null;
          if (this.cursorIn.get(kind) === key) continue;
          this.cursorIn.set(kind, key);
          o.win.webContents.send(IPC.overlayCursor, inside ? { x: p.x - b.x, y: p.y - b.y } : null);
        }
      }, 33);
    } else if (!on && this.cursorTimer) {
      clearInterval(this.cursorTimer);
      this.cursorTimer = null;
      this.cursorIn.clear();
    }
  }

  /** One small, click-through window that shows the hovered card next to its panel. */
  private createPreview() {
    const win = new BrowserWindow({
      width: PREVIEW.width,
      height: PREVIEW.height,
      ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      webPreferences: { preload: this.preload, contextIsolation: true, sandbox: false, backgroundThrottling: false },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    win.setIgnoreMouseEvents(true);
    this.load(win, 'preview');
    this.preview = win;
  }

  /** Positions the preview beside the panel (right of the library, left of the opponent) at the hovered row. */
  previewCard(kind: OverlayKind, hover: { name: string; top: number; height: number } | null): void {
    const win = this.preview;
    const panel = this.overlays.get(kind)?.win;
    if (!win || win.isDestroyed()) return;
    if (!hover || !panel || panel.isDestroyed() || !panel.isVisible()) {
      this.previewName = null;
      win.hide();
      win.webContents.send(IPC.previewPush, null);
      return;
    }
    const b = panel.getBounds();
    const a = screen.getDisplayMatching(b).workArea;
    const x = kind === 'library' ? b.x + b.width + PREVIEW.gap : b.x - PREVIEW.width - PREVIEW.gap;
    const mid = b.y + hover.top + hover.height / 2;
    const y = Math.max(a.y, Math.min(a.y + a.height - PREVIEW.height, mid - PREVIEW.height / 2));
    win.setBounds({ x: Math.round(x), y: Math.round(y), width: PREVIEW.width, height: PREVIEW.height });
    if (this.previewName !== hover.name) {
      // Hidden: show once the image is ready. Already showing: the window swaps to the new
      // card when it has decoded (no hide/show flicker between cards).
      const switching = win.isVisible();
      this.previewName = hover.name;
      win.webContents.send(IPC.previewPush, hover.name);
      if (switching) return;
    }
  }

  /** The preview window loaded `name`'s image; show it if that card is still hovered. */
  previewReady(name: string): void {
    const win = this.preview;
    if (win && !win.isDestroyed() && this.previewName === name) win.showInactive();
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
      // Docked to the screen edge and never dragged around. Resizing uses the panel's own
      // handles (macOS won't show resize cursors for an app that isn't frontmost).
      resizable: false,
      movable: false,
      // Clicking a panel must not activate this app: that would take focus from Arena (and,
      // in Auto mode, hide the panels or switch Spaces). Clicks still reach the page.
      focusable: false,
      acceptFirstMouse: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      minWidth: 200,
      minHeight: HEADER_HEIGHT,
      title: kind === 'library' ? 'Library' : 'Opponent',
      webPreferences: { preload: this.preload, contextIsolation: true, sandbox: false, backgroundThrottling: false },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    // skipTransformProcessType: Electron otherwise flips the app to a UI-element process to join
    // fullscreen Spaces, which removes the Dock icon. The NSPanel type covers fullscreen already.
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    this.load(win, kind);
    // Same starting state as the renderer: library open, opponent as a bar.
    const state: OverlayState = { kind, win, placement, collapsed: START_COLLAPSED[kind], placing: false, contentHeight: null };
    if (state.collapsed) this.apply(state);
    let t: NodeJS.Timeout | null = null;
    const persist = () => {
      if (state.placing) return;
      if (t) clearTimeout(t);
      t = setTimeout(() => {
        if (win.isDestroyed()) return;
        const prevHeight = state.placement.height;
        state.placement = this.placementFrom(kind, win.getBounds(), this.display!);
        if (state.collapsed) state.placement.height = prevHeight;
        this.store.setSetting(`overlay.v4.${kind}`, JSON.stringify(state.placement));
        // Snap back to the edge (resizing the docked edge would pull the panel off it).
        this.apply(state);
      }, 200);
    };
    win.on('resized', persist);
    return state;
  }

  /**
   * Badges show on every display and Space (including fullscreen Arena) whenever overlays
   * aren't turned off, so you can see the overlay is running; clicking one opens the app.
   */
  private syncBadges() {
    const displays = screen.getAllDisplays();
    for (const [id, win] of this.badges) {
      if (!displays.some((d) => d.id === id)) {
        if (!win.isDestroyed()) win.destroy();
        this.badges.delete(id);
      }
    }
    for (const d of displays) {
      const a = d.workArea;
      const bounds = { x: a.x, y: a.y + a.height - BADGE.height - BADGE.fromBottom, width: BADGE.width, height: BADGE.height };
      const existing = this.badges.get(d.id);
      if (existing && !existing.isDestroyed()) {
        existing.setBounds(bounds);
        continue;
      }
      const win = new BrowserWindow({
        ...bounds,
        ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        hasShadow: false,
        resizable: false,
        movable: false,
        acceptFirstMouse: true,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        show: false,
        title: 'Arena Detective',
        webPreferences: { preload: this.preload, contextIsolation: true, sandbox: false, backgroundThrottling: false },
      });
      win.setAlwaysOnTop(true, 'screen-saver');
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      this.load(win, 'badge');
      win.webContents.once('did-finish-load', () => this.applyVisibility());
      this.badges.set(d.id, win);
    }
    this.applyVisibility();
  }

  state(): PanelsState {
    return { inMatch: this.inMatch, panelsVisible: this.panelsShown() };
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
      o.collapsed = START_COLLAPSED[o.kind];
      this.store.setSetting(`overlay.v4.${o.kind}`, JSON.stringify(o.placement));
      this.apply(o);
      if (!o.win.isDestroyed()) o.win.webContents.send(IPC.overlayExpanded);
    }
  }

  private apply(o: OverlayState) {
    if (o.win.isDestroyed() || !this.display) return;
    const b = this.boundsFor(o.placement, this.display);
    o.placing = true;
    const height = o.collapsed ? HEADER_HEIGHT : o.contentHeight ? Math.min(b.height, Math.max(HEADER_HEIGHT, o.contentHeight)) : b.height;
    o.win.setBounds({ ...b, height });
    setTimeout(() => (o.placing = false), 400);
  }

  /** Resize from a handle drag; the panel stays flush with its edge. */
  resize(kind: OverlayKind, size: { width?: number; height?: number }): void {
    const o = this.overlays.get(kind);
    if (!o || !this.display) return;
    const a = this.display.workArea;
    const p = { ...o.placement };
    if (size.width !== undefined) p.width = Math.round(Math.max(200, Math.min(a.width / 3, size.width)));
    if (size.height !== undefined && !o.collapsed) {
      p.height = Math.round(Math.max(HEADER_HEIGHT * 4, Math.min(a.height - p.top, size.height)));
      // A fitted panel being dragged taller or shorter sets its new maximum.
      o.contentHeight = null;
    }
    o.placement = p;
    this.apply(o);
    clearTimeout(this.resizeSave);
    this.resizeSave = setTimeout(() => this.store.setSetting(`overlay.v4.${kind}`, JSON.stringify(o.placement)), 300);
  }
  private resizeSave: NodeJS.Timeout | undefined;

  setCollapsed(kind: OverlayKind, collapsed: boolean, contentHeight?: number): void {
    const o = this.overlays.get(kind);
    if (!o) return;
    const h = contentHeight ? Math.ceil(contentHeight) : null;
    if (o.collapsed === collapsed && o.contentHeight === h) return;
    o.collapsed = collapsed;
    o.contentHeight = h;
    if (collapsed) this.previewCard(kind, null);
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

  private panelsShown(): boolean {
    return this.mode === 'shown' || (this.mode === 'auto' && this.arenaInFront && this.inMatch);
  }

  private applyVisibility() {
    const show = this.panelsShown();
    if (!show && this.preview?.isVisible()) this.preview.hide();
    this.trackCursor(show);
    for (const { win } of this.overlays.values()) {
      if (win.isDestroyed()) continue;
      if (show && !win.isVisible()) win.showInactive(); // never steal focus from Arena
      if (!show && win.isVisible()) win.hide();
    }
    const badge = this.mode !== 'hidden';
    const state = this.state();
    for (const win of this.badges.values()) {
      if (win.isDestroyed()) continue;
      if (badge && !win.isVisible()) win.showInactive();
      if (!badge && win.isVisible()) win.hide();
      win.webContents.send(IPC.overlayState, state);
    }
  }

  private toggleClickThrough() {
    this.clickThrough = !this.clickThrough;
    for (const { win } of this.overlays.values()) win.setIgnoreMouseEvents(this.clickThrough, { forward: true });
  }

  windows(): Array<[string, BrowserWindow]> {
    return [...[...this.overlays].map(([k, o]) => [k, o.win] as [string, BrowserWindow]), ...[...this.badges.values()].map((w, i) => [`badge${i}`, w] as [string, BrowserWindow]), ...(this.preview ? [['preview', this.preview] as [string, BrowserWindow]] : [])];
  }

  broadcast(channel: string, payload: unknown): void {
    for (const { win } of this.overlays.values()) if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }

  destroy(): void {
    this.trackCursor(false);
    globalShortcut.unregisterAll();
    for (const { win } of this.overlays.values()) if (!win.isDestroyed()) win.destroy();
    for (const win of this.badges.values()) if (!win.isDestroyed()) win.destroy();
    if (this.preview && !this.preview.isDestroyed()) this.preview.destroy();
  }

  private readPlacement(kind: OverlayKind): Placement | null {
    try {
      const v = this.store.getSetting(`overlay.v4.${kind}`);
      const p = v ? (JSON.parse(v) as Placement) : null;
      return p && p.width > 0 && p.height > HEADER_HEIGHT ? { ...p, side: DEFAULT_SIDE[kind], inset: 0 } : null;
    } catch {
      return null;
    }
  }
}
