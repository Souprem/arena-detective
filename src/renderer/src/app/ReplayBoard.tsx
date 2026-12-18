import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { ReplayCard, ReplayFrame, ReplaySeat, ReplaySide, ReplayTarget } from '../../../core/match/replay';
import { CardName, cardArtUrl, cardImageUrl } from '../ui/CardPreview';

/**
 * Card sizes, scaled so the whole board (both sides and my hand) fits the space it is given.
 * w/h: battlefield card (untapped); step: how far each card in a same-name pile drops below the
 * one above; handW: width of a full card in hand.
 */
interface Size {
  w: number;
  h: number;
  step: number;
  handW: number;
}
const sizeFor = (h: number): Size => ({ h, w: Math.round(h * 0.92), step: Math.max(12, Math.round(h * 0.19)), handW: Math.round(h * 0.92) });
const SizeCtx = createContext<Size>(sizeFor(104));
const GAP = 8;
const STACK_GAP = 10;
const MIN_H = 44;
const MAX_H = 120;
/** Below this card height, lands share a row with the other permanents instead. */
const CRAMPED_H = 60;
/** Heads, gaps and padding around the card rows, in px. */
const CHROME = 150;
/** A hand card is ~1.28 battlefield cards tall. */
const HAND_ROWS = 1.28;

type Names = Record<number, string>;

/** Card types and each side's land colors, for sorting rows and drawing land frames. */
interface Meta {
  types: Record<number, number[]>;
  landColors: Record<ReplaySeat, Record<number, string>>;
}
const MetaCtx = createContext<Meta>({ types: {}, landColors: { me: {}, opp: {} } });

/** Creatures, then artifacts, enchantments, planeswalkers, battles (Arena CardType ids). */
const TYPE_ORDER = [2, 1, 3, 8, 14];
function typeRank(types: number[] | undefined): number {
  const i = TYPE_ORDER.findIndex((t) => types?.includes(t));
  return i < 0 ? TYPE_ORDER.length : i;
}

/**
 * The board at one replay step, drawn like Arena's: art cards with the name on top and power/
 * toughness in the corner, tapped cards turned sideways, same-name cards piled with their name
 * bars showing, my hand as full cards, and arrows from spells/abilities to their targets and from
 * blockers to what they block.
 */
