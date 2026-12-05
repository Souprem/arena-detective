import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type LiveStatus, type RendererApi } from '../shared/ipc';

const api: RendererApi = {
  getStatus: () => ipcRenderer.invoke(IPC.getStatus),
  onStatus: (cb) => {
    const h = (_e: unknown, s: LiveStatus) => cb(s);
    ipcRenderer.on(IPC.status, h);
    return () => ipcRenderer.off(IPC.status, h);
  },
};

contextBridge.exposeInMainWorld('api', api);
