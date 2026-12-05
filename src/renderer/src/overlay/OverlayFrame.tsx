import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { OverlayKind } from '../../../shared/ipc';
import './overlay.css';

/**
 * Panel chrome: clicking the header bar opens or minimizes the panel to that bar. `summary`
 * replaces the title in the bar; `startCollapsed` opens it as a bar; `fitContent` makes the
 * open panel only as tall as its content. The main process resizes the window to match.
 */
export function OverlayFrame({
  kind,
  title,
  info,
  summary,
  startCollapsed = false,
  fitContent = false,
  children,
}: {
  kind: OverlayKind;
  title: string;
  info?: ReactNode;
  summary?: ReactNode;
  startCollapsed?: boolean;
  fitContent?: boolean;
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
  // "Reset positions" in the app puts panels back in their starting state.
  useEffect(() => window.api.onOverlayExpanded(() => setCollapsed(startCollapsed)), [startCollapsed]);

  return (
    <div ref={rootRef} className={`ov ov-${kind} ${collapsed ? 'collapsed' : ''}`}>
      <div className="ov-head" onClick={() => set(!collapsed)} title={collapsed ? 'Open' : 'Minimize'}>
        {summary ?? (
          <span className="label">
            {title}
            {info && <b>{info}</b>}
          </span>
        )}
        <span className="ov-caret">{collapsed ? '▾' : '▴'}</span>
      </div>
      {!collapsed && <div className="ov-body" ref={bodyRef}>{children}</div>}
    </div>
  );
}
