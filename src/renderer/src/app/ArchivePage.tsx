import { useEffect, useState } from 'react';
import type { ArchiveView, ServerSyncView, SyncStatusView } from '../../../shared/ipc';
import { formatLabel, pct, timeAgo } from '../ui/format';
import { useData } from '../ui/hooks';

const SITE_NAMES: Record<string, string> = { mtgo: 'MTGO', mtgtop8: 'MTGTop8', mtgdecks: 'mtgdecks.net', mtggoldfish: 'MTGGoldfish' };

export function ArchivePage({ sync }: { sync: SyncStatusView | null }) {
  const a = useData<ArchiveView>(() => window.api.getArchive(), []);
  const server = sync?.server ?? null;
  const busy = !!sync?.running;
  return (
    <>
      <section className="card panel">
        <div className="panel-head">
          <span className="label">Decklist archive · last 30 days</span>
          <div style={{ display: 'flex', gap: 6 }}>
            {server && (server.stale || server.lastError) && (
              <button className="btn" disabled={busy} onClick={() => window.api.syncNow({ local: true })} title="Scrape the sites from this Mac instead">
                Scrape locally
              </button>
            )}
            <button className="btn primary" disabled={busy} onClick={() => window.api.syncNow()}>
              {busy ? (sync?.job === 'pull' ? 'Checking…' : 'Syncing…') : server ? 'Check now' : 'Sync now'}
            </button>
          </div>
        </div>
        <ServerField url={server?.url ?? ''} />
        {server && <ServerStatus s={server} />}
        {sync?.running && sync.job === 'sync' && sync.progress && (
          <div className="mono dim" style={{ fontSize: 11, marginBottom: 10 }}>
            {SITE_NAMES[sync.progress.site] ?? sync.progress.site} · {formatLabel(sync.progress.format)} · {sync.progress.phase}
            {sync.progress.total > 0 && ` ${sync.progress.done}/${sync.progress.total}`}
          </div>
        )}
        {server ? (
          <table className="data">
            <thead>
              <tr><th>Source</th><th>Format</th><th className="num">Lists</th><th className="num">Last scraped</th><th>Status</th></tr>
            </thead>
            <tbody>
              {server.sources.map((s) => (
                <tr key={s.site + s.format}>
                  <td>{SITE_NAMES[s.site] ?? s.site}</td>
                  <td className="dim">{formatLabel(s.format)}</td>
                  <td className="num">{s.lists}</td>
                  <td className="num muted">{timeAgo(s.lastRunAt)}</td>
                  <td>{s.error ? <span className="chip loss" title={s.error}>Error</span> : <span className="chip win">OK</span>}</td>
                </tr>
              ))}
              {!server.sources.length && (
                <tr><td colSpan={5} className="muted">{server.lastError ? 'No snapshot downloaded yet.' : 'Waiting for the first check…'}</td></tr>
              )}
            </tbody>
          </table>
        ) : (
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
        )}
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

/** Archive server address. Empty = scrape the sites from this Mac. */
function ServerField({ url }: { url: string }) {
  const [draft, setDraft] = useState(url);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDraft(url), [url]);
  const save = async () => {
    const r = await window.api.setArchiveServer(draft);
    setError(r.ok ? null : (r.error ?? 'Could not save'));
  };
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span className="muted" style={{ fontSize: 12, minWidth: 96 }}>Archive server</span>
        <input
          className="inline-input"
          style={{ width: 320 }}
          placeholder="e.g. myserver.tail1234.ts.net"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void save()}
        />
        <button className="btn" disabled={draft.trim() === url.trim()} onClick={() => void save()}>Save</button>
      </div>
      <div className="muted" style={{ fontSize: 11, marginTop: 4, marginLeft: 102 }}>
        {error ?? (url ? 'Lists come from your server (checked every 6 hours).' : 'Empty: this Mac scrapes the sites itself.')}
      </div>
    </div>
  );
}

function ServerStatus({ s }: { s: ServerSyncView }) {
  return (
    <div style={{ marginBottom: 12, display: 'grid', gap: 4 }}>
      <div className="mono dim" style={{ fontSize: 12 }}>
        From server · {s.builtAt ? `built ${timeAgo(s.builtAt)}` : 'no snapshot yet'}
        {s.lists !== null && ` · ${s.lists.toLocaleString()} lists`}
        {s.excludedIllegal > 0 && <span className="muted"> · {s.excludedIllegal} dropped (cards not legal in format)</span>}
        <span className="muted"> · checked {timeAgo(s.lastCheck)}</span>
      </div>
      {s.lastError && (
        <div style={{ fontSize: 12, color: 'var(--loss)' }}>Can't update from the server: {s.lastError}</div>
      )}
      {!s.lastError && s.stale && s.builtAt && (
        <div style={{ fontSize: 12, color: 'var(--warning)' }}>
          The server hasn't built a new snapshot in over 2 days; its daily sync may be failing. You can scrape locally meanwhile.
        </div>
      )}
      {s.warnings.slice(0, 3).map((w) => (
        <div key={w} className="muted" style={{ fontSize: 11 }}>{w}</div>
      ))}
      {s.warnings.length > 3 && <div className="muted" style={{ fontSize: 11 }}>…and {s.warnings.length - 3} more warnings</div>}
    </div>
  );
}
