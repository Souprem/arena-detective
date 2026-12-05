import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { OverlayKind } from '../../../shared/ipc';
import './overlay.css';

/**
 * Panel chrome. Normal panels have a header with a collapse toggle. With `hoverExpand` the
 * panel is a one-line bar (`summary`) that opens while the mouse is over it.
 * The main process resizes the window to match (header height when collapsed).
 */
export function OverlayFrame({
  kind,
  title,
  info,
  summary,
  hoverExpand = false,
  children,
}: {
  kind: OverlayKind;
  title: string;
  info?: ReactNode;
  summary?: ReactNode;
  hoverExpand?: boolean;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(hoverExpand);
  const leaveTimer = useRef<number | undefined>(undefined);
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  /** Hover panels open only as tall as their content. */
  const needed = () => {
    const body = bodyRef.current;
    const head = rootRef.current?.querySelector('.ov-head') as HTMLElement | null;
    if (!hoverExpand || !body || !head) return undefined;
    const inner = [...body.children].reduce((h, el) => Math.max(h, (el as HTMLElement).offsetTop + (el as HTMLElement).offsetHeight), 0);
    return head.offsetHeight + inner + 12;
  };
  const set = (next: boolean) => {
    setCollapsed(next);
    window.api.setOverlayCollapsed(kind, next, next ? undefined : needed());
  };
  // Re-fit while open as the content changes (new cards seen, game 2 sideboard…).
  useEffect(() => {
    if (!hoverExpand || collapsed || !bodyRef.current) return;
    const ro = new ResizeObserver(() => window.api.setOverlayCollapsed(kind, false, needed()));
    for (const el of bodyRef.current.children) ro.observe(el);
    window.api.setOverlayCollapsed(kind, false, needed());
    return () => ro.disconnect();
  });
  // "Reset positions" in the app expands normal panels again.
  useEffect(() => window.api.onOverlayExpanded(() => !hoverExpand && setCollapsed(false)), [hoverExpand]);

  const hover = hoverExpand
    ? {
        onMouseEnter: () => {
          clearTimeout(leaveTimer.current);
          if (collapsed) set(false);
        },
        onMouseLeave: () => {
          clearTimeout(leaveTimer.current);
          leaveTimer.current = window.setTimeout(() => set(true), 250);
        },
      }
    : {};

  return (
    <div ref={rootRef} className={`ov ov-${kind} ${collapsed ? 'collapsed' : ''} ${hoverExpand ? 'hover-expand' : ''}`} {...hover}>
      <div className="ov-head" onDoubleClick={hoverExpand ? undefined : () => set(!collapsed)}>
        {summary ?? (
          <span className="label">
            {title}
            {info && <b>{info}</b>}
          </span>
        )}
        {hoverExpand ? (
          <span className="ov-caret">{collapsed ? '▾' : '▴'}</span>
        ) : (
          <button onClick={() => set(!collapsed)} title={collapsed ? 'Expand' : 'Collapse'}>{collapsed ? '+' : '–'}</button>
        )}
      </div>
      {!collapsed && <div className="ov-body" ref={bodyRef}>{children}</div>}
    </div>
  );
}
