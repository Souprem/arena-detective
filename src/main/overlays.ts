import { app, BrowserWindow, globalShortcut, screen, type Display, type Rectangle, type WebContents } from 'electron';
import type { Store } from '../core/db/store';
import { IPC, type FlyoutKind, type OverlayKind, type OverlayMode, type OverlayState as PanelsState } from '../shared/ipc';

const HEADER_HEIGHT = 30;
/** Edge badge: a small tab flush with each display's left edge, near the bottom (draggable). */
const BADGE = { width: 22, height: 38, fromBottom: 96 };
/** A badge dropped this close to the left edge snaps back onto it. */
const BADGE_SNAP = 16;
/** Card preview beside a panel (Scryfall 'normal' images are 488×680). */
const PREVIEW = { width: 170, height: Math.round((170 * 680) / 488), gap: 6 };
/** List (lands or sideboard) that pops out beside the library panel. */
/** Never narrower than this; otherwise as wide as its panel. */
const FLYOUT = { minWidth: 190, gap: 4 };
const FLYOUT_KINDS: FlyoutKind[] = ['lands', 'side'];
const DEFAULT_SIZE: Record<OverlayKind, { width: number; height: number }> = {
  library: { width: 190, height: 560 },
  opponent: { width: 250, height: 520 },
};
/** Panels that start as a one-line bar (click the bar to open). */
const START_COLLAPSED: Record<OverlayKind, boolean> = { library: false, opponent: true };
/** Which screen edge each panel docks to by default: my deck left, the opponent right. */
const DEFAULT_SIDE: Record<OverlayKind, Side> = { library: 'left', opponent: 'right' };

type Side = 'left' | 'right';

/**
 * Panels are anchored to a display edge (library left, opponent right), start flush with it and
 * follow Arena to whichever display it is on. They stay flush with that edge: dragging the header
 * only moves them up and down.
 */
interface Placement {
  side: Side;
  /** Distance from the docked edge. Always 0 now (panels are pinned to their edge); kept so
   *  older saved placements still parse. */
  inset: number;
  /** Distance from the top of the display's work area. */
  top: number;
  width: number;
  height: number;
  /** Set once the user drags the height handle: until then a fitted panel grows to its content. */
  sized?: boolean;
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
  /** Badge top-left relative to its display's work area (null = default spot on the left edge). */
  private badgePos: { x: number; y: number } | null = null;
  private badgeSave: NodeJS.Timeout | undefined;
  private preview: BrowserWindow | null = null;
  private previewName: string | null = null;
  /** One pop-out window per list, always rendered, so showing one needs no round trip. */
  private flyoutWins = new Map<FlyoutKind, BrowserWindow>();
  /** Open flyout: which panel it belongs to, which list, and where (panel-relative). */
  private flyout: { kind: OverlayKind; which: FlyoutKind; top: number } | null = null;
  /** Rendered height of each list, reported by the flyout window (shown once known). */
  private flyoutHeights = new Map<FlyoutKind, number>();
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
    try {
      const v = store.getSetting('overlay.badge');
      const p = v ? (JSON.parse(v) as { x: number; y: number }) : null;
      this.badgePos = p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null;
    } catch {
      this.badgePos = null;
    }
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
    screen.on('display-metrics-changed', (_e, d) => {
      // Keep our copy of Arena's display fresh (resolution/dock changes move its work area).
      if (this.display && d.id === this.display.id) this.placeOn(d);
      this.syncBadges();
    });
    this.syncBadges();
    this.createPreview();
    for (const which of FLYOUT_KINDS) this.createFlyout(which);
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
      // The cursor "leaves" every panel, so hover state (open flyout, hot rows) doesn't outlive
      // the panels being hidden, e.g. on alt-tab away from Arena.
      for (const [kind, o] of this.overlays) {
        if (this.cursorIn.get(kind) != null && !o.win.isDestroyed()) o.win.webContents.send(IPC.overlayCursor, null);
      }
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

