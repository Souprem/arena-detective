import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { OverlayKind } from '../../../shared/ipc';

/**
 * Hovering a <CardName> shows the card image next to it. One <CardPreviewHost> per window
 * renders the popup; names talk to it through a window event.
 */
type Hover = { name: string; rect: DOMRect } | null;
const EVENT = 'card-hover';
const emit = (h: Hover) => window.dispatchEvent(new CustomEvent<Hover>(EVENT, { detail: h }));

export const cardImageUrl = (name: string) => `card-img://card/${encodeURIComponent(name)}`;
/** Just the card's art (Scryfall art crop), for list thumbnails. */
export const cardArtUrl = (name: string) => `card-img://art/${encodeURIComponent(name)}`;

/** In overlay panels hover comes from the main process's cursor polling, not DOM mouse events. */
let cursorDriven = false;

export function CardName({ name, children, className, style }: { name: string; children?: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <span
      style={style}
      className={`card-name ${className ?? ''}`}
      data-card={name}
      onMouseEnter={(e) => !cursorDriven && emit({ name, rect: e.currentTarget.getBoundingClientRect() })}
      onMouseLeave={() => !cursorDriven && emit(null)}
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

/**
 * Shared hover timing: show almost immediately (a tiny delay skips cards the mouse merely
 * sweeps over), and delay hiding briefly so moving from one card to the next swaps the image
 * instead of hiding and re-showing it.
 */
const SHOW_DELAY_MS = 30;
const HIDE_DELAY_MS = 90;
function useHover(onChange: (h: Hover) => void) {
  useEffect(() => {
    let t: number | undefined;
    const h = (e: Event) => {
      const d = (e as CustomEvent<Hover>).detail;
      clearTimeout(t);
      t = window.setTimeout(() => onChange(d), d ? SHOW_DELAY_MS : HIDE_DELAY_MS);
    };
    window.addEventListener(EVENT, h);
    return () => (window.removeEventListener(EVENT, h), clearTimeout(t));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** Fired by the cursor bridge with the hovered `[data-flyout]` row's kind, or null. */
export const FLYOUT_HOVER_EVENT = 'overlay-flyout-hover';

/** In an overlay panel: hovered cards show in the preview window beside the panel, not on top of it. */
export function OverlayPreviewBridge({ kind }: { kind: OverlayKind }) {
  useHover((h) => window.api.previewCard(kind, h && { name: h.name, top: h.rect.top, height: h.rect.height }));
  useEffect(() => {
    cursorDriven = true;
    let current: Element | null = null;
    let headHot: Element | null = null;
    let fly: string | null = null;
    return window.api.onOverlayCursor((p) => {
      const el = p ? document.elementFromPoint(p.x, p.y) : null;
      // Header hover highlight (CSS :hover isn't reliable either).
      const head = el?.closest('.ov-head') ?? null;
      if (head !== headHot) {
        headHot?.classList.remove('hot');
        head?.classList.add('hot');
        headHot = head;
      }
      // Resize handles: show a two-way arrow at the cursor (the system cursor can't change
      // while another app is frontmost).
      const arrow = document.querySelector('.rz-arrow') as HTMLElement | null;
      const handle = el?.closest('.rz') ?? null;
      if (arrow) {
        const dragging = document.body.classList.contains('resizing');
        const edge = handle?.getAttribute('data-edge') ?? (dragging ? arrow.dataset.edge : null);
        if (edge && p) {
          arrow.dataset.edge = edge;
          arrow.textContent = edge === 'x' ? '⇔' : '⇕';
          arrow.style.left = `${p.x}px`;
          arrow.style.top = `${p.y}px`;
          arrow.classList.add('on');
        } else arrow.classList.remove('on');
      }
      // Rows that pop a list out beside the panel open while hovered.
      const nextFly = el?.closest('[data-flyout]')?.getAttribute('data-flyout') ?? null;
      if (nextFly !== fly) {
        fly = nextFly;
        window.dispatchEvent(new CustomEvent(FLYOUT_HOVER_EVENT, { detail: fly }));
      }
      const card = el?.closest('[data-card]') ?? null;
      if (card === current) return;
      current?.classList.remove('hot');
      card?.classList.add('hot');
      current = card;
      emit(card ? { name: card.getAttribute('data-card')!, rect: card.getBoundingClientRect() } : null);
    });
  }, [kind]);
  return null;
}

/** The preview window's content: one card image filling the window. */
export function PreviewWindow() {
  // `shown` stays on screen until the next card's image has decoded, then swaps in one frame.
  const [shown, setShown] = useState<string | null>(null);
  useEffect(
    () =>
      window.api.onPreviewCard((name) => {
        if (!name) return;
        const img = new Image();
        img.src = cardImageUrl(name);
        img
          .decode()
          .then(() => {
            // Commit the new image now and tell the main process to show the window. No
            // requestAnimationFrame here: frames don't run while this window is hidden.
            flushSync(() => setShown(name));
            window.api.previewReady(name);
          })
          .catch(() => {});
      }),
    [],
  );
  if (!shown) return null;
  return <img className="preview-window" src={cardImageUrl(shown)} alt={shown} />;
}