export function Board({ frame, prev, names, oppName, meta }: { frame: ReplayFrame; prev: ReplayFrame | null; names: Names; oppName: string; meta: Meta }) {
  const ref = useRef<HTMLDivElement>(null);
  const before = new Set(prev ? [...prev.me.lands, ...prev.me.permanents, ...prev.opp.lands, ...prev.opp.permanents].map((c) => c.id) : []);
  const isFresh = (id: number) => !!prev && !before.has(id);

  // Spells cast this step that already resolved still show in the middle, so their arrows have a source.
  const onStack = new Set(frame.stack.map((s) => s.grpId));
  const resolved = frame.actions.flatMap((a, i) =>
    a.kind === 'move' && a.category === 'CastSpell' && a.grpId && a.targets?.length && !onStack.has(a.grpId)
      ? [{ id: -1 - i, seat: a.seat, grpId: a.grpId, targets: a.targets, resolved: true }]
      : [],
  );
  const middle = [...frame.stack.map((s) => ({ ...s, resolved: false })), ...resolved];

  const arrows: Arrow[] = [];
  // A target off the battlefield (e.g. a card in a graveyard) points at that pile instead.
  const pileKeys = (t: ReplayTarget): string[] => {
    if ('seat' in t || !t.grpId) return [];
    const out: string[] = [];
    for (const seat of ['me', 'opp'] as const) {
      if (frame[seat].graveyard.includes(t.grpId)) out.push(`g${seat}`);
      if (frame[seat].exile.includes(t.grpId)) out.push(`x${seat}`);
    }
    return out;
  };
  for (const s of middle) for (const t of s.targets ?? []) arrows.push({ from: `s${s.id}`, to: [targetKey(t), ...pileKeys(t)], kind: 'target' });
  for (const side of [frame.me, frame.opp]) {
    for (const c of side.permanents) {
      for (const a of c.blocks ?? []) arrows.push({ from: `c${c.id}`, to: [`c${a}`], kind: 'block' });
      if (c.attackTarget) arrows.push({ from: `c${c.id}`, to: [`c${c.attackTarget}`], kind: 'attack' });
    }
  }

  // Fit: card height from the board's height, leaving room for tall piles in each row.
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { h, split } = box.h ? fitBoard(frame, names, box.w, box.h) : { h: 104, split: false };
  const size = sizeFor(h);

  // The stack builds bottom up, like a real one: the first item sits at the bottom of the column
  // and each new one lands on top, the newest (next to resolve) in front. When it can't fit the
  // board's height the items overlap, older ones peeking out below with their names showing.
  const stackOrder = middle;
  const itemH = size.h + 18;
  const stackRoom = box.h - 40;
  const n = stackOrder.length;
  const stackOverlap =
    n > 1 && n * itemH + (n - 1) * STACK_GAP > stackRoom ? Math.max(size.step - itemH, (stackRoom - itemH) / (n - 1) - itemH) : STACK_GAP;

  return (
    <MetaCtx.Provider value={meta}>
    <SizeCtx.Provider value={size}>
      <div className="rp-board" ref={ref}>
        <div className="rp-sides">
          <Side side={frame.opp} prev={prev?.opp} who={oppName} seat="opp" active={frame.active === 'opp'} names={names} isFresh={isFresh} split={split} />
          <span className="rp-rule" />
          <Side side={frame.me} prev={prev?.me} who="You" seat="me" active={frame.active === 'me'} names={names} isFresh={isFresh} split={split} width={box.w - size.w - 40} />
        </div>
        <div className={`rp-stack-col ${stackOverlap < 0 ? 'squeezed' : ''}`} style={{ width: size.w + 20 }}>
          <span className="label">{middle.some((s) => s.resolved) && !frame.stack.length ? 'Cast' : 'Stack'}</span>
          {stackOrder.map((s, i) => (
            <div
              key={s.id}
              className={`rp-stack-item ${s.seat ?? ''} ${s.resolved ? 'resolved' : ''}`}
              style={{ marginTop: i ? stackOverlap : 0, zIndex: n - i }}
            >
              <BoardCard card={{ id: s.id, grpId: s.grpId }} name={names[s.grpId] ?? '?'} anchor={`s${s.id}`} />
              <span className="rp-stack-tag mono">{s.resolved ? 'resolved' : 'ability' in s && s.ability ? 'ability' : s.seat === 'me' ? 'you' : 'opp'}</span>
            </div>
          ))}
          {!middle.length && <span className="rp-empty">empty</span>}
        </div>
        <Arrows root={ref} arrows={arrows} dep={`${h}`} frame={frame} />
      </div>
    </SizeCtx.Provider>
    </MetaCtx.Provider>
  );
}

/**
 * Biggest card height that fits both ways: by height (rows + hand + pile cascades) and by width
 * (every pile in a row side by side). Lands normally sit in their own row; only on a cramped
 * board do they share one row with the other permanents ("split").
 */
function fitBoard(frame: ReplayFrame, names: Names, boxW: number, boxH: number): { h: number; split: boolean } {
  const piles = (cards: ReplayCard[]) => {
    const groups = new Map<string, ReplayCard[]>();
    for (const c of cards) groups.set(pileKey(c, names), [...(groups.get(pileKey(c, names)) ?? []), c]);
    return [...groups.values()];
  };
  const sides = [frame.opp, frame.me].map((s) => ({ lands: piles(s.lands), perms: piles(s.permanents) }));
  const extra = (ps: ReplayCard[][]) => Math.max(0, ...ps.map((p) => p.length - 1));
  // Row width in units of h: untapped cards are 0.92h wide, tapped ones h; plus fixed gaps.
  const rowWidth = (ps: ReplayCard[][]) => ({ units: ps.reduce((n, p) => n + (p[0]!.tapped ? 1 : 0.92), 0), gaps: Math.max(0, ps.length - 1) * GAP });
  const byWidth = (rows: ReplayCard[][][], dividers: number) => {
    let best = MAX_H;
    for (const r of rows) {
      const { units, gaps } = rowWidth(r);
      if (!units) continue;
      // Board width minus the stack column (~0.92h + 46) and any land/permanent divider.
      best = Math.min(best, (boxW - 46 - gaps - dividers * 25) / (units + 0.92));
    }
    return best;
  };
  const clamp = (x: number) => Math.max(MIN_H, Math.min(MAX_H, Math.floor(x)));

  const stackedRows = sides.flatMap((s) => [s.lands, s.perms]);
  const stackedH = clamp(Math.min((boxH - CHROME) / (4 + HAND_ROWS + sides.reduce((n, s) => n + extra(s.lands) + extra(s.perms), 0) * 0.19), byWidth(stackedRows, 0)));
  const splitRows = sides.map((s) => [...s.lands, ...s.perms]);
  const splitH = clamp(Math.min((boxH - CHROME + 20) / (2 + HAND_ROWS + sides.reduce((n, s) => n + extra([...s.lands, ...s.perms]), 0) * 0.19), byWidth(splitRows, 1)));
  // Lands get their own row below the other permanents; sharing a row is only a fallback for
  // boards too small to show readable cards that way.
  return stackedH < CRAMPED_H && splitH > stackedH ? { h: splitH, split: true } : { h: stackedH, split: false };
}

