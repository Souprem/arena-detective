import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { groupByType, type TypeGroup } from '../../../shared/cardTypes';
import type { DeckCard } from '../../../shared/ipc';
import { ColorSymbols, manaColors } from '../overlay/ManaCost';
import { CardName, cardArtUrl, cardImageUrl } from './CardPreview';
import { Segmented } from './Cells';
import { packStacks } from '../../../shared/deckStacks';

export interface VisualDeckInfo {
  /** Big heading: the archetype (or the deck's name). */
  title: string;
  player?: string | null;
  /** Shown as a chip after the player ("1st", "5-0", "Top 8"). */
  finish?: string | null;
  /** Small mono line under the meta row (event · date …). */
  line?: string | null;
  /** Card whose art heads the rail; picked from the list when absent. */
  keyCard?: string | null;
}

type Mode = 'visual' | 'text';
const MODE_KEY = 'deck-view-mode';
const MODE_EVENT = 'deck-view-mode';

/** Visual/Text, shared by every decklist in the window and remembered between launches. */
function useDeckMode(): [Mode, (m: Mode) => void] {
  const [mode, setMode] = useState<Mode>(() => {
    try {
      return localStorage.getItem(MODE_KEY) === 'visual' ? 'visual' : 'text';
    } catch {
      return 'text';
    }
  });
  useEffect(() => {
    const on = (e: Event) => setMode((e as CustomEvent<Mode>).detail);
    window.addEventListener(MODE_EVENT, on);
    return () => window.removeEventListener(MODE_EVENT, on);
  }, []);
  const set = (m: Mode) => {
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* not persisted; still switches */
    }
    window.dispatchEvent(new CustomEvent<Mode>(MODE_EVENT, { detail: m }));
  };
  return [mode, set];
}

/**
 * A decklist with a Visual | Text toggle. Text (the default) is whatever list the page passes
 * in `text`; Visual is the card-image layout. `actions` sit in the visual rail, or
 * under the text list.
 */
export function DeckView({
  main,
  side,
  info,
  highlight,
  actions,
  text,
}: {
  main: DeckCard[];
  side: DeckCard[];
  info: VisualDeckInfo;
  highlight?: Set<string>;
  actions?: ReactNode;
  text: ReactNode;
}) {
  const [mode, setMode] = useDeckMode();
  return (
    <div className="dv">
      <div className="dv-toggle">
        <Segmented<Mode> value={mode} options={[['visual', 'Visual'], ['text', 'Text']]} onChange={setMode} />
      </div>
      {mode === 'visual' ? (
        <VisualDeck main={main} side={side} info={info} highlight={highlight} actions={actions} />
      ) : (
        <>
          {text}
          {actions && <div className="dv-text-actions">{actions}</div>}
        </>
      )}
    </div>
  );
}

/**
 * A deck as card images: an info rail (key art, title, type counts, curve, actions) beside the
 * main deck in stacks of up to 4 (one type per stack), lands last, sideboard below. In narrow containers the rail
 * folds into a header above the cards.
 */
