import { useState } from 'react';
import type { FormatFilter, LiveStatus, OverlayMode, SyncStatusView } from '../../../shared/ipc';
import { Segmented } from '../ui/Cells';
import { timeAgo } from '../ui/format';
import { useLive } from '../ui/hooks';
import { ArchivePage } from './ArchivePage';
import { DecksPage } from './DecksPage';
import { MatchesPage } from './MatchesPage';
import { OverviewPage } from './OverviewPage';
import { RankPage } from './RankPage';
import './app.css';

type Page = 'overview' | 'decks' | 'matches' | 'rank' | 'archive';
const PAGES: Array<[Page, string]> = [
  ['overview', 'Overview'],
  ['decks', 'Decks'],
  ['matches', 'Matches'],
  ['rank', 'Rank'],
  ['archive', 'Archive'],
];

export function App() {
  const [page, setPage] = useState<Page>('overview');
  const [format, setFormat] = useState<FormatFilter>('all');
  const status = useLive<LiveStatus>(window.api.getStatus, window.api.onStatus);
  const sync = useLive<SyncStatusView>(window.api.getSyncStatus, window.api.onSyncStatus);
  const overlayMode = useLive<OverlayMode>(window.api.getOverlayMode, window.api.onOverlayMode);
  const showFormat = page !== 'rank' && page !== 'archive';

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" />
          <span>Arena Detective</span>
        </div>
        <nav>
          {PAGES.map(([id, label]) => (
            <button key={id} className={page === id ? 'on' : ''} onClick={() => setPage(id)}>
              {label}
            </button>
          ))}
        </nav>
        <div className="side-foot">
          <LiveLine status={status} />
          <div className="side-block">
            <div className="label">Overlays</div>
            {overlayMode && (
              <Segmented<OverlayMode>
                value={overlayMode}
                options={[['auto', 'Auto'], ['shown', 'On'], ['hidden', 'Off']]}
                onChange={(m) => window.api.setOverlayMode(m)}
              />
            )}
            <div className="muted hint">
              <span className="kbd">⌥⌘O</span> click-through
            </div>
          </div>
          <div className="side-block">
            <div className="label">Archive</div>
            <div className="dim mono small">
              {sync?.running ? (
                <span className="accent">Syncing{sync.progress ? ` ${sync.progress.site} ${sync.progress.done}/${sync.progress.total}` : '…'}</span>
              ) : (
                <>Synced {timeAgo(sync?.lastSuccess ?? null)}</>
              )}
            </div>
          </div>
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <div>
            <div className="label">Arena Detective / {PAGES.find((p) => p[0] === page)![1]}</div>
            <h1>{PAGES.find((p) => p[0] === page)![1]}</h1>
          </div>
          <div className="topbar-right">
            {showFormat && (
              <Segmented<FormatFilter>
                value={format}
                options={[['all', 'All'], ['standard', 'Standard'], ['pioneer', 'Pioneer']]}
                onChange={setFormat}
              />
            )}
          </div>
        </header>
        <div className="content">
          {page === 'overview' && <OverviewPage format={format} onOpen={setPage} />}
          {page === 'decks' && <DecksPage format={format} />}
          {page === 'matches' && <MatchesPage format={format} />}
          {page === 'rank' && <RankPage />}
          {page === 'archive' && <ArchivePage sync={sync} />}
        </div>
      </main>
    </div>
  );
}

function LiveLine({ status }: { status: LiveStatus | null }) {
  if (!status) return null;
  if (!status.logFound) {
    return (
      <div className="side-block">
        <div className="live"><i className="dot off" />No Player.log</div>
        <div className="muted hint">Enable Detailed Logs in Arena (Options → Account)</div>
      </div>
    );
  }
  const m = status.inMatch;
  return (
    <div className="side-block">
      <div className="live">
        <i className={`dot ${m ? 'on' : ''}`} />
        {m ? <>In match{m.game ? ` · G${m.game}` : ''}</> : 'Watching log'}
      </div>
      {m?.opponent && <div className="muted hint">vs {m.opponent}</div>}
      {!status.cardDbFound && <div className="hint" style={{ color: 'var(--warning)' }}>Arena card DB not found</div>}
    </div>
  );
}
