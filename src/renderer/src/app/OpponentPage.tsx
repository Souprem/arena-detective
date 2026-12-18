import { useEffect, useMemo, useState } from 'react';
import type { ListDeck, OpponentDetail } from '../../../shared/ipc';
import { CardName } from '../ui/CardPreview';
import { DeckList, SideList } from '../ui/DeckList';
import { archiveDeckInfo } from '../ui/ArchiveDeck';
import { DeckView } from '../ui/VisualDeck';
import { clock, formatLabel, pct } from '../ui/format';
import { Segmented } from '../ui/Cells';
import { useData } from '../ui/hooks';
import { ReplayPanel } from './ReplayPanel';

const BASICS = /^(Snow-Covered )?(Plains|Island|Swamp|Mountain|Forest|Wastes)$/;
const SITE_NAMES: Record<string, string> = { mtgo: 'MTGO', mtgtop8: 'MTGTop8', mtgdecks: 'mtgdecks.net', mtggoldfish: 'MTGGoldfish' };

/**
 * What the opponent is likely on: archetype odds, every archived list of the chosen archetype
 * ranked by fit, and the chosen list's 75 with the cards they've shown highlighted.
 * Follows the live match; `matchId` pins a stored match instead.
 */
export function OpponentPage({ matchId, onLatest }: { matchId: string | null; onLatest: () => void }) {
  // Live updates: refetch whenever the overlay payload changes.
  const [tick, setTick] = useState(0);
  useEffect(() => window.api.onOpponent(() => setTick((t) => t + 1)), []);
  // false = loaded, but there is no match to show.
  const d = useData<OpponentDetail | false>(() => window.api.getOpponentDetail(matchId).then((x) => x ?? false), [matchId, tick]);

  const [arch, setArch] = useState<string | null>(null);
  const [listId, setListId] = useState<number | null>(null);
  const [tab, setTab] = useState<'analysis' | 'replay'>('analysis');
  useEffect(() => {
    setArch(null);
    setListId(null);
  }, [d && d.matchId]);

  if (d === null) return null;
  if (!d) return <section className="card"><div className="empty"><b>No match in progress</b>The opponent's deck shows up here once a Bo3 Standard or Explorer match starts. Past matches open from the Matches page.</div></section>;

  const a = d.analysis;
  const seen = new Set(d.seenByGame.flatMap((g) => g.cards.map((c) => c.name)));
  const activeArch = arch ?? a.archetypes[0]?.archetype ?? null;
  const lists = a.lists.filter((l) => l.archetype === activeArch);
  const activeList = listId ?? lists[0]?.id ?? null;

  return (
    <>
      <section className="card panel opp-head">
        <div className="opp-head-main">
          {d.live ? (
            <span className="chip accent">Live · G{d.gameNumber}</span>
          ) : d.outcome === 'win' ? (
            <span className="chip win">Won {d.gamesWon}–{d.gamesLost}</span>
          ) : d.outcome === 'loss' ? (
            <span className="chip loss">Lost {d.gamesWon}–{d.gamesLost}</span>
          ) : (
            <span className="chip">Unfinished</span>
          )}
          <span className="opp-name">vs {d.opponentName ?? 'Unknown'}</span>
          <span className="muted mono small">
            {formatLabel(d.format)} · {seen.size} card{seen.size === 1 ? '' : 's'} seen · {a.candidates} lists checked
            {!d.live && d.startedAt ? ` · ${clock(d.startedAt)}` : ''}
          </span>
        </div>
        <div className="opp-head-actions">
          <Segmented value={tab} options={[['analysis', 'Analysis'], ['replay', 'Replay']]} onChange={setTab} />
          {matchId && <button className="btn" onClick={onLatest}>Back to latest</button>}
        </div>
      </section>

      {tab === 'replay' ? (
        <ReplayPanel matchId={d.matchId} tick={tick} opponentName={d.opponentName} />
      ) : a.candidates === 0 ? (
        <section className="card"><div className="empty"><b>No {formatLabel(d.format)} lists in the archive</b>Run a sync from the Archive page.</div></section>
      ) : (
        <div className="opp-grid">
          <section className="card panel">
            <div className="panel-head">
              <span className="label">{a.priorOnly ? 'Metagame (no cards seen)' : 'Likely archetype'}</span>
            </div>
            <div className="pick-list">
              {a.archetypes.slice(0, 12).map((x, i) => (
                <button
                  key={x.archetype}
                  className={`pick ${x.archetype === activeArch ? 'on' : ''}`}
                  onClick={() => (setArch(x.archetype), setListId(null))}
                >
                  <span className="pick-name">{x.archetype}</span>
                  <span className="mono muted small">{x.lists}</span>
                  <span className={`mono ${i === 0 && !a.priorOnly ? 'accent' : 'dim'}`}>{pct(x.probability)}%</span>
                  <span className="pick-bar"><i style={{ width: `${Math.max(1, x.probability * 100)}%` }} className={i === 0 && !a.priorOnly ? 'hot' : ''} /></span>
                </button>
              ))}
              {a.unknownProbability > 0.01 && (
                <div className="pick out" title="None of the archived lists explains every card seen so far">
                  <span className="pick-name">Not in archive</span>
                  <span />
                  <span className="mono muted">{pct(a.unknownProbability)}%</span>
                </div>
              )}
            </div>
          </section>

          <section className="card panel">
            <div className="panel-head">
              <span className="label">{activeArch ?? 'Lists'} · {lists.length} list{lists.length === 1 ? '' : 's'}</span>
              <span className="label">seen</span>
            </div>
            <div className="pick-list">
              {lists.map((l) => (
                <button key={l.id} className={`pick list ${l.id === activeList ? 'on' : ''}`} onClick={() => setListId(l.id)}>
                  <span className="pick-name">
                    {l.eventName ?? SITE_NAMES[l.site] ?? l.site}
                    <span className="muted small"> {l.finish ? `· ${l.finish}` : ''}</span>
                  </span>
                  <span className="mono muted small">{l.eventDate?.slice(5) ?? ''}</span>
                  <span className={`mono small ${l.seenTotal && l.seenInList === l.seenTotal ? 'dim' : 'muted'}`}>
                    {l.seenTotal ? `${l.seenInList}/${l.seenTotal}` : '—'}
                  </span>
                </button>
              ))}
              {!lists.length && <div className="muted small">No lists of this archetype rank in the top {a.lists.length}.</div>}
            </div>
          </section>

          <section className="card panel">
            {activeList ? <ListDetail id={activeList} seen={seen} /> : <div className="empty">Pick a list</div>}
          </section>
        </div>
      )}

      {tab === 'analysis' && <div className="opp-grid bottom">
        <section className="card panel">
          <div className="panel-head"><span className="label">Cards seen</span></div>
          {d.seenByGame.every((g) => !g.cards.length) && <div className="muted small">Nothing revealed yet.</div>}
          {d.seenByGame.map((g) =>
            g.cards.length ? (
              <div key={g.gameNumber} className="seen-game">
                <div className="label">Game {g.gameNumber}</div>
                <div className="seen-cards">
                  {g.cards.map((c) => (
                    <CardName key={c.name} name={c.name}><i>T{c.turn}</i>{c.name}</CardName>
                  ))}
                </div>
              </div>
            ) : null,
          )}
        </section>
        <CardOdds title="Likely in their deck" cards={a.priorOnly ? [] : a.likelyUnseen} empty="Shows once they reveal a card." />
        <CardOdds title="Likely sideboard" cards={a.likelySideboard} empty="Shows from game 2." />
      </div>}
    </>
  );
}

