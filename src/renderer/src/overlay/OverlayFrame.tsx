import { useEffect, useState, type ReactNode } from 'react';
import type { OverlayKind } from '../../../shared/ipc';
import './overlay.css';

/** Draggable header with a collapse toggle; the window resizes itself to the header when collapsed. */
export function OverlayFrame({ kind, title, info, children }: { kind: OverlayKind; title: string; info?: ReactNode; children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  // "Reset positions" in the app expands the panels again.
  useEffect(() => window.api.onOverlayExpanded(() => setCollapsed(false)), []);
  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    window.api.setOverlayCollapsed(kind, next);
  };
  return (
    <div className={`ov ov-${kind} ${collapsed ? 'collapsed' : ''}`}>
      <div className="ov-head" onDoubleClick={toggle}>
        <span className="label">
          {title}
          {info && <b>{info}</b>}
        </span>
        <button onClick={toggle} title={collapsed ? 'Expand' : 'Collapse'}>{collapsed ? '+' : '–'}</button>
      </div>
      {!collapsed && <div className="ov-body">{children}</div>}
    </div>
  );
}
