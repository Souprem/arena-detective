import type { OverlayState } from '../../../shared/ipc';
import { useLive } from '../ui/hooks';
import './overlay.css';

/** Small tab on the screen edge: shows the overlay is running; click to open the app. */
export function Badge() {
  const s = useLive<OverlayState>(window.api.getOverlayState, window.api.onOverlayState);
  const title = s?.inMatch ? 'Arena Detective · tracking this match — click to open' : 'Arena Detective · running — click to open';
  return (
    <button className={`edge-badge ${s?.inMatch ? 'live' : ''}`} title={title} onClick={() => window.api.showApp()}>
      <span className="brand-mark" />
    </button>
  );
}