function CardOdds({ title, cards, empty }: { title: string; cards: Array<{ name: string; probability: number; avgCopies: number }>; empty: string }) {
  return (
    <section className="card panel">
      <div className="panel-head">
        <span className="label">{title}</span>
        <span className="label">lists · copies</span>
      </div>
      {!cards.length && <div className="muted small">{empty}</div>}
      <div className="odds">
        {cards.slice(0, 10).map((c) => (
          <div key={c.name}>
            <CardName className="pick-name" name={c.name} />
            <span className="mono dim">{pct(c.probability)}%</span>
            <span className="mono muted">×{c.avgCopies.toFixed(1)}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function ListDetail({ id, seen }: { id: number; seen: Set<string> }) {
  const deck = useData<ListDeck | null>(() => window.api.getArchiveDeck(id), [id]);
  const missing = useMemo(() => {
    if (!deck) return [];
    const inList = new Set([...deck.main, ...deck.side].map((c) => c.name));
    return [...seen].filter((n) => !inList.has(n) && !BASICS.test(n));
  }, [deck, seen]);
  if (!deck) return null;
  const count = (xs: Array<{ qty: number }>) => xs.reduce((n, c) => n + c.qty, 0);
  return (
    <>
      <div className="panel-head">
        <span className="label">{deck.archetype}</span>
        <a className="link" href={deck.url} target="_blank" rel="noreferrer">
          {SITE_NAMES[deck.site] ?? deck.site} ↗
        </a>
      </div>
      <DeckView
        main={deck.main}
        side={deck.side}
        info={archiveDeckInfo(deck)}
        highlight={seen}
        text={
          <>
            <div className="muted small" style={{ marginBottom: 10 }}>
              {[deck.player, deck.eventName, deck.finish, deck.eventDate].filter(Boolean).join(' · ')}
            </div>
            <div className="label" style={{ marginBottom: 8 }}>Main · {count(deck.main)}</div>
            <div className="deck-cols">
              <DeckList cards={deck.main} highlight={seen} title={(g, n) => <div className="group-label">{g} <span>{n}</span></div>} />
            </div>
            {deck.side.length > 0 && (
              <>
                <div className="label" style={{ margin: '14px 0 6px' }}>Sideboard · {count(deck.side)}</div>
                <SideList cards={deck.side} highlight={seen} className="deck-rows two" />
              </>
            )}
          </>
        }
      />
      {missing.length > 0 && (
        <div className="muted small" style={{ marginTop: 12 }}>
          Seen but not in this list: <span className="dim">{missing.join(', ')}</span>
        </div>
      )}
    </>
  );
}
