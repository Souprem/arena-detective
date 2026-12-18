import { useEffect, useState, type ReactNode } from 'react';

/** Below this width the list/detail pages stack, so the detail opens as a sheet instead. Matches app.css. */
const NARROW = '(max-width: 1180px)';

export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches);
  useEffect(() => {
    const mq = window.matchMedia(NARROW);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

/**
 * The detail side of a list/detail page. Wide windows: rendered in place, always shown.
 * Narrow windows: only while `open`, as a sheet over the page (Esc, backdrop or ✕ closes it).
 */
export function DetailSheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const narrow = useNarrow();
  useEffect(() => {
    if (!narrow || !open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [narrow, open, onClose]);

  if (!narrow) return <>{children}</>;
  if (!open) return null;
  return (
    <div className="sheet-root">
      <div className="sheet-backdrop" onClick={onClose} />
      <div className="sheet" role="dialog">
        <div className="sheet-bar">
          <button className="sheet-close mono" onClick={onClose} title="Close (Esc)">✕</button>
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}
