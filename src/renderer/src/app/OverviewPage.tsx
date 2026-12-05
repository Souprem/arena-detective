import type { FormatFilter, OverviewData } from '../../../shared/ipc';
import { pct, rankLabel, record } from '../ui/format';
import { useData } from '../ui/hooks';
import { RankChart } from '../ui/RankChart';
import { DeckTable } from './DeckTable';

type Page = 'overview' | 'decks' | 'matches' | 'rank' | 'archive';

export function OverviewPage({ format, onOpen }: { format: FormatFilter; onOpen: (p: Page) => void }) {
  const d = useData<OverviewData>(() => window.api.getOverview(format), [format]);
  if (!d) return null;
  const delta = d.rankDeltaToday;
  return (
    <>
      <section className="card kpis">
        <Kpi label="Match win rate" value={pct(d.matches.winrate)} unit="%" left={`${record(d.matches)} · Bo3`} />
        <Kpi label="Games" value={record(d.games)} left={`${pct(d.games.winrate)}% game wins`} />
        <Kpi
          label="Play / Draw"
          value={`${pct(d.play.winrate)}`}
          unit={`/ ${pct(d.draw.winrate)}`}
          left={`${record(d.play)} · ${record(d.draw)}`}
        />
        <Kpi
          label="Rank"
          value={rankLabel(d.rank)}
          left={d.rank ? `${d.rank.won}–${d.rank.lost} season` : 'no data'}
          right={delta > 0.01 ? <span className="win">↑ today</span> : delta < -0.01 ? <span className="loss">↓ today</span> : undefined}
        />
      </section>

      <div className="row2">
        <section className="card panel">
          <div className="panel-head">
            <span className="label">Rank · season {d.rank?.season ?? '—'}</span>
            <button className="link" onClick={() => onOpen('rank')}>View all ↗</button>
          </div>
          <RankChart points={d.rankHistory} height={150} />
        </section>
        <section className="card panel">
          <div className="panel-head">
            <span className="label">Mulligans · {d.mulligans.games} games</span>
          </div>
          <Mulligans m={d.mulligans} />
        </section>
      </div>

      <section className="card panel">
        <div className="panel-head">
          <span className="label">Decks</span>
          <button className="link" onClick={() => onOpen('decks')}>Details ↗</button>
        </div>
        <DeckTable decks={d.decks} />
      </section>
    </>
  );
}

function Kpi({ label, value, unit, left, right }: { label: string; value: string; unit?: string; left?: string; right?: React.ReactNode }) {
  return (
    <div className="kpi">
      <span className="label">{label}</span>
      <span className="value">
        {value}
        {unit && <small>{unit}</small>}
      </span>
      <span className="sub">
        <span>{left}</span>
        <span>{right}</span>
      </span>
    </div>
  );
}

export function Mulligans({ m }: { m: OverviewData['mulligans'] }) {
  if (!m.games) return <div className="empty">No games yet</div>;
  const max = Math.max(...m.byCount.map((b) => b.games));
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div className="mull">
        {m.byCount.map((b) => (
          <div key={b.mulligans} style={{ display: 'contents' }}>
            <span className="dim">{7 - b.mulligans} cards</span>
            <span className="bar"><i className={b.mulligans >= 2 ? 'hot' : ''} style={{ width: `${(b.games / max) * 100}%` }} /></span>
            <span style={{ textAlign: 'right' }}>
              {b.games} <span className="muted">· {record(b.record)}</span>
            </span>
          </div>
        ))}
      </div>
      <div className="mono muted" style={{ fontSize: 11, display: 'flex', justifyContent: 'space-between' }}>
        <span>{(m.totalMulligans / m.games).toFixed(2)} per game</span>
        <span>opp {(m.oppTotalMulligans / m.games).toFixed(2)}</span>
      </div>
    </div>
  );
}