function pileKey(c: ReplayCard, names: Names): string {
  return [names[c.grpId] ?? c.grpId, c.tapped, c.attacking, c.blocking, c.power, c.toughness, c.damage].join('|');
}

function pileSizes(cards: ReplayCard[], names: Names): number[] {
  const n = new Map<string, number>();
  for (const c of cards) n.set(pileKey(c, names), (n.get(pileKey(c, names)) ?? 0) + 1);
  return [...n.values()];
}

function targetKey(t: ReplayTarget): string {
  return 'seat' in t ? `p${t.seat}` : `c${t.id}`;
}

function Side({
  side,
  prev,
  who,
  seat,
  active,
  names,
  isFresh,
  width,
  split,
}: {
  width?: number;
  split: boolean;
  side: ReplaySide;
  prev?: ReplaySide;
  who: string;
  seat: ReplaySeat;
  active: boolean;
  names: Names;
  isFresh: (id: number) => boolean;
}) {
  const lifeDelta = prev && prev.life !== null && side.life !== null ? side.life - prev.life : 0;
  const rows = split
    ? [
        <div key="split" className="rp-split">
          <Row cards={side.lands} seat={seat} lands names={names} isFresh={isFresh} empty="No lands" />
          <span className="rp-split-rule" />
          <Row cards={side.permanents} seat={seat} names={names} isFresh={isFresh} empty="No creatures or other permanents" />
        </div>,
      ]
    : [
        <Row key="perm" cards={side.permanents} seat={seat} names={names} isFresh={isFresh} empty="No creatures or other permanents" />,
        <Row key="lands" cards={side.lands} seat={seat} lands names={names} isFresh={isFresh} empty="No lands" />,
      ];
  if (seat === 'opp') rows.reverse();
  const head = (
    <div className="rp-side-head">
      <span className={`rp-who ${active ? 'active' : ''}`} data-anchor={`p${seat}`}>
        {who}
        <span className="rp-life mono">
          {side.life ?? '—'}
          {lifeDelta !== 0 && <small className={lifeDelta > 0 ? 'win' : 'loss'}>{lifeDelta > 0 ? `+${lifeDelta}` : lifeDelta}</small>}
        </span>
      </span>
      <span className="rp-stat mono"><span className="muted">hand</span> {side.handCount}</span>
      <span className="rp-stat mono"><span className="muted">library</span> {side.library}</span>
      <Pile label="graveyard" cards={side.graveyard} names={names} anchor={`g${seat}`} />
      <Pile label="exile" cards={side.exile} names={names} anchor={`x${seat}`} />
    </div>
  );
  return (
    <div className={`rp-side ${seat}`}>
      {seat === 'opp' && head}
      {rows}
      {seat === 'me' && head}
      {seat === 'me' && <Hand cards={side.hand} names={names} width={width ?? 0} />}
    </div>
  );
}

