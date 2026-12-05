import type { ArchiveView, SyncStatusView } from '../../../shared/ipc';
import { formatLabel, pct, timeAgo } from '../ui/format';
import { useData } from '../ui/hooks';

const SITE_NAMES: Record<string, string> = { mtgtop8: 'MTGTop8', mtgdecks: 'mtgdecks.net', mtggoldfish: 'MTGGoldfish' };

export function ArchivePage({ sync }: { sync: SyncStatusView | null }) {
  const a = useData<ArchiveView>(() => window.api.getArchive(), []);
  return (
    <>
      <section className="card panel">
        <div className="panel-head">
          <span className="label">Decklist archive · last 30 days</span>
          <button className="btn primary" disabled={sync?.running} onClick={() => window.api.syncNow()}>
            {sync?.running ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
        {sync?.running && sync.progress && (
          <div className="mono dim" style={{ fontSize: 11, marginBottom: 10 }}>
            {SITE_NAMES[sync.progress.site] ?? sync.progress.site} · {formatLabel(sync.progress.format)} · {sync.progress.phase}
            {sync.progress.total > 0 && ` ${sync.progress.done}/${sync.progress.total}`}
          </div>
        )}
        <table className="data">
          <thead>
            <tr><th>Source</th><th>Format</th><th className="num">Decks stored</th><th className="num">Last run added</th><th className="num">Last run</th><th>Status</th></tr>
          </thead>
          <tbody>
            {(sync?.sites ?? []).map((s) => (
              <tr key={s.site + s.format}>
                <td>{SITE_NAMES[s.site] ?? s.site}</td>
                <td className="dim">{formatLabel(s.format)}</td>
                <td className="num">{s.total}</td>
                <td className="num dim">{s.decksAdded}</td>
                <td className="num muted">{timeAgo(s.finishedAt)}</td>
                <td>{s.error ? <span className="chip loss" title={s.error}>Error</span> : s.finishedAt ? <span className="chip win">OK</span> : <span className="chip">Running</span>}</td>
              </tr>
            ))}
            {!sync?.sites.length && (
              <tr><td colSpan={6} className="muted">Never synced. The first sync takes a while (sites are scraped slowly and politely); it runs in the background.</td></tr>
            )}
          </tbody>
        </table>
      </section>
      <div className="row2" style={{ gridTemplateColumns: '1fr 1fr' }}>
        {a?.formats.map((f) => (
          <section key={f.format} className="card panel">
            <div className="panel-head">
              <span className="label">{formatLabel(f.format)} meta · {f.decks} lists</span>
            </div>
            {f.meta.length === 0 ? (
              <div className="empty">No lists yet</div>
            ) : (
              <div style={{ display: 'grid', gap: 7 }}>
                {f.meta.map((m, i) => (
                  <div key={m.archetype} style={{ display: 'grid', gridTemplateColumns: '1fr auto 44px', gap: 10, alignItems: 'center' }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.archetype}</span>
                    <span className={`share ${i === 0 ? 'top' : ''}`}>
                      {Array.from({ length: 20 }, (_, k) => <i key={k} className={k < Math.round(m.share * 40) ? 'on' : ''} />)}
                    </span>
                    <span className="mono dim" style={{ textAlign: 'right' }}>{pct(m.share)}%</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </>
  );
}
