import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ReplayAction, ReplayFrame, ReplaySeat, ReplayTarget } from '../../../core/match/replay';
import type { ReplayView } from '../../../shared/ipc';
import { CardName } from '../ui/CardPreview';
import { Board } from './ReplayBoard';
import { useData } from '../ui/hooks';

const PLAY_MS = 900;

const PHASES: Record<string, string> = {
  Step_Upkeep: 'Upkeep',
  Step_Draw: 'Draw',
  Phase_Main1: 'Main 1',
  Step_BeginCombat: 'Begin combat',
  Step_DeclareAttack: 'Attackers',
  Step_DeclareBlock: 'Blockers',
  Step_FirstStrikeDamage: 'First strike',
  Step_CombatDamage: 'Damage',
  Step_EndCombat: 'End combat',
  Phase_Main2: 'Main 2',
  Step_End: 'End step',
  Step_Cleanup: 'Cleanup',
};
const phaseLabel = (f: ReplayFrame) => (f.step && PHASES[f.step]) || (f.phase && PHASES[f.phase]) || (f.turn ? '' : 'Pregame');

/**
 * Step through a match: the board after each action, with the game's play-by-play beside it.
 * Keys: ←/→ step, ⇧←/⇧→ turn, space play/pause, Home/End.
 */
export function ReplayPanel({ matchId, tick, opponentName }: { matchId: string; tick: number; opponentName: string | null }) {
  const data = useData<ReplayView | false>(() => window.api.getReplay(matchId).then((r) => r ?? false), [matchId, tick]);
  const [gameNo, setGameNo] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const followLive = useRef(true);
  const rootRef = useRef<HTMLDivElement>(null);

  // Fill the rest of the window: the board scales its cards to fit, the log scrolls inside.
  useLayoutEffect(() => {
    const el = rootRef.current;
    const scroller = el?.closest('.content') as HTMLElement | null;
    if (!el || !scroller) return;
    const fit = () => {
      const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      const pad = parseFloat(getComputedStyle(scroller).paddingBottom) || 0;
      el.style.height = `${Math.max(480, scroller.clientHeight - top - pad)}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(scroller);
    return () => ro.disconnect();
  }, [data]);

  const games = data ? data.games.filter((g) => g.frames.length) : [];
  const game = games.find((g) => g.gameNumber === gameNo) ?? games[0];
  const frames = game?.frames ?? [];
  const last = Math.max(0, frames.length - 1);
  const at = Math.min(index, last);

  // New game picked: start at the top. Live match: stay pinned to the newest step if we were there.
  useEffect(() => {
    setIndex(0);
    setPlaying(false);
  }, [matchId, game?.gameNumber]);
  useEffect(() => {
    if (data && data.live && followLive.current) setIndex(last);
  }, [data, last]);
  useEffect(() => {
    followLive.current = at === last;
  }, [at, last]);

  const turnStarts = useMemo(() => frames.flatMap((f, i) => (i === 0 || f.turn !== frames[i - 1]!.turn ? [i] : [])), [frames]);
  const prevTurn = () => setIndex([...turnStarts].reverse().find((i) => i < at) ?? 0);
  const nextTurn = () => setIndex(turnStarts.find((i) => i > at) ?? last);

  useEffect(() => {
    if (!playing) return;
    if (at >= last) return setPlaying(false);
    const t = window.setTimeout(() => setIndex(at + 1), PLAY_MS);
    return () => clearTimeout(t);
  }, [playing, at, last]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowRight') (e.shiftKey ? nextTurn() : setIndex(Math.min(last, at + 1)), setPlaying(false));
      else if (e.key === 'ArrowLeft') (e.shiftKey ? prevTurn() : setIndex(Math.max(0, at - 1)), setPlaying(false));
      else if (e.key === 'Home') setIndex(0);
      else if (e.key === 'End') setIndex(last);
      else if (e.key === ' ') setPlaying((p) => !p);
      else return;
      e.preventDefault();
      // Don't let space also re-click whichever button had focus.
      if (e.target instanceof HTMLButtonElement) e.target.blur();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  if (data === null) return null;
  if (!data || !game) {
    return (
      <section className="card">
        <div className="empty">
          <b>No replay for this match</b>Replays are recorded from Arena's log. Matches played before this feature, or no longer in Player.log, can't be replayed.
        </div>
      </section>
    );
  }

  const frame = frames[at]!;
  const prev = at > 0 ? frames[at - 1]! : null;
  const names = data.names;
  const oppName = data.opponentName ?? opponentName ?? 'Opponent';

  return (
    <div className="rp-root" ref={rootRef}>
      <section className="card panel rp-bar">
        <div className="segmented">
          {games.map((g) => (
            <button key={g.gameNumber} className={g === game ? 'on' : ''} onClick={() => setGameNo(g.gameNumber)}>
              G{g.gameNumber}
              <i className={`rp-dot ${g.outcome === 'win' ? 'w' : g.outcome === 'loss' ? 'l' : ''}`} />
            </button>
          ))}
        </div>
        <div className="rp-transport">
          <button className="rp-btn" title="Start (Home)" onClick={() => setIndex(0)}>⏮</button>
          <button className="rp-btn" title="Previous turn (⇧←)" onClick={prevTurn}>«</button>
          <button className="rp-btn" title="Previous step (←)" onClick={() => setIndex(Math.max(0, at - 1))}>‹</button>
          <button className="rp-btn play" title="Play / pause (space)" onClick={() => (at >= last ? (setIndex(0), setPlaying(true)) : setPlaying(!playing))}>
            {playing ? '❚❚' : '▶'}
          </button>
          <button className="rp-btn" title="Next step (→)" onClick={() => setIndex(Math.min(last, at + 1))}>›</button>
          <button className="rp-btn" title="Next turn (⇧→)" onClick={nextTurn}>»</button>
          <button className="rp-btn" title="End (End)" onClick={() => setIndex(last)}>⏭</button>
        </div>
        <Scrubber frames={frames} at={at} turnStarts={turnStarts} onPick={(i) => (setIndex(i), setPlaying(false))} />
        <div className="rp-where mono" title="← → step · ⇧← ⇧→ turn · space play">
          <span>T{frame.turn}</span>
          <span className="dim">{frame.active === 'me' ? 'You' : frame.active === 'opp' ? oppName : ''}</span>
          <span className="muted">{phaseLabel(frame)}</span>
          <span className="muted">{at + 1}/{frames.length}</span>
        </div>
      </section>

      <div className="rp-grid">
        <section className="card panel rp-board-card">
          <Board frame={frame} prev={prev} names={names} oppName={oppName} meta={{ types: data.types, landColors: game.landColors }} />
        </section>

        <section className="card panel rp-log-card">
          <div className="panel-head">
            <span className="label">Play-by-play · G{game.gameNumber}</span>
            <span className="label">{game.onPlay === null ? '' : game.onPlay ? 'on the play' : 'on the draw'}</span>
          </div>
          <ActionLog frames={frames} at={at} names={names} oppName={oppName} onPick={(i) => (setIndex(i), setPlaying(false))} />
        </section>
      </div>
    </div>
  );
}

/**
 * One cell per step, split into turns; the opponent's turns sit lower, like the board.
 * Press anywhere on it and drag to scrub; the nearest step follows the pointer.
 */
function Scrubber({ frames, at, turnStarts, onPick }: { frames: ReplayFrame[]; at: number; turnStarts: number[]; onPick: (i: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const pick = (x: number, y: number) => {
    const cells = ref.current?.querySelectorAll<HTMLElement>('.rp-cells i');
    if (!cells?.length) return;
    let best = -1;
    let bestD = Infinity;
    cells.forEach((c) => {
      const r = c.getBoundingClientRect();
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const dy = y < r.top - 14 ? r.top - 14 - y : y > r.bottom + 4 ? y - r.bottom - 4 : 0;
      // Rows wrap: stay on the pointer's row unless it is clearly on another one.
      const d = dx + dy * 8;
      if (d < bestD) (bestD = d), (best = Number(c.dataset.i));
    });
    if (best >= 0 && best !== at) onPick(best);
  };
  return (
    <div
      ref={ref}
      className="rp-scrub"
      onPointerDown={(e) => {
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        pick(e.clientX, e.clientY);
      }}
      onPointerMove={(e) => dragging.current && pick(e.clientX, e.clientY)}
      onPointerUp={() => (dragging.current = false)}
      onPointerCancel={() => (dragging.current = false)}
    >
      {turnStarts.map((start, t) => {
        const end = turnStarts[t + 1] ?? frames.length;
        const f = frames[start]!;
        return (
          <div key={start} className={`rp-turn ${f.active ?? ''}`} title={`Turn ${f.turn}`}>
            <span className="rp-turn-no">{f.turn || '·'}</span>
            <div className="rp-cells">
              {frames.slice(start, end).map((_, k) => {
                const i = start + k;
                return <i key={i} data-i={i} className={i === at ? 'on' : i < at ? 'past' : ''} />;
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ActionLog({ frames, at, names, oppName, onPick }: { frames: ReplayFrame[]; at: number; names: Record<number, string>; oppName: string; onPick: (i: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Scroll only the log (scrollIntoView would also scroll the page around it).
    const log = ref.current;
    const on = log?.querySelector<HTMLElement>('.rp-entry.on');
    if (!log || !on) return;
    const top = on.offsetTop - log.offsetTop;
    if (top < log.scrollTop) log.scrollTop = top - 24;
    else if (top + on.offsetHeight > log.scrollTop + log.clientHeight) log.scrollTop = top + on.offsetHeight - log.clientHeight + 24;
  }, [at]);
  return (
    <div className="rp-log" ref={ref}>
      {frames.map((f, i) => {
        const lines = f.actions.flatMap((a, k) => {
          const text = describe(a, names, oppName);
          return text ? [<div key={k} className={`rp-line ${actorOf(a) ?? ''}`}>{text}</div>] : [];
        });
        const turnHead = f.actions.find((a) => a.kind === 'turn');
        return (
          <Fragment key={i}>
            {turnHead && turnHead.kind === 'turn' && (
              <div className={`rp-turn-head ${turnHead.seat ?? ''}`}>
                Turn {turnHead.turn} · {turnHead.seat === 'me' ? 'You' : oppName}
              </div>
            )}
            {lines.length > 0 && (
              <div className={`rp-entry ${i === at ? 'on' : i > at ? 'future' : ''}`} onClick={() => onPick(i)}>
                <span className="rp-entry-phase mono muted">{phaseLabel(f)}</span>
                <div>{lines}</div>
              </div>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

function actorOf(a: ReplayAction): ReplaySeat | null {
  return a.kind === 'gameOver' ? a.winner : a.seat;
}

const SBA = /^SBA_/;

/** Play-by-play text for one action, or null for bookkeeping we don't show. */
function describe(a: ReplayAction, names: Record<number, string>, oppName: string): ReactNode {
  const who = (s: ReplaySeat | null) => (s === 'me' ? 'You' : s === 'opp' ? oppName : 'Someone');
  const card = (g: number | null | undefined) => (g ? <CardName name={names[g] ?? '?'}><b>{names[g] ?? '?'}</b></CardName> : null);
  const cards = (gs: number[]) => gs.map((g, i) => <Fragment key={i}>{i > 0 && ', '}{card(g)}</Fragment>);
  const targetText = (t: ReplayTarget) => ('seat' in t ? <span className="rp-subj">{who(t.seat)}</span> : card(t.grpId) ?? 'a card');
  const subj = <span className="rp-subj">{who(a.kind === 'gameOver' ? a.winner : a.seat)}</span>;
  switch (a.kind) {
    case 'turn':
      return null;
    case 'keep':
      return a.cards >= 7 ? <>{subj} keep{a.seat === 'me' ? '' : 's'} 7</> : <>{subj} mulligan{a.seat === 'me' ? '' : 's'} to {a.cards}</>;
    case 'attack':
      return <>{subj} attack{a.seat === 'me' ? '' : 's'} with {cards(a.grpIds)}</>;
    case 'block':
      return <>{subj} block{a.seat === 'me' ? '' : 's'} with {cards(a.grpIds)}</>;
    case 'damage':
      return (
        <>
          {card(a.grpId) ?? subj} deals {a.amount} to {typeof a.target === 'number' ? card(a.target) : <span className="rp-subj">{who(a.target)}</span>}
        </>
      );
    case 'life':
      return <>{subj} {a.amount > 0 ? `gain${a.seat === 'me' ? '' : 's'} ${a.amount}` : `lose${a.seat === 'me' ? '' : 's'} ${-a.amount}`} life</>;
    case 'target':
      return (
        <>
          {card(a.grpId) ?? subj}
          {a.ability ? <span className="muted"> ability</span> : null} targets {a.targets.map((t, i) => <Fragment key={i}>{i > 0 && ', '}{targetText(t)}</Fragment>)}
        </>
      );
    case 'token':
      return <>{subj} create{a.seat === 'me' ? '' : 's'} {card(a.grpId)}</>;
    case 'gameOver':
      return (
        <b className={a.winner === 'me' ? 'win' : a.winner === 'opp' ? 'loss' : ''}>
          {a.winner ? `${who(a.winner)} win${a.winner === 'me' ? '' : 's'}` : 'Game over'}
          {a.reason ? ` · ${a.reason.replace('ResultReason_', '').toLowerCase()}` : ''}
        </b>
      );
    case 'move': {
      const s = a.seat === 'me' ? '' : 's';
      const c = card(a.grpId) ?? <span className="muted">a card</span>;
      switch (a.category) {
        case 'PlayLand':
          return <>{subj} play{s} {c}</>;
        case 'CastSpell':
          return (
            <>
              {subj} cast{s} {c}
              {a.targets?.length ? <> → {a.targets.map((t, i) => <Fragment key={i}>{i > 0 && ', '}{targetText(t)}</Fragment>)}</> : null}
            </>
          );
        case 'Draw':
          return <>{subj} draw{s} {c}</>;
        case 'Discard':
          return <>{subj} discard{s} {c}</>;
        case 'Sacrifice':
          return <>{subj} sacrifice{s} {c}</>;
        case 'Mill':
          return <>{subj} mill{s} {c}</>;
        case 'Destroy':
          return <>{c} is destroyed</>;
        case 'Countered':
          return <>{c} is countered</>;
        case 'Exile':
          return <>{c} is exiled</>;
        case 'Return':
          return <>{c} returns to {zoneName(a.to)}</>;
        case 'Surveil':
          return a.to === 'graveyard' ? <>{subj} surveil{s} {c} into the graveyard</> : null;
        case 'Resolve':
        case 'Scry':
        case 'Shuffle':
          return null;
      }
      if (SBA.test(a.category)) return a.from === 'battlefield' ? <>{c} dies</> : <>{c} goes to {zoneName(a.to)}</>;
      if (a.to === 'library') return null;
      if (a.to === 'battlefield') return <>{subj} put{s} {c} onto the battlefield</>;
      if (a.from === 'battlefield' && a.to === 'graveyard') return <>{c} dies</>;
      return <>{c} → {zoneName(a.to)}</>;
    }
  }
}

function zoneName(z: string): string {
  return z === 'other' ? 'another zone' : z === 'hand' ? 'hand' : `the ${z}`;
}
