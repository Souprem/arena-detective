import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type RendererApi } from '../shared/ipc';

function subscribe<T>(channel: string, cb: (v: T) => void): () => void {
  const h = (_e: unknown, v: T) => cb(v);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.off(channel, h);
}

const api: RendererApi = {
  getStatus: () => ipcRenderer.invoke(IPC.getStatus),
  onStatus: (cb) => subscribe(IPC.status, cb),
  onLibrary: (cb) => subscribe(IPC.library, cb),
  onOpponent: (cb) => subscribe(IPC.opponent, cb),
  getSyncStatus: () => ipcRenderer.invoke(IPC.getSyncStatus),
  syncNow: () => ipcRenderer.invoke(IPC.syncNow),
  onSyncStatus: (cb) => subscribe(IPC.syncStatus, cb),
};

contextBridge.exposeInMainWorld('api', api);