/** Same card in the same state piles up; anything that differs (tapped, attacking, damage...) stands apart. */
function Row({
  cards,
  seat,
  lands,
  names,
  isFresh,
  empty,
}: {
  cards: ReplayCard[];
  seat: ReplaySeat;
  lands?: boolean;
  names: Names;
  isFresh: (id: number) => boolean;
  empty: string;
}) {
  const { h } = useContext(SizeCtx);
  const { types, landColors } = useContext(MetaCtx);
  const piles = new Map<string, ReplayCard[]>();
  for (const c of cards) {
    const key = pileKey(c, names);
    piles.set(key, [...(piles.get(key) ?? []), c]);
  }
  // Permanents by type (stable within a type, so cards keep the order they arrived in).
  const ordered = [...piles.values()];
  if (!lands) ordered.sort((a, b) => typeRank(types[a[0]!.grpId]) - typeRank(types[b[0]!.grpId]));
  return (
    <div className="rp-row" style={{ minHeight: h }}>
      {ordered.map((pile) => (
        <PileOfCards key={pile[0]!.id} cards={pile} names={names} isFresh={isFresh} frame={lands ? landFrame(landColors[seat][pile[0]!.grpId]) : undefined} />
      ))}
      {!cards.length && <span className="rp-empty">{empty}</span>}
    </div>
  );
}

function PileOfCards({ cards, names, isFresh, frame }: { cards: ReplayCard[]; names: Names; isFresh: (id: number) => boolean; frame?: string }) {
  const { w: W, h: H, step: PILE_STEP } = useContext(SizeCtx);
  const tapped = !!cards[0]!.tapped;
  const [w, h] = tapped ? [H, W] : [W, H];
  const style: CSSProperties = { width: w, height: h + (cards.length - 1) * PILE_STEP };
  const lift = cards[0]!.attacking ? 'attacking' : '';
  return (
    <div className={`rp-pile-cards ${lift}`} style={style}>
      {cards.map((c, i) => (
        <div
          key={c.id}
          className="rp-pile-slot"
          style={{ top: i * PILE_STEP + (tapped ? (W - H) / 2 : 0), left: tapped ? (H - W) / 2 : 0 }}
        >
          <BoardCard card={c} name={names[c.grpId] ?? '?'} fresh={isFresh(c.id)} anchor={`c${c.id}`} frame={frame} />
        </div>
      ))}
      {cards.length > 1 && <span className="rp-count mono">×{cards.length}</span>}
    </div>
  );
}

const FRAME: Record<string, string> = { W: '#d9d2b8', U: '#3d7bc4', B: '#5a5160', R: '#c4503d', G: '#3f8a4f' };
const COLORLESS = '#77706a';
function frameColor(colors: string | undefined): string {
  if (!colors) return COLORLESS;
  if (colors.length > 1) return '#c9a43d';
  return FRAME[colors] ?? COLORLESS;
}

/** A land's frame shows every color it can make: one color solid, several as equal bands. */
function landFrame(colors: string | undefined): string {
  const cs = (colors ?? '').split('').filter((c) => FRAME[c]);
  if (!cs.length) return COLORLESS;
  if (cs.length === 1) return FRAME[cs[0]!]!;
  const stops = cs.map((c, i) => `${FRAME[c]} ${(i * 100) / cs.length}% ${((i + 1) * 100) / cs.length}%`);
  return `linear-gradient(135deg, ${stops.join(', ')})`;
}

export function BoardCard({ card, name, fresh, anchor, frame }: { card: ReplayCard; name: string; fresh?: boolean; anchor: string; frame?: string }) {
  const [noArt, setNoArt] = useState(false);
  const { w: W, h: H } = useContext(SizeCtx);
  const cls = ['rp-card', card.tapped && 'tapped', card.attacking && 'attacking', card.blocking && 'blocking', fresh && 'fresh', card.sick && 'sick']
    .filter(Boolean)
    .join(' ');
  return (
    <CardName name={name} className={cls}>
      <span className="rp-card-inner" data-anchor={anchor} style={{ '--frame': frame ?? frameColor(card.colors), width: W, height: H, fontSize: Math.max(8, Math.min(10, H / 10)) } as CSSProperties}>
        <span className="rp-card-art">{!noArt && <img src={cardArtUrl(name)} alt="" loading="lazy" onError={() => setNoArt(true)} />}</span>
        <span className="rp-card-name">{name}</span>
        {card.power !== undefined && (
          <span className={`rp-card-pt mono ${card.damage ? 'hurt' : ''}`}>
            {card.power}/{card.toughness !== undefined && card.damage ? card.toughness - card.damage : (card.toughness ?? '?')}
          </span>
        )}
        {card.token && <span className="rp-card-flag mono">token</span>}
      </span>
    </CardName>
  );
}

