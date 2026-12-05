import type { OverviewData } from '../../../shared/ipc';
import { clock, rankLabel } from '../ui/format';
import { useData } from '../ui/hooks';
import { RankChart } from '../ui/RankChart';

export function RankPage() {
  const d = useData<OverviewData>(() => window.api.getOverview('all'), []);
  if (!d) return null;
  const pts = d.rankHistory;
  return (
    <>
      <section className="card panel">
        <div className="panel-head">
          <span className="label">Constructed rank · season {d.rank?.season ?? '—'}</span>
          <span className="mono dim">{rankLabel(d.rank)}{d.rank && <span className="muted"> · {d.rank.won}–{d.rank.lost}</span>}</span>
        </div>
        <RankChart points={pts} height={260} />
      </section>
      <section className="card panel">
        <div className="panel-head"><span className="label">Snapshots · {pts.length}</span></div>
        <table className="data">
          <thead>
            <tr><th>When</th><th>Rank</th><th className="num">Season record</th></tr>
          </thead>
          <tbody>
            {[...pts].reverse().map((p) => (
              <tr key={p.ts}>
                <td className="mono muted">{clock(p.ts)}</td>
                <td>{rankLabel(p)}</td>
                <td className="num">{p.won}–{p.lost}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
