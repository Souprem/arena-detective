import { useLayoutEffect, useRef } from 'react';
import { sortCards } from '../../../shared/cardTypes';
import type { FlyoutKind, LibraryView } from '../../../shared/ipc';
import { useLive, useOverlayPrefs } from '../ui/hooks';
import { CardRow, Section } from './LibraryOverlay';

/**
 * A list popped out beside the library panel (its own click-through window, one per list): the
 * lands, or the sideboard with this game's changes from game 1. It stays rendered while hidden
 * and keeps reporting its height, so the main process can show it the moment its row is hovered.
 */
export function Flyout({ which }: { which: FlyoutKind }) {
  const lib = useLive<LibraryView | null>(window.api.getLibrary, window.api.onLibrary);
  const ref = useRef<HTMLDivElement>(null);
  // After every render: a hidden window may not run ResizeObserver, but layout effects still run
  // and offsetHeight forces layout, so the height is current before the window is shown.
  useLayoutEffect(() => {
    if (ref.current) window.api.flyoutHeight(which, ref.current.offsetHeight);
  });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => window.api.flyoutHeight(which, el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [which, lib === null]);
  if (!lib) return null;
  return (
    <div ref={ref} className="ov ov-library lib-fly">
      {which === 'lands' ? <Lands lib={lib} /> : <Sideboard lib={lib} />}
    </div>
  );
}

function Lands({ lib }: { lib: LibraryView }) {
  const lands = lib.cards.filter((c) => c.isLand).sort((a, b) => b.remaining - a.remaining || a.name.localeCompare(b.name));
  return (
    <>
      <div className="lib-sec"><span>Lands</span><span>{lib.land.remaining}</span></div>
      <Section cards={lands} />
    </>
  );
}

function Sideboard({ lib }: { lib: LibraryView }) {
  const { sort } = useOverlayPrefs();
  const sb = lib.sideboarding;
  const changed = sb && (sb.in.length > 0 || sb.out.length > 0);
  return (
    <>
      {changed && (
        <>
          <div className="lib-sec"><span>Changes vs G1</span></div>
          <div className="sb-diff">
            {sb.in.map((c) => <span key={'+' + c.name} className="in">+{c.qty} {c.name}</span>)}
            {sb.out.map((c) => <span key={'-' + c.name} className="out">−{c.qty} {c.name}</span>)}
          </div>
        </>
      )}
      <div className="lib-sec"><span>Sideboard</span><span>{lib.side.reduce((a, c) => a + c.qty, 0)}</span></div>
      {sortCards(lib.side, sort).map((c) => (
        <CardRow key={c.grpId} name={c.name} mana={c.mana}>
          <span className="q">{c.qty}</span>
        </CardRow>
      ))}
    </>
  );
}
