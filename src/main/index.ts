import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, screen, shell } from 'electron';
import { ArchiveStore } from '../core/archive/archiveStore';
import { canonicalCardName } from '../core/cards/arenaCardDb';
import { openDb } from '../core/db/db';
import { Store } from '../core/db/store';
import { labelMyDecks, labelOpponents } from '../core/matching/labelDecks';
import { arenaAvailabilityPrior } from '../core/matching/arenaPrior';
import { IPC, type FormatFilter, type OverlayKind, type OverlayMode } from '../shared/ipc';
import { arenaWindowBounds, ArenaWatcher } from './arenaWatcher';
import { handleCardImages, prefetchCardImages, registerCardImageScheme } from './cardImages';
import { archiveView, deckList, matches, overview } from './dashboard';
import { LiveAnalysis } from './live';
import { OverlayManager } from './overlays';
import { Pipeline } from './pipeline';
import { SyncManager } from './syncManager';

// Keep all data in one folder (setName below would otherwise move Chromium's to 'Arena Detective').
app.setPath('userData', join(app.getPath('appData'), 'arena-detective'));
const preload = join(import.meta.dirname, '../preload/index.mjs');
const dbPath = process.env.ARENA_DETECTIVE_DB ?? join(app.getPath('userData'), 'arena-detective.db');
const db = openDb(dbPath);
const store = new Store(db);
const archive = new ArchiveStore(db);
const pipeline = new Pipeline(store);
let mainWindow: BrowserWindow | null = null;

function load(win: BrowserWindow, view: string) {
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(`${process.env.ELECTRON_RENDERER_URL}?view=${view}`);
  else win.loadFile(join(import.meta.dirname, '../renderer/index.html'), { query: { view } });
}

function sendApp(channel: string, payload?: unknown) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 900,
    minHeight: 600,
    title: 'Arena Detective',
    backgroundColor: '#0a0a0a',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 14 },
    webPreferences: { preload, contextIsolation: true, sandbox: false },
  });
  load(mainWindow, 'app');
  // Source links (MTGO, MTGTop8, ...) open in the browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.on('closed', () => (mainWindow = null));
}

const arenaNames = () => new Set([...pipeline.cards.values()].filter((c) => !c.isToken).map((c) => canonicalCardName(c.name)));

/** Re-derive archetype labels (my decks + opponents) from the archive. */
function relabel(all: boolean) {
  try {
    const name = (id: number) => {
      const c = pipeline.cards.get(id);
      return c ? canonicalCardName(c.name) : null;
    };
    labelMyDecks(db, archive, name);
    labelOpponents(db, archive, { onlyMissing: !all, priorFactor: arenaAvailabilityPrior(arenaNames()) });
  } catch (e) {
    console.error('[labels]', e);
  }
}

app.setName('Arena Detective');
registerCardImageScheme();

