import { useState, type MouseEvent } from 'react';
import { cardArtUrl } from './CardPreview';

/** The archetype's key card as an art crop; an empty frame when there's none or it fails. */
export function KeyArt({
  card,
  big,
  className,
  title,
  onClick,
}: {
  card: string | null;
  big?: boolean;
  className?: string;
  title?: string;
  onClick?: (e: MouseEvent) => void;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <span className={`key-art ${big ? 'big' : ''} ${className ?? ''}`} title={title ?? card ?? undefined} onClick={onClick}>
      {card && !failed && <img src={cardArtUrl(card)} alt="" loading="lazy" onError={() => setFailed(true)} />}
    </span>
  );
}
