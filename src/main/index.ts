import { join } from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import { openDb } from '../core/db/db';
import { Store } from '../core/db/store';
import { IPC } from '../shared/ipc';
import { Pipeline } from './pipeline';

let mainWindow: BrowserWindow | null = null;
const dbPath = process.env.ARENA_DETECTIVE_DB ?? join(app.getPath('userData'), 'arena-detective.db');
const store = new Store(openDb(dbPath));
const pipeline = new Pipeline(store);

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    title: 'Arena Detective',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      contextIsolation: true,
      sandbox: false,
    },
  });
  if (process.env.ELECTRON_RENDERER_URL) mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  else mainWindow.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  mainWindow.on('closed', () => (mainWindow = null));
}

app.whenReady().then(async () => {
  ipcMain.handle(IPC.getStatus, () => pipeline.status());
  pipeline.onEvent((e) => {
    if (e.kind === 'matchStarted' || e.kind === 'gameStarted' || e.kind === 'gameEnded' || e.kind === 'matchEnded') {
      mainWindow?.webContents.send(IPC.status, pipeline.status());
    }
  });
  createMainWindow();
  await pipeline.start();
  if (process.env.ARENA_DETECTIVE_SMOKE) {
    // Headless-ish smoke check used during development: print status and exit.
    console.log('SMOKE', JSON.stringify(pipeline.status()));
    const { n } = store.db.prepare('SELECT COUNT(*) AS n FROM matches').get() as { n: number };
    console.log('SMOKE db', dbPath, 'matches stored:', n);
    const title = await mainWindow?.webContents.executeJavaScript('document.querySelector("h1")?.textContent');
    console.log('SMOKE renderer', title);
    app.quit();
    return;
  }
  mainWindow?.webContents.send(IPC.status, pipeline.status());

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => pipeline.stop());