app.whenReady().then(async () => {
  handleCardImages();
  // Dev runs inside the stock Electron.app; give the Dock our icon. (Packaged builds embed it.)
  if (process.platform === 'darwin') app.dock?.setIcon(join(import.meta.dirname, '../../assets/icon.png'));
  const overlays = new OverlayManager(store, load, preload, (m) => {
    sendApp(IPC.overlayMode, m);
    overlays.broadcast(IPC.overlayMode, m);
  });
  const live = new LiveAnalysis(pipeline.matchTracker, pipeline.cards, archive, {
    library: (v) => {
      overlays.broadcast(IPC.library, v);
      // My deck's images, once per game (cached on disk; nothing is loaded until hovered).
      if (v) prefetchCardImages(v.cards.map((c) => c.name));
    },
    opponent: (v) => {
      overlays.broadcast(IPC.opponent, v);
      if (v) prefetchCardImages([...v.watchFor.map((c) => c.name), ...(v.locked ? [...v.locked.deck.main, ...v.locked.deck.side].map((c) => c.name) : [])]);
      sendApp(IPC.opponent, v);
    },
  });
  const sync = new SyncManager(dbPath, archive, {
    onStatus: (s) => sendApp(IPC.syncStatus, s),
    onDone: () => {
      live.invalidateArchive();
      relabel(true);
      sendApp(IPC.dataChanged);
    },
  });

  ipcMain.handle(IPC.getStatus, () => pipeline.status());
  ipcMain.handle(IPC.getOverview, (_e, f: FormatFilter) => overview(db, f));
  ipcMain.handle(IPC.getMatches, (_e, f: FormatFilter) => matches(db, f));
  ipcMain.handle(IPC.getDeckList, (_e, id: number) => deckList(db, pipeline.cards, live.index, id));
  ipcMain.handle(IPC.setArchetypeOverride, (_e, deckId: string, a: string | null) => {
    store.setArchetypeOverride(deckId, a?.trim() || null);
    sendApp(IPC.dataChanged);
  });
  ipcMain.handle(IPC.getArchive, () => archiveView(archive));
  ipcMain.handle(IPC.getOpponentDetail, (_e, id: string | null) => live.opponentDetail(id));
  ipcMain.handle(IPC.getArchiveDeck, (_e, id: number) => live.listDeck(id));
  ipcMain.handle(IPC.openExternal, (_e, url: string) => {
    if (/^https?:\/\//.test(url)) return shell.openExternal(url);
  });
  ipcMain.handle(IPC.resetOverlayPositions, () => overlays.resetPositions());
  ipcMain.handle(IPC.resizeOverlay, (_e, k: OverlayKind, size: { width?: number; height?: number }) => overlays.resize(k, size));
  ipcMain.handle(IPC.getOverlayState, () => overlays.state());
  ipcMain.handle(IPC.previewCard, (_e, k: OverlayKind, h: { name: string; top: number; height: number } | null) => overlays.previewCard(k, h));
  ipcMain.handle(IPC.previewReady, (_e, name: string) => overlays.previewReady(name));
  ipcMain.handle(IPC.showApp, () => {
    if (!mainWindow) createMainWindow();
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.show();
    app.focus({ steal: true });
  });
  ipcMain.handle(IPC.getSyncStatus, () => sync.status());
  ipcMain.handle(IPC.syncNow, (_e, opts?: { local?: boolean }) => sync.syncNow(opts ?? {}));
  ipcMain.handle(IPC.setArchiveServer, (_e, url: string) => sync.setServerUrl(String(url ?? '')));
  ipcMain.handle(IPC.getLibrary, () => live.libraryView());
  ipcMain.handle(IPC.getOpponent, () => live.opponentView());
  ipcMain.handle(IPC.getOverlayMode, () => overlays.getMode());
  ipcMain.handle(IPC.setOverlayMode, (_e, m: OverlayMode) => overlays.setMode(m));
  ipcMain.handle(IPC.setOverlayCollapsed, (_e, k: OverlayKind, c: boolean, h?: number) => overlays.setCollapsed(k, c, h));

  createMainWindow();
  // Backfill the logs before wiring live views, so history doesn't pop the overlays.
  await pipeline.start();
  relabel(false);
  overlays.create();

  // Auto mode: panels appear when a match starts and hide shortly after it ends.
  let hideTimer: NodeJS.Timeout | null = null;
  pipeline.onEvent((e) => {
    live.handle(e);
    if (e.kind === 'matchStarted') {
      if (hideTimer) clearTimeout(hideTimer);
      overlays.setInMatch(true);
    } else if (e.kind === 'matchEnded') {
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(() => overlays.setInMatch(live.inMatch), 15_000);
    }
    switch (e.kind) {
      case 'matchStarted':
        sendApp(IPC.status, pipeline.status());
        break;
      case 'gameStarted':
      case 'gameEnded':
        sendApp(IPC.status, pipeline.status());
        break;
      case 'matchEnded':
        // Pipeline has already saved the match; label it from what the opponent revealed.
        labelOpponents(db, archive, { matchId: e.match.matchId, onlyMissing: false, priorFactor: arenaAvailabilityPrior(arenaNames()) });
        sendApp(IPC.status, pipeline.status());
        sendApp(IPC.dataChanged);
        break;
      case 'rank':
      case 'deckUpsert':
        sendApp(IPC.dataChanged);
        break;
    }
  });
  // Overlays only ever show a match that is live now, never one replayed from the log.
  live.activate();
  overlays.setInMatch(live.inMatch);
  const watcher = new ArenaWatcher((front) => {
    overlays.setArenaInFront(front);
    // Dock the panels to the edges of the display Arena is on.
    if (front) void arenaWindowBounds().then((b) => b && overlays.placeOn(screen.getDisplayMatching(b)));
  });
  watcher.start();
  sendApp(IPC.status, pipeline.status());
  sendApp(IPC.dataChanged);

  const shotDir = process.env.ARENA_DETECTIVE_SCREENSHOT;
  if (shotDir) {
    // Dev aid: render the app (optionally on a given page) and both overlays to PNGs, then quit.
    overlays.setMode('shown');
    // Optionally show a stored match in the opponent overlay (there's no live match in dev).
    const shotMatch = process.env.ARENA_DETECTIVE_SHOT_MATCH;
    if (shotMatch) {
      const id = shotMatch === 'latest' ? (db.prepare('SELECT match_id FROM matches ORDER BY started_at DESC LIMIT 1').get() as { match_id: string } | undefined)?.match_id : shotMatch;
      if (id) setTimeout(() => overlays.broadcast(IPC.opponent, live.opponentDetail(id)), 1500);
    }
    if (process.env.ARENA_DETECTIVE_PAGE) {
      await mainWindow?.webContents.executeJavaScript(
        `[...document.querySelectorAll('nav button')].find(b => b.textContent === ${JSON.stringify(process.env.ARENA_DETECTIVE_PAGE)})?.click()`,
      );
    }
    await new Promise((r) => setTimeout(r, 2500));
    // Optionally click the opponent bar open.
    if (process.env.ARENA_DETECTIVE_EXPAND) {
      for (const [name, win] of overlays.windows()) {
        if (name === 'opponent') await win.webContents.executeJavaScript(`document.querySelector('.ov-head')?.click()`);
      }
      await new Promise((r) => setTimeout(r, 800));
    }
    if (process.env.ARENA_DETECTIVE_SHOT_WAIT) {
      // Dev aid: report where card names are on screen, then wait (e.g. to move the real cursor there).
      for (const [name, win] of overlays.windows()) {
        if (name !== 'library' && name !== 'opponent') continue;
        const r = await win.webContents.executeJavaScript(`(() => { const r = document.querySelectorAll('.card-name')[2]?.getBoundingClientRect(); return r && { x: r.left + 6, y: r.top + r.height / 2 }; })()`);
        const b = win.getBounds();
        if (r) console.log('SHOT card', name, Math.round(b.x + r.x), Math.round(b.y + r.y));
      }
      await new Promise((r) => setTimeout(r, Number(process.env.ARENA_DETECTIVE_SHOT_WAIT)));
      const [, pv] = overlays.windows().find(([n]) => n === 'preview') ?? [];
      console.log('SHOT preview after wait', pv?.isVisible(), JSON.stringify(pv?.getBounds()));
      if (process.env.ARENA_DETECTIVE_RESIZE) {
        for (const [name, win] of overlays.windows()) {
          if (name !== 'opponent') continue;
          console.log('SHOT arrow', await win.webContents.executeJavaScript(`document.querySelector('.rz-arrow')?.className + ' ' + document.querySelector('.rz-arrow')?.textContent`));
          await win.webContents.executeJavaScript(`window.api.resizeOverlay('opponent', { width: 320 })`);
          await new Promise((r) => setTimeout(r, 300));
          console.log('SHOT resized', JSON.stringify(win.getBounds()));
        }
      }
    }
    // Optionally hover the first card name in each window to show its preview.
    if (process.env.ARENA_DETECTIVE_HOVER) {
      for (const [, win] of overlays.windows()) {
        // Same path as real use: a cursor position from the main process, over the Nth card name.
        const pt = (await win.webContents.executeJavaScript(
          `(() => { const r = document.querySelectorAll('.card-name')[${Number(process.env.ARENA_DETECTIVE_HOVER) || 0}]?.getBoundingClientRect(); return r ? { x: r.left + 5, y: r.top + r.height / 2 } : null; })()`,
        )) as { x: number; y: number } | null;
        if (pt) win.webContents.send(IPC.overlayCursor, pt);
      }
      await new Promise((r) => setTimeout(r, 2500));
    }
    const shots: Array<[string, BrowserWindow | null]> = [['app', mainWindow], ...overlays.windows()];
    if (process.env.ARENA_DETECTIVE_HOVER) {
      const [, pv] = overlays.windows().find(([n]) => n === 'preview') ?? [];
      console.log('SHOT preview', pv?.isVisible(), JSON.stringify(pv?.getBounds()), JSON.stringify(overlays.windows().filter(([n]) => n === 'library' || n === 'opponent').map(([n, w]) => [n, w.getBounds()])));
    }
    for (const [name, win] of shots) {
      if (!win) continue;
      const img = await win.webContents.capturePage();
      writeFileSync(join(shotDir, `${name}${process.env.ARENA_DETECTIVE_PAGE ? '-' + process.env.ARENA_DETECTIVE_PAGE : ''}.png`), img.toPNG());
    }
    app.quit();
    return;
  }
  if (process.env.ARENA_DETECTIVE_SMOKE) {
    console.log('SMOKE', JSON.stringify(pipeline.status()));
    console.log('SMOKE overview', JSON.stringify(overview(db, 'all')).slice(0, 300));
    const title = await mainWindow?.webContents.executeJavaScript('document.title');
    console.log('SMOKE renderer', title);
    app.quit();
    return;
  }
  sync.startSchedule();

  app.on('activate', () => {
    if (!mainWindow) createMainWindow();
  });
  app.on('before-quit', () => {
    pipeline.stop();
    sync.stop();
    watcher.stop();
    overlays.destroy();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
