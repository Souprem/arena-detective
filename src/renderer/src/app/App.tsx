import { useState } from 'react';
import type { FormatFilter, LiveStatus, MetaQuery, OverlayMode, SyncStatusView } from '../../../shared/ipc';
import { Segmented } from '../ui/Cells';
import { timeAgo } from '../ui/format';
import { useLive } from '../ui/hooks';
import { ArchivePage } from './ArchivePage';
import { DecksPage } from './DecksPage';
import { MatchesPage } from './MatchesPage';
import { MetaFilters, MetaPage, type MetaTab } from './MetaPage';
import { OpponentPage } from './OpponentPage';
import { OverviewPage } from './OverviewPage';
import { RankPage } from './RankPage';
import { SettingsPage } from './SettingsPage';
import './app.css';

type Page = 'overview' | 'opponent' | 'decks' | 'matches' | 'rank' | 'meta' | 'archive' | 'settings';
const PAGES: Array<[Page, string]> = [
  ['overview', 'Overview'],
  ['opponent', 'Opponent'],
  ['decks', 'Decks'],
  ['matches', 'Matches'],
  ['rank', 'Rank'],
  ['meta', 'Metagame'],
  ['archive', 'Archive'],
  ['settings', 'Settings'],
];

export function App() {
  const [page, setPage] = useState<Page>('overview');
  const [format, setFormat] = useState<FormatFilter>('all');
  /** Match pinned on the Opponent page (from the Matches table); null follows the live/latest match. */
  const [oppMatch, setOppMatch] = useState<string | null>(null);
  const status = useLive<LiveStatus>(window.api.getStatus, window.api.onStatus);
  const sync = useLive<SyncStatusView>(window.api.getSyncStatus, window.api.onSyncStatus);
  const overlayMode = useLive<OverlayMode>(window.api.getOverlayMode, window.api.onOverlayMode);
  const [metaQ, setMetaQ] = useState<MetaQuery>({ format: 'standard', window: 30, source: 'all' });
  const [metaTab, setMetaTab] = useState<MetaTab>('archetypes');
  const showFormat = page !== 'rank' && page !== 'archive' && page !== 'opponent' && page !== 'meta' && page !== 'settings';

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          {/* The app icon's eye, without its dial ring (too fine at this size). */}
          <svg className="brand-eye" viewBox="0 0 24 24" aria-hidden>
            <path d="M2 12 Q12 3.5 22 12 Q12 20.5 2 12Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
            <circle cx="12" cy="12" r="4.3" fill="var(--accent)" />
            <circle cx="12" cy="12" r="1.8" fill="var(--bg)" />
          </svg>
          <span>Arena Detective</span>
        </div>
        <nav>
          {PAGES.map(([id, label]) => (
            <button key={id} className={page === id ? 'on' : ''} onClick={() => (setPage(id), id === 'opponent' && setOppMatch(null))}>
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
            <button className="text-btn hint" onClick={() => window.api.resetOverlayPositions()}>Reset positions</button>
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
            {page === 'meta' && <MetaFilters q={metaQ} onChange={setMetaQ} tab={metaTab} onTab={setMetaTab} />}
          </div>
        </header>
        <div className="content">
          {page === 'overview' && <OverviewPage format={format} onOpen={setPage} />}
          {page === 'decks' && <DecksPage format={format} />}
          {page === 'opponent' && <OpponentPage matchId={oppMatch} onLatest={() => setOppMatch(null)} />}
          {page === 'matches' && <MatchesPage format={format} onOpen={(id) => (setOppMatch(id), setPage('opponent'))} />}
          {page === 'rank' && <RankPage />}
          {page === 'meta' && <MetaPage q={metaQ} tab={metaTab} onTab={setMetaTab} />}
          {page === 'archive' && <ArchivePage sync={sync} />}
          {page === 'settings' && <SettingsPage />}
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