/** Full cards in one row; when they don't fit side by side they overlap instead of wrapping. */
function Hand({ cards, names, width }: { cards: number[]; names: Names; width: number }) {
  const { handW } = useContext(SizeCtx);
  const sorted = [...cards].sort((a, b) => (names[a] ?? '').localeCompare(names[b] ?? ''));
  const gap = 8;
  const n = sorted.length;
  const overlap = n > 1 && width > 0 && n * handW + (n - 1) * gap > width ? (width - n * handW) / (n - 1) : gap;
  return (
    <div className="rp-hand" style={{ height: Math.round(handW * (680 / 488)) + 12 }}>
      {sorted.map((g, i) => (
        <HandCard key={`${g}-${i}`} name={names[g] ?? '?'} style={{ width: handW, marginLeft: i ? overlap : 0 }} />
      ))}
      {!cards.length && <span className="rp-empty">Empty hand</span>}
    </div>
  );
}

function HandCard({ name, style }: { name: string; style: CSSProperties }) {
  const [failed, setFailed] = useState(false);
  return (
    <CardName name={name} className="rp-hand-card" style={style}>
      {failed ? <span className="rp-hand-fallback">{name}</span> : <img src={cardImageUrl(name)} alt={name} loading="lazy" onError={() => setFailed(true)} />}
    </CardName>
  );
}

function Pile({ label, cards, names, anchor }: { label: string; cards: number[]; names: Names; anchor: string }) {
  return (
    <span className={`rp-stat rp-pile mono ${cards.length ? '' : 'none'}`} tabIndex={cards.length ? 0 : -1} data-anchor={anchor}>
      <span className="muted">{label}</span> {cards.length}
      {cards.length > 0 && (
        <span className="rp-pile-pop">
          {cards.map((g, i) => (
            <CardName key={i} name={names[g] ?? '?'} />
          ))}
        </span>
      )}
    </span>
  );
}

interface Arrow {
  from: string;
  /** Anchors to try in order; the first one on screen is used. */
  to: string[];
  kind: 'target' | 'block' | 'attack';
}

/** SVG arrows between anchored elements, measured after layout (and again on resize). */
function Arrows({ root, arrows, dep, frame }: { root: React.RefObject<HTMLDivElement | null>; arrows: Arrow[]; dep: unknown; frame: unknown }) {
  const [paths, setPaths] = useState<Array<{ d: string; kind: Arrow['kind'] }>>([]);
  const key = arrows.map((a) => `${a.from}>${a.to.join('|')}`).join(',');
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      const find = (k: string) => el.querySelector(`[data-anchor="${k}"]`)?.getBoundingClientRect();
      const out: Array<{ d: string; kind: Arrow['kind'] }> = [];
      for (const a of arrows) {
        const f = find(a.from);
        const t = a.to.map(find).find(Boolean);
        if (!f || !t) continue;
        const x1 = f.left + f.width / 2 - box.left;
        const y1 = f.top + f.height / 2 - box.top;
        const x2 = t.left + t.width / 2 - box.left;
        const y2 = t.top + t.height / 2 - box.top;
        // Stop at the target's edge, not its center.
        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.hypot(dx, dy) || 1;
        const inset = Math.min(len * 0.4, Math.min(t.width, t.height) / 2);
        const ex = x2 - (dx / len) * inset;
        const ey = y2 - (dy / len) * inset;
        // Bow sideways so arrows between neighbours stay visible.
        const bow = Math.min(80, len * 0.25);
        const cx = (x1 + ex) / 2 - (dy / len) * bow;
        const cy = (y1 + ey) / 2 + (dx / len) * bow;
        out.push({ d: `M${x1},${y1} Q${cx},${cy} ${ex},${ey}`, kind: a.kind });
      }
      setPaths(out);
    };
    measure();
    // Card art loads after first layout and can shift things; re-measure on any size change.
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, dep, frame]);
  if (!paths.length) return null;
  return (
    <svg className="rp-arrows" aria-hidden>
      <defs>
        {(['target', 'block', 'attack'] as const).map((k) => (
          <marker key={k} id={`rp-head-${k}`} viewBox="0 0 10 10" refX="7" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className={`rp-head ${k}`} />
          </marker>
        ))}
      </defs>
      {paths.map((p, i) => (
        <path key={i} d={p.d} className={`rp-arrow ${p.kind}`} markerEnd={`url(#rp-head-${p.kind})`} />
      ))}
    </svg>
  );
}
