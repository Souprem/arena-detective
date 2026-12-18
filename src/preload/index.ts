import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type RendererApi } from '../shared/ipc';

function subscribe<T>(channel: string, cb: (v: T) => void): () => void {
  const h = (_e: unknown, v: T) => cb(v);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.off(channel, h);
}

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

const api: RendererApi = {
  getStatus: () => invoke(IPC.getStatus),
  onStatus: (cb) => subscribe(IPC.status, cb),
  onDataChanged: (cb) => subscribe(IPC.dataChanged, cb),
  getOverview: (f) => invoke(IPC.getOverview, f),
  getMatches: (f) => invoke(IPC.getMatches, f),
  getDeckList: (id) => invoke(IPC.getDeckList, id),
  setArchetypeOverride: (deckId, a) => invoke(IPC.setArchetypeOverride, deckId, a),
  getMeta: (q) => invoke(IPC.getMeta, q),
  getMetaArchetype: (q, a) => invoke(IPC.getMetaArchetype, q, a),
  getMetaEvents: (q) => invoke(IPC.getMetaEvents, q),
  getOpponentDetail: (id) => invoke(IPC.getOpponentDetail, id),
  getArchiveDeck: (id) => invoke(IPC.getArchiveDeck, id),
  getReplay: (id) => invoke(IPC.getReplay, id),
  openExternal: (url) => invoke(IPC.openExternal, url),
  getSyncStatus: () => invoke(IPC.getSyncStatus),
  syncNow: (opts) => invoke(IPC.syncNow, opts),
  setArchiveServer: (url) => invoke(IPC.setArchiveServer, url),
  onSyncStatus: (cb) => subscribe(IPC.syncStatus, cb),
  getLibrary: () => invoke(IPC.getLibrary),
  getOpponent: () => invoke(IPC.getOpponent),
  onLibrary: (cb) => subscribe(IPC.library, cb),
  onOpponent: (cb) => subscribe(IPC.opponent, cb),
  getOverlayMode: () => invoke(IPC.getOverlayMode),
  setOverlayMode: (m) => invoke(IPC.setOverlayMode, m),
  onOverlayMode: (cb) => subscribe(IPC.overlayMode, cb),
  getOverlayPrefs: () => invoke(IPC.getOverlayPrefs),
  setOverlayPrefs: (p) => invoke(IPC.setOverlayPrefs, p),
  onOverlayPrefs: (cb) => subscribe(IPC.overlayPrefs, cb),
  setOverlayCollapsed: (k, c, h) => invoke(IPC.setOverlayCollapsed, k, c, h),
  resetOverlayPositions: () => invoke(IPC.resetOverlayPositions),
  resizeOverlay: (k, size) => invoke(IPC.resizeOverlay, k, size),
  moveOverlay: (k, pos) => invoke(IPC.moveOverlay, k, pos),
  moveBadge: (pos) => invoke(IPC.moveBadge, pos),
  onOverlayExpanded: (cb) => subscribe(IPC.overlayExpanded, cb),
  getOverlayState: () => invoke(IPC.getOverlayState),
  onOverlayState: (cb) => subscribe(IPC.overlayState, cb),
  previewCard: (k, h) => invoke(IPC.previewCard, k, h),
  onPreviewCard: (cb) => subscribe(IPC.previewPush, cb),
  onOverlayCursor: (cb) => subscribe(IPC.overlayCursor, cb),
  previewReady: (name) => invoke(IPC.previewReady, name),
  setFlyout: (k, f) => invoke(IPC.setFlyout, k, f),
  flyoutHeight: (w, h) => invoke(IPC.flyoutHeight, w, h),
};

contextBridge.exposeInMainWorld('api', api);