export function VisualDeck({
  main,
  side,
  info,
  actions,
  highlight,
}: {
  main: DeckCard[];
  side: DeckCard[];
  info: VisualDeckInfo;
  actions?: ReactNode;
  highlight?: Set<string>;
}) {
  const groups = useMemo(() => groupByType(main), [main]);
  const stacks = useMemo(() => packStacks(main), [main]);
  const sideStacks = useMemo(() => packStacks(side), [side]);
  const key = info.keyCard ?? pickKeyCard(main);
  const colors = manaColors(main.flatMap((c) => c.mana ?? []));
  const n = (cs: DeckCard[]) => cs.reduce((a, c) => a + c.qty, 0);

  return (
    <div className="dv-vis">
      <aside className="dv-rail">
        <div className="dv-art">{key && <img src={cardArtUrl(key)} alt="" />}</div>
        <div className="dv-head">
          <div className="dv-title">{info.title}</div>
          <div className="dv-meta">
            <ColorSymbols colors={colors} />
            {info.player && <span>{info.player}</span>}
            {info.finish && <span className="dv-finish">{info.finish}</span>}
          </div>
          {info.line && (
            <div className="dv-line">
              {info.line.split(' · ').map((part, i) => (
                <span key={i}>
                  {i > 0 && ' · '}
                  <span className="nowrap">{part}</span>
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="dv-counts">
          {groups.map((g) => (
            <Row key={g.group} k={g.group} v={n(g.cards)} />
          ))}
          <Row k="Main · SB" v={`${n(main)} · ${n(side)}`} dim />
        </div>
        <Curve cards={main} />
        {actions && <div className="dv-actions">{actions}</div>}
      </aside>
      <div className="dv-cards">
        <Grid count={stacks.length} min={112}>
          {stacks.map((st, i) => (
            <Stack key={i} cards={st} highlight={highlight} />
          ))}
        </Grid>
        {sideStacks.length > 0 && (
          <section className="dv-side">
            <div className="label">
              Sideboard <span className="dim">{n(side)}</span>
            </div>
            <Grid count={sideStacks.length} min={80} small>
              {sideStacks.map((st, i) => (
                <Stack key={i} cards={st} highlight={highlight} />
              ))}
            </Grid>
          </section>
        )}
      </div>
    </div>
  );
}

const MAX_STACK = 190;

/**
 * Stacks in as many columns as fit at `min` px each, but evened out so the last row isn't a
 * lone straggler (19 stacks in 9 columns → 7 + 7 + 5 rather than 9 + 9 + 1).
 */
function Grid({ count, min, small, children }: { count: number; min: number; small?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const gap = small ? 8 : 10;
  const fit = Math.max(1, Math.floor((width + gap) / (min + gap)));
  const rows = Math.ceil(count / fit);
  const cols = Math.max(1, Math.ceil(count / rows));
  return (
    <div ref={ref} className={`dv-grid ${small ? 'small' : ''}`} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, ${MAX_STACK}px))` }}>
      {children}
    </div>
  );
}

function Row({ k, v, dim }: { k: TypeGroup | string; v: number | string; dim?: boolean }) {
  return (
    <>
      <span className={dim ? 'muted' : 'dim'}>{k}</span>
      <span className={dim ? 'muted' : ''}>{v}</span>
    </>
  );
}

/** Up to 4 cards overlapping so only the name bars of all but the last show. */
function Stack({ cards, highlight }: { cards: DeckCard[]; highlight?: Set<string> }) {
  const copies = cards.flatMap((c) => Array.from({ length: c.qty }, () => c));
  return (
    <div className="dv-stack" title={cards.map((c) => `${c.qty} ${c.name}`).join('\n')}>
      {copies.map((c, i) => (
        <StackCard key={i} card={c} hit={highlight?.has(c.name)} />
      ))}
    </div>
  );
}

function StackCard({ card, hit }: { card: DeckCard; hit?: boolean }) {
  const [failed, setFailed] = useState(false);
  return (
    <CardName name={card.name} className={`dv-card ${hit ? 'hit' : ''}`}>
      {failed ? (
        <span className="dv-blank">{card.name}</span>
      ) : (
        <img src={cardImageUrl(card.name)} alt={card.name} loading="lazy" onError={() => setFailed(true)} />
      )}
    </CardName>
  );
}

/** Non-land cards by mana value, 6+ pooled. */
function Curve({ cards }: { cards: DeckCard[] }) {
  const bins = [0, 0, 0, 0, 0, 0, 0];
  for (const c of cards) {
    const i = Math.min(6, Math.max(0, Math.floor(c.cmc)));
    if (c.group !== 'Lands') bins[i] = (bins[i] ?? 0) + c.qty;
  }
  const max = Math.max(1, ...bins);
  return (
    <div className="dv-curve">
      {bins.map((v, i) => (
        <div key={i}>
          <span className="dim">{v || ''}</span>
          <i className={v ? '' : 'zero'} style={{ height: `${(v / max) * 56}px` }} />
          <span>{i === 6 ? '6+' : i}</span>
        </div>
      ))}
    </div>
  );
}

/** The list's headline card: the most-played creature or planeswalker (else spell), costliest on ties. */
export function pickKeyCard(main: DeckCard[]): string | null {
  const rank = (c: DeckCard) => (c.group === 'Creatures' || c.group === 'Planeswalkers' ? 1 : 0);
  const pool = main.filter((c) => c.group !== 'Lands');
  pool.sort((a, b) => rank(b) - rank(a) || b.qty - a.qty || b.cmc - a.cmc);
  return pool[0]?.name ?? main[0]?.name ?? null;
}
