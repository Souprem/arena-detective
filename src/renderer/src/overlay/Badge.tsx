import type { OverlayState } from '../../../shared/ipc';
import { useLive } from '../ui/hooks';
import './overlay.css';

/** Small tab on the screen edge: shows the overlay is running. Drag to move it; clicks never leave Arena. */
export function Badge() {
  const s = useLive<OverlayState>(window.api.getOverlayState, window.api.onOverlayState);
  const title = 'Arena Detective · running — drag to move';
  const docked = s?.badgeDocked ?? true;

  // Drag (past a few px) to move; a plain click does nothing, so Arena keeps focus.
  const onDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const start = { x: e.screenX, y: e.screenY, wx: window.screenX, wy: window.screenY };
    let dragging = false;
    let frame = 0;
    const move = (ev: PointerEvent) => {
      const dx = ev.screenX - start.x;
      const dy = ev.screenY - start.y;
      if (!dragging && Math.hypot(dx, dy) < 4) return;
      if (!dragging) {
        dragging = true;
        document.body.classList.add('dragging');
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => window.api.moveBadge({ x: start.wx + dx, y: start.wy + dy }));
    };
    const end = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('lostpointercapture', end);
      document.body.classList.remove('dragging');
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('lostpointercapture', end);
  };

  return (
    <button className={`edge-badge ${s?.inMatch ? 'live' : ''} ${docked ? '' : 'floating'}`} title={title} onPointerDown={onDown}>
      <span className="brand-mark" />
    </button>
  );
}
