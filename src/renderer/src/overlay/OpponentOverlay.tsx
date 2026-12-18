import { sortCards } from '../../../shared/cardTypes';
import type { OpponentView } from '../../../shared/ipc';
import { CardName } from '../ui/CardPreview';
import { pct } from '../ui/format';
import { useLive, useOverlayPrefs } from '../ui/hooks';
import { CardRow } from './LibraryOverlay';
import { OverlayFrame } from './OverlayFrame';

/**
 * Opponent panel: a one-line bar (best guess + odds); click it to open or minimize.
 * Under 90%: top 3 archetypes and 4 cards to watch for.
 * At 90%+: the best list's main deck by type (lands included), seen cards in orange; sideboard from game 2.
 * Between games (sideboarding) the panel opens with the archetype's common sideboard cards on top.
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
      {v && <span className="meta">{v.sideboarding ? 'SB' : `G${v.gameNumber}`}·{seen.size}</span>}
    </div>
  );

  return (
    <OverlayFrame kind="opponent" title="Opponent" summary={summary} startCollapsed fitContent autoOpen={!!v?.sideboardOptions}>
      {v?.sideboardOptions && <SideboardOptions o={v.sideboardOptions} seen={seen} />}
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

/** The locked list, drawn like my library panel: card rows in the Settings sort order (no headers), seen cards highlighted. */
function Confident({ v, seen }: { v: OpponentView; seen: Set<string> }) {
  const deck = v.locked!.deck;
  const { sort } = useOverlayPrefs();
  const total = (xs: Array<{ qty: number }>) => xs.reduce((n, c) => n + c.qty, 0);
  const rows = (cards: typeof deck.main) =>
    cards.map((c) => (
      <CardRow key={c.name} name={c.name} mana={c.mana} className={seen.has(c.name) ? 'hit' : ''}>
        <span className="q">{c.qty}</span>
      </CardRow>
    ));
  const side = sortCards(deck.side, sort);
  return (
    <div className="lib-list">
      {rows(sortCards(deck.main, sort))}
      {v.gameNumber >= 2 && side.length > 0 && (
        <>
          <div className="lib-sec"><span>Sideboard</span><span>{total(side)}</span></div>
          {rows(side)}
        </>
      )}
    </div>
  );
}

/** Sideboarding: what the opponent's archetype commonly boards in, across all its archived lists. */
function SideboardOptions({ o, seen }: { o: NonNullable<OpponentView['sideboardOptions']>; seen: Set<string> }) {
  return (
    <div className="ov-sec ov-sbopts">
      <div className="label">
        <span>Common sideboard</span>
        <span title={`Share of ${o.archetype} lists running the card · average copies`}>{o.lists} lists · copies</span>
      </div>
      {o.cards.length === 0 ? (
        <div className="ov-row out"><span className="n">No common sideboard cards</span></div>
      ) : (
        o.cards.map((c) => (
          <div className={`ov-row ${seen.has(c.name) ? 'hit' : ''}`} key={c.name}>
            <CardName className="n" name={c.name} />
            <span className="v">{pct(c.share)}% ×{c.avgCopies.toFixed(1)}</span>
          </div>
        ))
      )}
    </div>
  );
}
