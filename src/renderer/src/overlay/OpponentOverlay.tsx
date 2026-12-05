import { groupByType } from '../../../shared/cardTypes';
import type { OpponentView } from '../../../shared/ipc';
import { CardName } from '../ui/CardPreview';
import { SideList } from '../ui/DeckList';
import { pct } from '../ui/format';
import { useLive } from '../ui/hooks';
import { OverlayFrame } from './OverlayFrame';

/**
 * Opponent panel: a one-line bar (best guess + odds); click it to open or minimize.
 * Under 90%: top 3 archetypes and 4 cards to watch for.
 * At 90%+: the best list's spells by type, seen cards in orange; sideboard from game 2.
 */
export function OpponentOverlay() {
  const v = useLive<OpponentView | null>(window.api.getOpponent, window.api.onOpponent);
  const seen = new Set(v?.seenByGame.flatMap((g) => g.cards.map((c) => c.name)) ?? []);
  const top = v?.analysis.archetypes[0];
  const confident = !!v?.locked;
  // The cards seen so far fit no archived list better than chance.
  const unknown = !!v && !!top && v.analysis.unknownProbability > top.probability;

  const summary = (
    <div className="ov-sum">
      {!v ? (
        <span className="arch guess">Waiting for a match…</span>
      ) : v.analysis.candidates === 0 ? (
        <span className="arch guess">No lists, sync in app</span>
      ) : v.analysis.priorOnly || !top ? (
        <span className="arch guess">Reading their deck…</span>
      ) : unknown ? (
        <>
          <span className="arch guess">Unknown list</span>
          <span className="pct guess">{pct(v.analysis.unknownProbability)}%</span>
        </>
      ) : (
        <>
          <span className={`arch ${confident ? '' : 'guess'}`}>{confident ? v.locked!.archetype : `${top.archetype}?`}</span>
          <span className={`pct ${confident ? '' : 'guess'}`}>{pct(confident ? v.locked!.probability : top.probability)}%</span>
        </>
      )}
      {v && <span className="meta">G{v.gameNumber}·{seen.size}</span>}
    </div>
  );

  return (
    <OverlayFrame kind="opponent" title="Opponent" summary={summary} startCollapsed fitContent>
      {!v ? (
        <div className="ov-idle">Waiting for a match…</div>
      ) : v.locked ? (
        <Confident v={v} seen={seen} />
      ) : (
        <Guessing v={v} />
      )}
    </OverlayFrame>
  );
}

function Guessing({ v }: { v: OpponentView }) {
  const a = v.analysis;
  if (a.candidates === 0) return <div className="ov-idle">No {v.format === 'unknown' ? '' : v.format} lists in the archive yet. Sync from the app.</div>;
  return (
    <>
      <div className="ov-sec">
        <div className="label"><span>{a.priorOnly ? 'Meta' : 'Archetype'}</span></div>
        {a.archetypes.slice(0, 3).map((x, i) => {
          const lead = i === 0 && !a.priorOnly && x.probability > a.unknownProbability;
          return (
            <div key={x.archetype}>
              <div className="ov-row">
                <span className="n">{x.archetype}</span>
                <span className={`v ${lead ? 'top' : ''}`}>{pct(x.probability)}%</span>
              </div>
              {lead && <div className="seg"><i style={{ width: `${x.probability * 100}%` }} /></div>}
            </div>
          );
        })}
        {a.unknownProbability > 0.05 && (
          <div className="ov-row out" title="No archived list explains the cards seen so far">
            <span className="n">Not in archive</span>
            <span className="v">{pct(a.unknownProbability)}%</span>
          </div>
        )}
      </div>
      {v.watchFor.length > 0 && a.unknownProbability < 0.5 && (
        <div className="ov-sec">
          <div className="label"><span>Watch for</span><span>lists · copies</span></div>
          {v.watchFor.map((c) => (
            <div className="ov-row" key={c.name}>
              <CardName className="n" name={c.name} />
              <span className="v">{pct(c.probability)}% ×{c.avgCopies.toFixed(1)}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function Confident({ v, seen }: { v: OpponentView; seen: Set<string> }) {
  const deck = v.locked!.deck;
  const spells = deck.main.filter((c) => c.group !== 'Lands');
  const lands = deck.main.filter((c) => c.group === 'Lands').reduce((n, c) => n + c.qty, 0);
  const total = (xs: Array<{ qty: number }>) => xs.reduce((n, c) => n + c.qty, 0);
  return (
    <>
      {groupByType(spells).map((g) => (
        <div className="ov-sec" key={g.group}>
          <div className="label"><span>{g.group}</span><span>{total(g.cards)}</span></div>
          {g.cards.map((c) => (
            <div key={c.name} className={`ov-row ${seen.has(c.name) ? 'hit' : ''}`}>
              <span className="q">{c.qty}</span>
              <CardName className="n" name={c.name} />
              <span className="v cmc">{c.cmc}</span>
            </div>
          ))}
        </div>
      ))}
      <div className="muted small">+ {lands} lands</div>
      {v.gameNumber >= 2 && deck.side.length > 0 && (
        <div className="ov-sec">
          <div className="label"><span>Sideboard</span><span>{total(deck.side)}</span></div>
          <SideList cards={deck.side} highlight={seen} className="ov-side" />
        </div>
      )}
    </>
  );
}
