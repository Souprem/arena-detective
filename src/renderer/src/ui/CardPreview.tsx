import { useEffect, useState, type ReactNode } from 'react';
import type { OverlayKind } from '../../../shared/ipc';

/**
 * Hovering a <CardName> shows the card image next to it. One <CardPreviewHost> per window
 * renders the popup; names talk to it through a window event.
 */
type Hover = { name: string; rect: DOMRect } | null;
const EVENT = 'card-hover';
const emit = (h: Hover) => window.dispatchEvent(new CustomEvent<Hover>(EVENT, { detail: h }));

export const cardImageUrl = (name: string) => `card-img://card/${encodeURIComponent(name)}`;

export function CardName({ name, children, className }: { name: string; children?: ReactNode; className?: string }) {
  return (
    <span
      className={`card-name ${className ?? ''}`}
      onMouseEnter={(e) => emit({ name, rect: e.currentTarget.getBoundingClientRect() })}
      onMouseLeave={() => emit(null)}
    >
      {children ?? name}
    </span>
  );
}

/** Card images are 488×680; shown at half size (crisp on Retina), smaller in narrow windows. */
const RATIO = 680 / 488;

export function CardPreviewHost() {
  const [hover, setHover] = useState<Hover>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useHover(setHover);
  if (!hover || failed === hover.name) return null;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.min(244, vw - 16);
  const h = Math.round(w * RATIO);
  const r = hover.rect;
  // Beside the name if there's room, else over the list, aligned to the window edge.
  let left = r.right + 12;
  if (left + w > vw - 8) left = r.left - w - 12;
  if (left < 8) left = Math.max(8, Math.min(vw - w - 8, r.left));
  let top = r.top + r.height / 2 - h / 2;
  top = Math.max(8, Math.min(vh - h - 8, top));
  return (
    <img
      key={hover.name}
      className="card-preview"
      src={cardImageUrl(hover.name)}
      alt={hover.name}
      width={w}
      height={h}
      style={{ left, top }}
      onError={() => setFailed(hover.name)}
    />
  );
}

/** Shared hover debounce: a short delay so sweeping across a list doesn't flash every card. */
function useHover(onChange: (h: Hover) => void) {
  useEffect(() => {
    let t: number | undefined;
    const h = (e: Event) => {
      const d = (e as CustomEvent<Hover>).detail;
      clearTimeout(t);
      if (d) t = window.setTimeout(() => onChange(d), 120);
      else onChange(null);
    };
    window.addEventListener(EVENT, h);
    return () => (window.removeEventListener(EVENT, h), clearTimeout(t));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** In an overlay panel: hovered cards show in the preview window beside the panel, not on top of it. */
export function OverlayPreviewBridge({ kind }: { kind: OverlayKind }) {
  useHover((h) => window.api.previewCard(kind, h && { name: h.name, top: h.rect.top, height: h.rect.height }));
  useEffect(() => {
    const hide = () => window.api.previewCard(kind, null);
    document.addEventListener('mouseleave', hide);
    return () => document.removeEventListener('mouseleave', hide);
  }, [kind]);
  return null;
}

/** The preview window's content: one card image filling the window. */
export function PreviewWindow() {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => window.api.onPreviewCard(setName), []);
  if (!name) return null;
  return <img className="preview-window" key={name} src={cardImageUrl(name)} alt={name} onLoad={() => window.api.previewReady(name)} />;
}
