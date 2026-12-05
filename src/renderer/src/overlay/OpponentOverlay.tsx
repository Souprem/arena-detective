import type { OpponentView } from '../../../shared/ipc';
import { pct } from '../ui/format';
import { useLive } from '../ui/hooks';
import { OverlayFrame } from './OverlayFrame';

export function OpponentOverlay() {
  const v = useLive<OpponentView | null>(window.api.getOpponent, window.api.onOpponent);
  if (!v) {
    return (
      <OverlayFrame kind="opponent" title="Opponent">
        <div className="ov-idle">Waiting for a match…</div>
      </OverlayFrame>
    );
  }
  const a = v.analysis;
  const seenCount = new Set(v.seenByGame.flatMap((g) => g.cards.map((c) => c.name))).size;
  return (
    <OverlayFrame kind="opponent" title="Opponent" info={`G${v.gameNumber} · ${seenCount} seen`}>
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
              <span className="n">{c.name}</span>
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
              <span className="n">{c.name}</span>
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
                <span key={c.name}><i>T{c.turn}</i>{c.name}</span>
              ))}
            </div>
          </div>
        ) : null,
      )}
    </OverlayFrame>
  );
}
