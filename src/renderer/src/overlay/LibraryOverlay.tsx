import type { LibraryView } from '../../../shared/ipc';
import { Ticks } from '../ui/Cells';
import { pct } from '../ui/format';
import { useLive } from '../ui/hooks';
import { OverlayFrame } from './OverlayFrame';

export function LibraryOverlay() {
  const lib = useLive<LibraryView | null>(window.api.getLibrary, window.api.onLibrary);
  if (!lib) {
    return (
      <OverlayFrame kind="library" title="Library">
        <div className="ov-idle">Waiting for a game…</div>
      </OverlayFrame>
    );
  }
  const spells = lib.cards.filter((c) => !c.isLand);
  const lands = lib.cards.filter((c) => c.isLand);
  const topNext = Math.max(...lib.cards.map((c) => c.next));
  return (
    <OverlayFrame kind="library" title="Library" info={`${lib.librarySize} · G${lib.gameNumber}`}>
      <div className="land-line">
        <span>Land next <b>{pct(lib.land.next)}%</b></span>
        <span>in 2 <b>{pct(lib.land.within[1])}%</b></span>
        <span>{lib.land.remaining} left</span>
      </div>
      <Section title="Spells" cards={spells} topNext={topNext} />
      <Section title="Lands" cards={lands} topNext={topNext} />
      {lib.discrepancy !== 0 && <div className="muted" style={{ fontSize: 10 }}>Counts may be off by {Math.abs(lib.discrepancy)}</div>}
    </OverlayFrame>
  );
}

function Section({ title, cards, topNext }: { title: string; cards: LibraryView['cards']; topNext: number }) {
  if (!cards.length) return null;
  const n = cards.reduce((a, c) => a + c.remaining, 0);
  return (
    <div className="ov-sec">
      <div className="label"><span>{title}</span><span>{n}</span></div>
      {cards.map((c) => (
        <div className="ov-row" key={c.grpId}>
          <span className="n">{c.name}</span>
          <Ticks on={c.remaining} total={c.inDeck} />
          <span className={`v ${c.next === topNext ? 'top' : ''}`} style={{ width: 38, textAlign: 'right' }}>{pct(c.next, 1)}%</span>
        </div>
      ))}
    </div>
  );
}
