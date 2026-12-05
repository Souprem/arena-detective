import { groupByType } from '../../../shared/cardTypes';
import type { LibraryView } from '../../../shared/ipc';
import { CardName } from '../ui/CardPreview';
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
  const topNext = Math.max(0, ...lib.cards.filter((c) => !c.isLand).map((c) => c.next));
  return (
    <OverlayFrame kind="library" title="Library" info={`${lib.librarySize} left · Land ${pct(lib.land.next)}% · G${lib.gameNumber}`}>
      <div className="land-line">
        <span>Land next <b>{pct(lib.land.next)}%</b></span>
        <span>in 2 <b>{pct(lib.land.within[1])}%</b></span>
        <span>{lib.land.remaining} left</span>
      </div>
      {lib.sideboarding && (lib.sideboarding.in.length > 0 || lib.sideboarding.out.length > 0) && (
        <div className="ov-sec">
          <div className="label"><span>Sideboarded vs G1</span></div>
          <div className="sb-diff">
            {lib.sideboarding.in.map((c) => <span key={'+' + c.name} className="in">+{c.qty} {c.name}</span>)}
            {lib.sideboarding.out.map((c) => <span key={'-' + c.name} className="out">−{c.qty} {c.name}</span>)}
          </div>
        </div>
      )}
      {groupByType(lib.cards.filter((c) => !c.isLand)).map((g) => (
        <Section key={g.group} title={g.group} cards={g.cards} topNext={topNext} />
      ))}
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
          <CardName className="n" name={c.name} />
          {c.sidedIn > 0 && <span className="sb-tag" title={`${c.sidedIn} boarded in`}>SB</span>}
          <Ticks on={c.remaining} total={c.inDeck} />
          <span className={`v ${c.next === topNext ? 'top' : ''}`} style={{ width: 38, textAlign: 'right' }}>{pct(c.next, 1)}%</span>
        </div>
      ))}
    </div>
  );
}
