import type { FormatFilter, OverviewData } from '../../../shared/ipc';
import { pct, record } from '../ui/format';
import { useData } from '../ui/hooks';
import { DeckTable } from './DeckTable';
import { Mulligans } from './OverviewPage';

export function DecksPage({ format }: { format: FormatFilter }) {
  const d = useData<OverviewData>(() => window.api.getOverview(format), [format]);
  if (!d) return null;
  return (
    <>
      <section className="card panel">
        <div className="panel-head">
          <span className="label">Decks · {d.decks.length}</span>
          <span className="muted hint">Click a deck for its list and archetype</span>
        </div>
        <DeckTable decks={d.decks} expandable />
      </section>
      <div className="row2" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <section className="card panel">
          <div className="panel-head"><span className="label">On the play vs on the draw</span></div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
            {([['Play', d.play], ['Draw', d.draw]] as const).map(([label, wl]) => (
              <div key={label} className="kpi" style={{ padding: '0 0 4px' }}>
                <span className="label">{label}</span>
                <span className="value">{pct(wl.winrate)}<small>%</small></span>
                <span className="sub"><span>{record(wl)} games</span></span>
              </div>
            ))}
          </div>
        </section>
        <section className="card panel">
          <div className="panel-head"><span className="label">Mulligans · {d.mulligans.games} games</span></div>
          <Mulligans m={d.mulligans} />
        </section>
      </div>
    </>
  );
}
