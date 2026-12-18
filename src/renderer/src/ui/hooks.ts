import { useEffect, useState } from 'react';
import { DEFAULT_OVERLAY_PREFS, type OverlayPrefs } from '../../../shared/ipc';

/** Loads data via `load`, reloading whenever deps change or the main process says data changed. */
export function useData<T>(load: () => Promise<T>, deps: unknown[] = []): T | null {
  const [data, setData] = useState<T | null>(null);
  useEffect(() => {
    let alive = true;
    const run = () => load().then((d) => alive && setData(d));
    run();
    const off = window.api.onDataChanged(run);
    return () => {
      alive = false;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return data;
}

/** Initial value via `get`, then live updates via `subscribe`. */
export function useLive<T>(get: () => Promise<T>, subscribe: (cb: (v: T) => void) => () => void): T | null {
  const [v, setV] = useState<T | null>(null);
  useEffect(() => {
    let alive = true;
    get().then((x) => alive && setV(x));
    const off = subscribe((x) => setV(x));
    return () => {
      alive = false;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return v;
}

/** Overlay display preferences (Settings page), live. */
export function useOverlayPrefs(): OverlayPrefs {
  return useLive<OverlayPrefs>(window.api.getOverlayPrefs, window.api.onOverlayPrefs) ?? DEFAULT_OVERLAY_PREFS;
}
