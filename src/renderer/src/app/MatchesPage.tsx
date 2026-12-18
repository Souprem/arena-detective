import type { FormatFilter, MatchRow } from '../../../shared/ipc';
import { GameCells } from '../ui/Cells';
import { clock, formatLabel, pct } from '../ui/format';
import { useData } from '../ui/hooks';

export function MatchesPage({ format, onOpen }: { format: FormatFilter; onOpen: (matchId: string) => void }) {
  const rows = useData<MatchRow[]>(() => window.api.getMatches(format), [format]);
  if (!rows) return null;
  if (!rows.length) return <section className="card"><div className="empty"><b>No matches yet</b>Bo3 matches appear here as soon as they finish.</div></section>;
  return (
    <section className="card panel">
      <table className="data">
        <thead>
          <tr>
            <th>When</th>
            <th>Result</th>
            <th>Games</th>
            <th>Opponent</th>
            <th>Their archetype</th>
            <th>My deck</th>
            <th>Format</th>
            <th className="num">Play/draw · mull</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => (
            <tr key={m.matchId} className="clickable" title="Open match: opponent analysis and replay" onClick={() => onOpen(m.matchId)}>
              <td className="mono muted">{clock(m.startedAt)}</td>
              <td>
                {m.outcome === 'win' ? <span className="chip win">Won {m.gamesWon}–{m.gamesLost}</span> : m.outcome === 'loss' ? <span className="chip loss">Lost {m.gamesWon}–{m.gamesLost}</span> : <span className="chip">Unknown</span>}
              </td>
              <td><GameCells games={m.games} /></td>
              <td className="dim">{m.oppName ?? '—'}</td>
              <td>
                {m.oppArchetype ? (
                  <>
                    {m.oppArchetype} <span className="muted mono" style={{ fontSize: 11 }}>{pct(m.oppArchetypeProb)}%</span>
                  </>
                ) : (
                  <span className="muted">—</span>
                )}
              </td>
              <td className="dim">
                {m.deckName ?? '—'}
                {m.versionNo && <span className="muted mono"> v{m.versionNo}</span>}
              </td>
              <td className="dim">{formatLabel(m.format)}</td>
              <td className="num muted">
                {m.games.map((g) => `${g.onPlay === null ? '?' : g.onPlay ? 'P' : 'D'}${g.myMulligans ? g.myMulligans : ''}`).join(' ')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
