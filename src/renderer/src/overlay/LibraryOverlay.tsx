import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { byManaValue, groupByType } from '../../../shared/cardTypes';
import type { FlyoutKind, LibraryView } from '../../../shared/ipc';
import { cardArtUrl, FLYOUT_HOVER_EVENT } from '../ui/CardPreview';
import { pct } from '../ui/format';
import { useLive, useOverlayPrefs } from '../ui/hooks';
import { ManaCost, ManaSymbol, manaColors } from './ManaCost';
import { OverlayFrame } from './OverlayFrame';

const FLYOUT_HIDE_MS = 120;

export function LibraryOverlay() {
  // Which list is popped out beside the panel (one at a time): the row under the cursor.
  const [flyout, setFlyout] = useState<FlyoutKind | null>(null);
  useEffect(() => {
    let t: number | undefined;
    const h = (e: Event) => {
      const which = (e as CustomEvent<FlyoutKind | null>).detail;
      clearTimeout(t);
      // Open at once; close after a beat so crossing between the two rows doesn't flicker.
      if (which) setFlyout(which);
      else t = window.setTimeout(() => setFlyout(null), FLYOUT_HIDE_MS);
    };
    window.addEventListener(FLYOUT_HOVER_EVENT, h);
    return () => (window.removeEventListener(FLYOUT_HOVER_EVENT, h), clearTimeout(t));
  }, []);
  useEffect(() => {
    if (!flyout) window.api.setFlyout('library', null);
  }, [flyout]);
  const lib = useLive<LibraryView | null>(window.api.getLibrary, window.api.onLibrary);
  const { sort } = useOverlayPrefs();
  if (!lib) {
    return (
      <OverlayFrame kind="library" title="Library" fitContent>
        <div className="ov-idle">Waiting for a game…</div>
      </OverlayFrame>
    );
  }
  const sideCount = lib.side.reduce((a, c) => a + c.qty, 0);
  const sb = lib.sideboarding;
  const sbIn = sb?.in.reduce((a, c) => a + c.qty, 0) ?? 0;
  const sbOut = sb?.out.reduce((a, c) => a + c.qty, 0) ?? 0;
  return (
    <OverlayFrame kind="library" title="Library" fitContent info={`${lib.librarySize} left · G${lib.gameNumber}`}>
      {sort === 'cmc' ? (
        <>
          <Section cards={byManaValue(lib.cards.filter((c) => !c.isLand))} />
          {lib.cards.some((c) => c.isLand) && <LandRow cards={lib.cards} land={lib.land} open={flyout === 'lands'} />}
        </>
      ) : (
        groupByType(lib.cards).map((g) =>
          g.group === 'Lands' ? (
            <LandRow key={g.group} cards={lib.cards} land={lib.land} open={flyout === 'lands'} />
          ) : (
            <Section key={g.group} cards={g.cards} />
          ),
        )
      )}
      {(lib.side.length > 0 || sbIn + sbOut > 0) && (
        <FlyoutRow which="side" open={flyout === 'side'} title="Sideboard and changes from game 1">
          <span className="ic">▤</span>
          <span className="lbl">Sideboard</span>
          <span className="sub">
            {sbIn > 0 && <span className="sb-in">+{sbIn}</span>}
            {sbOut > 0 && <span className="sb-out">−{sbOut}</span>}
          </span>
          <span className="v">{sideCount}</span>
        </FlyoutRow>
      )}
      {lib.discrepancy !== 0 && <div className="lib-note">Counts may be off by {Math.abs(lib.discrepancy)}</div>}
    </OverlayFrame>
  );
}

/** A type section: header (omitted in the land flyout) then one row per card. */
export function Section({ title, cards }: { title?: string; cards: LibraryView['cards'] }) {
  const n = cards.reduce((a, c) => a + c.remaining, 0);
  return (
    <>
      {title && <div className="lib-sec"><span>{title}</span><span>{n}</span></div>}
      {cards.map((c) => (
        <CardRow
          key={c.grpId}
          name={c.name}
          mana={c.mana}
          className={c.remaining === 0 ? 'out' : ''}
          tag={c.sidedIn > 0 && <span className="sb-tag" title={`${c.sidedIn} boarded in`}>SB</span>}
        >
          <span className="q">{c.remaining}<s>/{c.inDeck}</s></span>
          <span className="p">{pct(c.next)}%</span>
        </CardRow>
      ))}
    </>
  );
}

/**
 * A summary row that pops its list out beside the panel while hovered (via the cursor bridge). While open it keeps the
 * flyout lined up with itself (sections above can change); this also runs on mount, so the
 * flyout comes back when the panel is reopened.
 */
function FlyoutRow({ which, open, title, className = '', children }: { which: FlyoutKind; open: boolean; title?: string; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (open && ref.current) window.api.setFlyout('library', { which, top: ref.current.getBoundingClientRect().top });
  });
  return (
    <div ref={ref} className={`lib-util pop ${className} ${open ? 'open' : ''}`} title={title} data-flyout={which}>
      {children}
      <span className="chev">▸</span>
    </div>
  );
}

/** One card: art thumbnail with a color edge, cost stacked over the name, optional tag, then the caller's numbers stacked. */
export function CardRow({ name, mana, className = '', tag, children }: { name: string; mana?: string[]; className?: string; tag?: ReactNode; children: ReactNode }) {
  const colors = manaColors(mana);
  const tint = colors.length > 1 ? 'var(--mt-M)' : `var(--mt-${colors || 'C'})`;
  return (
    // data-card: the overlay's cursor bridge shows this card's preview beside the panel.
    <div className={`lib-row ${className}`} data-card={name}>
      <div className="thumb" style={{ '--tint': tint, backgroundImage: `url("${cardArtUrl(name)}")` } as CSSProperties} />
      <span className="main">
        <ManaCost mana={mana} />
        <span className="name">{name}</span>
      </span>
      {tag}
      <span className="nums">{children}</span>
    </div>
  );
}

const COLOR_NAMES: Record<string, string> = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };

/**
 * Lands summary: each deck color's next-draw source odds, then lands left / in deck and any-land
 * odds. Hovering it pops the land list out beside the panel.
 */
function LandRow({ cards, land, open }: { cards: LibraryView['cards']; land: LibraryView['land']; open: boolean }) {
  const inDeck = cards.filter((c) => c.isLand).reduce((a, c) => a + c.inDeck, 0);
  const tip = [
    `Any land: ${pct(land.next)}% next, ${pct(land.within[1] ?? 0)}% within 2 draws (${land.remaining} left)`,
    ...land.colors.map((c) => `${COLOR_NAMES[c.color]} source: ${pct(c.next)}% next, ${pct(c.within[1] ?? 0)}% within 2 (${c.remaining} left)`),
  ].join('\n');
  return (
    <FlyoutRow which="lands" open={open} title={tip} className="land">
      <span className="ic">⛰</span>
      <span className="lbl">Land</span>
      <span className="sub">
        {land.colors.map((c) => (
          <span key={c.color}><ManaSymbol sym={c.color} />{pct(c.next)}%</span>
        ))}
      </span>
      <span className="v">{land.remaining}/{inDeck}<i>{pct(land.next)}%</i></span>
    </FlyoutRow>
  );
}
