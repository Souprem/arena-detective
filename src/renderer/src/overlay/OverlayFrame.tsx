import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { OverlayKind } from '../../../shared/ipc';
import './overlay.css';

/**
 * Panel chrome: clicking the header bar opens or minimizes the panel to that bar. `summary`
 * replaces the title in the bar; `startCollapsed` opens it as a bar; `fitContent` makes the
 * open panel only as tall as its content; `autoOpen` opens it while true and minimizes it again
 * afterwards (unless the user toggled it meanwhile). The main process resizes the window to match.
 */
export function OverlayFrame({
  kind,
  title,
  info,
  summary,
  startCollapsed = false,
  fitContent = false,
  autoOpen = false,
  children,
}: {
  kind: OverlayKind;
  title: string;
  info?: ReactNode;
  summary?: ReactNode;
  startCollapsed?: boolean;
  fitContent?: boolean;
  autoOpen?: boolean;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(startCollapsed);
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const needed = () => {
    const body = bodyRef.current;
    const head = rootRef.current?.querySelector('.ov-head') as HTMLElement | null;
    if (!fitContent || !body || !head) return undefined;
    const inner = [...body.children].reduce((h, el) => Math.max(h, (el as HTMLElement).offsetTop + (el as HTMLElement).offsetHeight), 0);
    return head.offsetHeight + inner + 12;
  };
  const set = (next: boolean) => {
    setCollapsed(next);
    window.api.setOverlayCollapsed(kind, next, next ? undefined : needed());
  };
  // Re-fit while open as the content changes (new cards seen, game 2 sideboard…).
  useEffect(() => {
    if (!fitContent || collapsed || !bodyRef.current) return;
    const ro = new ResizeObserver(() => window.api.setOverlayCollapsed(kind, false, needed()));
    for (const el of bodyRef.current.children) ro.observe(el);
    window.api.setOverlayCollapsed(kind, false, needed());
    return () => ro.disconnect();
  });
  // Auto-open (e.g. sideboarding); minimize again afterwards if it was us that opened it.
  const autoOpened = useRef(false);
  useEffect(() => {
    if (autoOpen && collapsed) {
      autoOpened.current = true;
      set(false);
    } else if (!autoOpen && autoOpened.current) {
      autoOpened.current = false;
      if (!collapsed) set(true);
    }
  }, [autoOpen]);
  // "Reset positions" in the app puts panels back in their starting state.
  useEffect(() => window.api.onOverlayExpanded(() => setCollapsed(startCollapsed)), [startCollapsed]);
  const docked = useDocked(kind);

  // Header: a click opens/minimizes; a vertical drag (past a few px) moves the panel up or down.
  // Panels stay pinned to their screen edge, so horizontal motion is ignored.
  const onHeadDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const start = { x: e.screenX, y: e.screenY, wx: window.screenX, wy: window.screenY };
    let dragging = false;
    let frame = 0;
    const move = (ev: PointerEvent) => {
      const dy = ev.screenY - start.y;
      if (!dragging && Math.abs(dy) < 4) return;
      if (!dragging) {
        dragging = true;
        document.body.classList.add('dragging');
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => window.api.moveOverlay(kind, { x: start.wx, y: start.wy + dy }));
    };
    const end = (ev: Event) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('lostpointercapture', end);
      document.body.classList.remove('dragging');
      if (!dragging && ev.type === 'pointerup') {
        autoOpened.current = false;
        set(!collapsed);
      }
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('lostpointercapture', end);
  };

  return (
    <div ref={rootRef} className={`ov ov-${kind} ${collapsed ? 'collapsed' : ''} ${docked ? 'docked' : ''}`}>
      <div className="ov-head" onPointerDown={onHeadDown} title={collapsed ? 'Click to open · drag up/down to move' : 'Click to minimize · drag up/down to move'}>
        {summary ?? (
          <span className="label">
            {title}
            {info && <b>{info}</b>}
          </span>
        )}
        <span className="ov-caret">{collapsed ? '▾' : '▴'}</span>
      </div>
      {!collapsed && <div className="ov-body" ref={bodyRef}>{children}</div>}
      <ResizeHandle kind={kind} edge="x" />
      {!collapsed && <ResizeHandle kind={kind} edge="y" />}
      <div className="rz-arrow" />
    </div>
  );
}

/** Whether the panel sits flush against its anchor edge (library: left, opponent: right). */
function useDocked(kind: OverlayKind): boolean {
  const check = () => {
    const s = window.screen as Screen & { availLeft?: number };
    const left = s.availLeft ?? 0;
    return kind === 'library' ? window.screenX <= left + 1 : window.screenX + window.innerWidth >= left + s.availWidth - 1;
  };
  const [docked, setDocked] = useState(true);
  useEffect(() => {
    const t = setInterval(() => setDocked(check()), 250);
    return () => clearInterval(t);
  }, [kind]);
  return docked;
}

/**
 * Drag handle on the panel's inner edge (x: width) or bottom (y: height). The main process
 * keeps the panel flush with its screen edge, so the library grows rightward and the
 * opponent panel leftward. The arrow indicator is driven by the cursor bridge.
 */
function ResizeHandle({ kind, edge }: { kind: OverlayKind; edge: 'x' | 'y' }) {
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
    const start = { x: e.screenX, y: e.screenY, w: window.innerWidth, h: window.innerHeight };
    let frame = 0;
    const move = (ev: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const dx = ev.screenX - start.x;
        const dy = ev.screenY - start.y;
        window.api.resizeOverlay(
          kind,
          edge === 'x' ? { width: start.w + (kind === 'library' ? dx : -dx) } : { height: start.h + dy },
        );
      });
    };
    const end = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('lostpointercapture', end);
      document.body.classList.remove('resizing');
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('lostpointercapture', end);
  };
  return <div className={`rz rz-${edge}`} data-edge={edge} onPointerDown={onPointerDown} onClick={(e) => e.stopPropagation()} />;
}
