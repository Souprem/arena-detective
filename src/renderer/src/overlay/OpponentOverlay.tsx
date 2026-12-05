import { useState } from 'react';
import { groupByType } from '../../../shared/cardTypes';
import type { OpponentView } from '../../../shared/ipc';
import { CardName } from '../ui/CardPreview';
import { SideList } from '../ui/DeckList';
import { pct } from '../ui/format';
import { useLive } from '../ui/hooks';
import { OverlayFrame } from './OverlayFrame';

export function OpponentOverlay() {
  const v = useLive<OpponentView | null>(window.api.getOpponent, window.api.onOpponent);
  const [showOdds, setShowOdds] = useState(false);
  if (!v) {
    return (
      <OverlayFrame kind="opponent" title="Opponent">
        <div className="ov-idle">Waiting for a match…</div>
      </OverlayFrame>
    );
  }
  const a = v.analysis;
  const seen = new Set(v.seenByGame.flatMap((g) => g.cards.map((c) => c.name)));
  const seenCount = seen.size;
  if (v.locked && !showOdds) {
    return (
      <OverlayFrame kind="opponent" title="Opponent" info={`G${v.gameNumber} · ${seenCount} seen`}>
        <LockedDeck locked={v.locked} seen={seen} onOdds={() => setShowOdds(true)} />
      </OverlayFrame>
    );
  }
  return (
    <OverlayFrame kind="opponent" title="Opponent" info={`G${v.gameNumber} · ${seenCount} seen`}>
      {v.locked && (
        <button className="ov-toggle" onClick={() => setShowOdds(false)}>← {v.locked.archetype} decklist</button>
      )}
      {a.candidates === 0 ? (
        <div className="ov-idle">No {v.format === 'unknown' ? '' : v.format} lists in the archive yet. Sync from the app.</div>
      ) : (
        <div className="ov-split">
          <div className="ov-sec">
            <div className="label"><span>{a.priorOnly ? 'Meta' : 'Archetype'}</span></div>
            {a.archetypes.slice(0, a.unknownProbability > 0.05 ? 4 : 5).map((x, i) => {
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
          <div className="ov-sec">
            <div className="label"><span>Best lists</span></div>
            {a.lists.slice(0, 5).map((l) => (
              <div className="ov-row" key={l.id} title={`${l.eventName ?? ''} ${l.eventDate ?? ''} ${l.finish ?? ''}`}>
                <span className="n dim">{l.archetype}</span>
                <span className="v" style={{ color: 'var(--text-3)' }}>{l.seenTotal ? `${l.seenInList}/${l.seenTotal}` : l.finish ?? ''}</span>
                <span className="v">{pct(l.probability)}%</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {!a.priorOnly && a.likelyUnseen.length > 0 && (
        <div className="ov-sec">
          <div className="label"><span>Likely unseen</span><span>in lists · copies</span></div>
          {a.likelyUnseen.slice(0, 7).map((c) => (
            <div className="ov-row" key={c.name}>
              <CardName className="n" name={c.name} />
              <span className="v">{pct(c.probability)}% ×{c.avgCopies.toFixed(1)}</span>
            </div>
          ))}
        </div>
      )}

      {a.likelySideboard.length > 0 && (
        <div className="ov-sec">
          <div className="label"><span>Likely sideboard</span><span>G2–3</span></div>
          {a.likelySideboard.slice(0, 5).map((c) => (
            <div className="ov-row" key={c.name}>
              <CardName className="n" name={c.name} />
              <span className="v">{pct(c.probability)}% ×{c.avgCopies.toFixed(1)}</span>
            </div>
          ))}
        </div>
      )}

      {v.seenByGame.map((g) =>
        g.cards.length ? (
          <div className="ov-sec" key={g.gameNumber}>
            <div className="label"><span>Seen · game {g.gameNumber}</span><span>{g.cards.length}</span></div>
            <div className="seen">
              {g.cards.map((c) => (
                <CardName key={c.name} name={c.name}><i>T{c.turn}</i>{c.name}</CardName>
              ))}
            </div>
          </div>
        ) : null,
      )}
    </OverlayFrame>
  );
}

const BASICS = /^(Snow-Covered )?(Plains|Island|Swamp|Mountain|Forest|Wastes)$/;

/** Confident read: the best-fitting list's 75, with the cards they've shown in orange. */
function LockedDeck({ locked, seen, onOdds }: { locked: NonNullable<OpponentView['locked']>; seen: Set<string>; onOdds: () => void }) {
  const { deck } = locked;
  const inList = new Set([...deck.main, ...deck.side].map((c) => c.name));
  const extra = [...seen].filter((n) => !inList.has(n) && !BASICS.test(n));
  const total = (xs: Array<{ qty: number }>) => xs.reduce((n, c) => n + c.qty, 0);
  const rows = (xs: typeof deck.main) =>
    xs.map((c) => (
      <div key={c.name} className={`ov-row ${seen.has(c.name) ? 'hit' : ''}`}>
        <span className="q">{c.qty}</span>
        <CardName className="n" name={c.name} />
        <span className="v cmc">{c.group === 'Lands' ? '' : c.cmc}</span>
      </div>
    ));
  return (
    <>
      <div className="ov-sec">
        <div className="ov-row">
          <span className="n" style={{ fontWeight: 500 }}>{locked.archetype}</span>
          <span className="v top">{pct(locked.probability)}%</span>
        </div>
        <div className="seg"><i style={{ width: `${locked.probability * 100}%` }} /></div>
        <div className="ov-row">
          <span className="n dim small">{[deck.eventName, deck.finish, deck.eventDate].filter(Boolean).join(' · ')}</span>
          <button className="ov-link" onClick={onOdds}>odds</button>
        </div>
      </div>
      {groupByType(deck.main).map((g) => (
        <div className="ov-sec" key={g.group}>
          <div className="label"><span>{g.group}</span><span>{total(g.cards)}</span></div>
          {rows(g.cards)}
        </div>
      ))}
      {deck.side.length > 0 && (
        <div className="ov-sec">
          <div className="label"><span>Sideboard</span><span>{total(deck.side)}</span></div>
          <SideList cards={deck.side} highlight={seen} className="ov-side" />
        </div>
      )}
      {extra.length > 0 && (
        <div className="ov-sec">
          <div className="label"><span>Seen, not in list</span></div>
          <div className="seen">{extra.map((n) => <CardName key={n} name={n} />)}</div>
        </div>
      )}
    </>
  );
}