  /** The pop-out list window: like the preview, click-through and never focused. */
  private createFlyout(which: FlyoutKind) {
    const win = new BrowserWindow({
      width: FLYOUT.minWidth,
      height: 100,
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
    this.load(win, `flyout-${which}`);
    this.flyoutWins.set(which, win);
  }

  /** Bounds for the flyout beside its panel (toward the screen's middle), or null if it can't show. */
  private flyoutBounds(): Rectangle | null {
    const f = this.flyout;
    const panel = f && this.overlays.get(f.kind);
    const h = f && this.flyoutHeights.get(f.which);
    if (!f || !h || !panel || !this.panelsShown() || panel.collapsed || panel.win.isDestroyed() || !panel.win.isVisible()) return null;
    const b = panel.win.getBounds();
    const a = screen.getDisplayMatching(b).workArea;
    const width = Math.max(FLYOUT.minWidth, b.width);
    let x = f.kind === 'library' ? b.x + b.width + FLYOUT.gap : b.x - width - FLYOUT.gap;
    if (x + width > a.x + a.width) x = b.x - width - FLYOUT.gap;
    if (x < a.x) x = b.x + b.width + FLYOUT.gap;
    const height = Math.min(Math.ceil(h), a.height);
    const y = Math.max(a.y, Math.min(a.y + a.height - height, b.y + f.top));
    return { x: Math.round(x), y: Math.round(y), width, height };
  }

  private placeFlyout() {
    const bounds = this.flyoutBounds();
    for (const [which, win] of this.flyoutWins) {
      if (win.isDestroyed()) continue;
      if (!bounds || this.flyout?.which !== which) {
        if (win.isVisible()) win.hide();
        continue;
      }
      win.setBounds(bounds);
      if (!win.isVisible()) win.showInactive();
    }
  }

  /** The visible flyout window, if it belongs to `kind`'s panel. */
  private openFlyoutWin(kind: OverlayKind): BrowserWindow | null {
    const win = this.flyout?.kind === kind ? this.flyoutWins.get(this.flyout.which) : undefined;
    return win && !win.isDestroyed() && win.isVisible() ? win : null;
  }

  setFlyout(kind: OverlayKind, f: { which: FlyoutKind; top: number } | null): void {
    this.flyout = f && { kind, ...f };
    this.placeFlyout();
  }

  flyoutHeight(which: FlyoutKind, height: number): void {
    if (height <= 0 || this.flyoutHeights.get(which) === height) return;
    this.flyoutHeights.set(which, height);
    if (this.flyout?.which === which) this.placeFlyout();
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
    // An open flyout sits beside the panel; show the preview beyond it.
    const fly = this.openFlyoutWin(kind)?.getBounds() ?? null;
    const right = Math.max(b.x + b.width, fly ? fly.x + fly.width : 0) + PREVIEW.gap;
    const left = Math.min(b.x, fly ? fly.x : Infinity) - PREVIEW.width - PREVIEW.gap;
    // Beside the panel, toward the screen's middle; flip if that would leave the display.
    let x = kind === 'library' ? right : left;
    if (x < a.x) x = right;
    else if (x + PREVIEW.width > a.x + a.width) x = left;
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
      // Moved by dragging the header and resized with the panel's own handles, both through IPC
      // (macOS won't show resize cursors or drag windows for an app that isn't frontmost).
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
        const sized = state.placement.sized;
        state.placement = { ...this.placementFrom(kind, win.getBounds(), this.display!), sized };
        if (state.collapsed || (state.contentHeight && !sized)) state.placement.height = prevHeight;
        this.store.setSetting(`overlay.v4.${kind}`, JSON.stringify(state.placement));
        // Snap back to the edge (resizing the docked edge would pull the panel off it).
        this.apply(state);
      }, 200);
    };
    win.on('resized', persist);
    return state;
  }

  /**
   * One badge per display; only the one on Arena's display shows, and only while Arena is the
   * frontmost app (and overlays aren't turned off). It can be dragged; clicks don't open the app.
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
      const bounds = this.badgeBounds(d);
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
        // Like the panels: clicking or dragging the badge must not activate this app over Arena.
        focusable: false,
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

  /** The cursor is over a visible panel or badge (a click there may have activated this app). */
  cursorOverOverlay(): boolean {
    const p = screen.getCursorScreenPoint();
    const wins = [...[...this.overlays.values()].map((o) => o.win), ...this.badges.values()];
    return wins.some((w) => {
      if (w.isDestroyed() || !w.isVisible()) return false;
      const b = w.getBounds();
      return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
    });
  }

  state(): PanelsState {
    return { inMatch: this.inMatch, panelsVisible: this.panelsShown(), badgeDocked: !this.badgePos || this.badgePos.x === 0 };
  }

  /** Where the badge goes on a display: its dragged spot (clamped), else the default on the left edge. */
  private badgeBounds(d: Display): Rectangle {
    const a = d.workArea;
    const p = this.badgePos ?? { x: 0, y: a.height - BADGE.height - BADGE.fromBottom };
    const x = Math.max(0, Math.min(p.x, a.width - BADGE.width));
    const y = Math.max(0, Math.min(p.y, a.height - BADGE.height));
    return { x: Math.round(a.x + x), y: Math.round(a.y + y), width: BADGE.width, height: BADGE.height };
  }

  /** Badge drag: put the dragged badge's top-left at `pos`; the spot applies on every display. */
  moveBadge(sender: WebContents, pos: { x: number; y: number }): void {
    const entry = [...this.badges].find(([, w]) => !w.isDestroyed() && w.webContents === sender);
    const d = entry && screen.getAllDisplays().find((x) => x.id === entry[0]);
    if (!d) return;
    const a = d.workArea;
    let x = Math.round(pos.x - a.x);
    if (x < BADGE_SNAP) x = 0;
    this.badgePos = { x, y: Math.round(pos.y - a.y) };
    for (const [id, win] of this.badges) {
      const disp = screen.getAllDisplays().find((x) => x.id === id);
      if (disp && !win.isDestroyed()) win.setBounds(this.badgeBounds(disp));
    }
    const state = this.state();
    for (const win of this.badges.values()) if (!win.isDestroyed()) win.webContents.send(IPC.overlayState, state);
    clearTimeout(this.badgeSave);
    this.badgeSave = setTimeout(() => this.store.setSetting('overlay.badge', JSON.stringify(this.badgePos)), 300);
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
    // Pinned flush to the docked edge, whatever inset an older saved placement had.
    const x = p.side === 'left' ? a.x : a.x + a.width - width;
    const y = a.y + Math.max(0, Math.min(p.top, a.height - HEADER_HEIGHT));
    return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
  }

  /** Placement for window bounds: distance from the panel's anchor edge, top, size. */
  private placementFrom(kind: OverlayKind, b: Rectangle, d: Display): Placement {
    const a = d.workArea;
    const side = DEFAULT_SIDE[kind];
    return { side, inset: 0, top: Math.max(0, b.y - a.y), width: b.width, height: b.height };
  }

  /**
   * Moves both panels onto a display (e.g. the one Arena is on), keeping their docked edges.
   * Re-checks (`force` false) only act when the display or its work area changed, so they
   * don't fight a header drag in progress.
   */
  placeOn(d: Display, force = true): void {
    const cur = this.display;
    const same = cur && cur.id === d.id && JSON.stringify(cur.workArea) === JSON.stringify(d.workArea);
    if (same && !force) return;
    this.display = d;
    for (const o of this.overlays.values()) {
      this.apply(o);
      this.floatEverywhere(o.win);
    }
    for (const win of [this.preview, ...this.flyoutWins.values()]) if (win) this.floatEverywhere(win);
    this.applyVisibility();
  }

  /**
   * Keeps a window above Arena on every Space, fullscreen ones included. macOS can drop this when
   * it migrates a window off a display that went away (e.g. unplugging a monitor), leaving the
   * panels "shown" but absent from Arena's fullscreen Space, so it's re-asserted on every placement.
   */
  private floatEverywhere(win: BrowserWindow) {
    if (win.isDestroyed()) return;
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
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
    this.badgePos = null;
    this.store.setSetting('overlay.badge', '');
    this.syncBadges();
  }

  private apply(o: OverlayState) {
    if (o.win.isDestroyed() || !this.display) return;
    const b = this.boundsFor(o.placement, this.display);
    o.placing = true;
    // Fitted panels take their content's height: up to the screen until the user sets a height.
    const a = this.display.workArea;
    const max = o.placement.sized ? b.height : a.y + a.height - b.y;
    const height = o.collapsed ? HEADER_HEIGHT : o.contentHeight ? Math.min(max, Math.max(HEADER_HEIGHT, o.contentHeight)) : b.height;
    o.win.setBounds({ ...b, height });
    if (this.flyout?.kind === o.kind) this.placeFlyout();
    setTimeout(() => (o.placing = false), 400);
  }

  /** Header drag: move the panel vertically to `pos.y` (clamped); x stays pinned to its edge. */
  move(kind: OverlayKind, pos: { x: number; y: number }): void {
    const o = this.overlays.get(kind);
    if (!o || !this.display || o.win.isDestroyed()) return;
    const cur = this.boundsFor(o.placement, this.display);
    const next = this.placementFrom(kind, { x: Math.round(pos.x), y: Math.round(pos.y), width: cur.width, height: cur.height }, this.display);
    o.placement = { ...next, width: o.placement.width, height: o.placement.height, sized: o.placement.sized };
    this.previewCard(kind, null);
    this.apply(o);
    clearTimeout(this.resizeSave);
    this.resizeSave = setTimeout(() => this.store.setSetting(`overlay.v4.${kind}`, JSON.stringify(o.placement)), 300);
  }

  /** Resize from a handle drag; the panel keeps its anchor edge (library: left, opponent: right). */
  resize(kind: OverlayKind, size: { width?: number; height?: number }): void {
    const o = this.overlays.get(kind);
    if (!o || !this.display) return;
    const a = this.display.workArea;
    const p = { ...o.placement };
    if (size.width !== undefined) p.width = Math.round(Math.max(200, Math.min(a.width / 3, size.width)));
    if (size.height !== undefined && !o.collapsed) {
      p.height = Math.round(Math.max(HEADER_HEIGHT * 4, Math.min(a.height - p.top, size.height)));
      p.sized = true;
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
    // The panel's rows re-send the flyout when they reopen.
    if (collapsed && this.flyout?.kind === kind) this.setFlyout(kind, null);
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
    this.placeFlyout();
    this.trackCursor(show);
    for (const { win } of this.overlays.values()) {
      if (win.isDestroyed()) continue;
      if (show && !win.isVisible()) win.showInactive(); // never steal focus from Arena
      if (!show && win.isVisible()) win.hide();
    }
    // The badge is part of Arena: only on its display, only while it's in front, and out of the
    // way during a match. (The front-app watcher is macOS-only; elsewhere keep the badges up.)
    const arena = this.arenaInFront || process.platform !== 'darwin';
    const state = this.state();
    for (const [id, win] of this.badges) {
      if (win.isDestroyed()) continue;
      const badge = this.mode !== 'hidden' && arena && !this.inMatch && (!this.display || id === this.display.id);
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
    return [...[...this.overlays].map(([k, o]) => [k, o.win] as [string, BrowserWindow]), ...[...this.badges.values()].map((w, i) => [`badge${i}`, w] as [string, BrowserWindow]), ...(this.preview ? [['preview', this.preview] as [string, BrowserWindow]] : []), ...[...this.flyoutWins].map(([w, win]) => [`flyout-${w}`, win] as [string, BrowserWindow])];
  }

  broadcast(channel: string, payload: unknown): void {
    for (const { win } of this.overlays.values()) if (!win.isDestroyed()) win.webContents.send(channel, payload);
    for (const win of this.flyoutWins.values()) if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }

  destroy(): void {
    this.trackCursor(false);
    globalShortcut.unregisterAll();
    for (const { win } of this.overlays.values()) if (!win.isDestroyed()) win.destroy();
    for (const win of this.badges.values()) if (!win.isDestroyed()) win.destroy();
    if (this.preview && !this.preview.isDestroyed()) this.preview.destroy();
    for (const win of this.flyoutWins.values()) if (!win.isDestroyed()) win.destroy();
  }

  private readPlacement(kind: OverlayKind): Placement | null {
    try {
      const v = this.store.getSetting(`overlay.v4.${kind}`);
      const p = v ? (JSON.parse(v) as Placement) : null;
      return p && p.width > 0 && p.height > HEADER_HEIGHT ? { ...p, side: DEFAULT_SIDE[kind], inset: Math.max(0, p.inset || 0) } : null;
    } catch {
      return null;
    }
  }
}
