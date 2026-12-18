import { useMemo, useState } from 'react';
import { groupByType, TYPE_GROUPS } from '../../../shared/cardTypes';
import type { MetaArchetype, MetaArchetypeView, MetaCard, MetaListRef, MetaQuery, MetaSource, MetaView, MetaWindow } from '../../../shared/ipc';
import { Segmented } from '../ui/Cells';
import { CardName } from '../ui/CardPreview';
import { KeyArt } from '../ui/KeyArt';
import { ColorSymbols, ManaCost } from '../overlay/ManaCost';
import { ArchiveDeck, finishLabel } from '../ui/ArchiveDeck';
import { useData } from '../ui/hooks';
import { TournamentsView } from './TournamentsView';
import { DetailSheet } from '../ui/DetailSheet';

/** Finish weights behind the shares (see core/archive/weights.ts). */
const WEIGHTS_NOTE = 'win 1.6 · top 8 1.3 · 5-0 1.0 · other 0.8';
/** Cards played by fewer of an archetype's lists than this are flex slots. */
const CORE_RATE = 0.8;
const TABLE_ROWS = 30;

export type MetaTab = 'archetypes' | 'tournaments';

/** View switch and filters for the Meta page, shown in the top bar. */
export function MetaFilters({ q, onChange, tab, onTab }: { q: MetaQuery; onChange: (q: MetaQuery) => void; tab: MetaTab; onTab: (t: MetaTab) => void }) {
  return (
    <>
      <Segmented<MetaTab> value={tab} options={[['archetypes', 'Archetypes'], ['tournaments', 'Tournaments']]} onChange={onTab} />
      <Segmented<MetaQuery['format']> value={q.format} options={[['standard', 'Standard'], ['pioneer', 'Pioneer']]} onChange={(format) => onChange({ ...q, format })} />
      <Segmented<string>
        value={String(q.window)}
        options={[['7', '7d'], ['14', '14d'], ['30', '30d']]}
        onChange={(w) => onChange({ ...q, window: Number(w) as MetaWindow })}
      />
      <Segmented<MetaSource> value={q.source} options={[['all', 'All'], ['mtgo', 'MTGO'], ['paper', 'Paper']]} onChange={(source) => onChange({ ...q, source })} />
    </>
  );
}

export function MetaPage({ q, tab, onTab }: { q: MetaQuery; tab: MetaTab; onTab: (t: MetaTab) => void }) {
  const meta = useData<MetaView>(() => window.api.getMeta(q), [q.format, q.window, q.source]);
  const [picked, setPicked] = useState<string | null>(null);
  /** Narrow windows only: whether the picked archetype's sheet is open. */
  const [sheet, setSheet] = useState(false);
  const pick = (name: string) => (setPicked(name), setSheet(true));
  const rows = useMemo(() => {
    const xs = meta?.archetypes ?? [];
    // Lists no archetype fits go last, whatever their share.
    return [...xs.filter((a) => a.name !== 'Unknown'), ...xs.filter((a) => a.name === 'Unknown')].slice(0, TABLE_ROWS);
  }, [meta]);
  // A pick from the Tournaments tab may sit below the table's cut.
  const selected = meta?.archetypes.find((a) => a.name === picked) ?? rows[0] ?? null;

  if (tab === 'tournaments') return <TournamentsView q={q} onArchetype={(name) => (pick(name), onTab('archetypes'))} />;
  if (!meta) return null;
  if (!meta.lists) {
    return (
      <section className="card">
        <div className="empty">
          <b>No lists in this window</b>
          Lists arrive with the archive sync (see Archive).
        </div>
      </section>
    );
  }
  return (
    <>
      <Kpis meta={meta} />
      <div className="meta-grid">
        <section className="card panel">
          <div className="panel-head">
            <span className="label">Archetypes · finish-weighted share</span>
            <span className="mono muted small">{WEIGHTS_NOTE}</span>
          </div>
          <ArchetypeTable rows={rows} selected={selected?.name ?? null} onPick={pick} />
        </section>
        {selected && (
          <DetailSheet open={sheet} onClose={() => setSheet(false)}>
            <ArchetypePanel key={`${q.format}${q.window}${q.source}${selected.name}`} q={q} a={selected} />
          </DetailSheet>
        )}
      </div>
    </>
  );
}

function Kpis({ meta }: { meta: MetaView }) {
  const named = meta.archetypes.filter((a) => a.name !== 'Unknown');
  const top = named[0];
  const rising = [...named].filter((a) => a.delta !== null && a.lists >= 10).sort((a, b) => b.delta! - a.delta!)[0];
  const mostWins = [...named].sort((a, b) => b.wins - a.wins || b.top8 - a.top8)[0];
  return (
    <section className="card kpis">
      <div className="kpi">
        <span className="label">Lists</span>
        <span className="value">{meta.lists.toLocaleString()}</span>
        <span className="sub"><span>{meta.events} events · {meta.window} days</span></span>
      </div>
      <div className="kpi">
        <span className="label">Top archetype</span>
        <span className="value text">{top?.name ?? '—'}</span>
        <span className="sub"><span>{top ? `${pct1(top.share)}% share` : ''}</span></span>
      </div>
      <div className="kpi">
        <span className="label">Rising</span>
        <span className="value text">{rising && rising.delta! > 0 ? rising.name : '—'}</span>
        <span className="sub">{rising && rising.delta! > 0 && <span className="win">+{pct1(rising.delta!)} pts last 7 days</span>}</span>
      </div>
      <div className="kpi">
        <span className="label">Most wins</span>
        <span className="value text">{mostWins?.wins ? mostWins.name : '—'}</span>
        <span className="sub"><span>{mostWins?.wins ? `${mostWins.wins} wins · ${mostWins.top8} top 8s` : ''}</span></span>
      </div>
    </section>
  );
}

function ArchetypeTable({ rows, selected, onPick }: { rows: MetaArchetype[]; selected: string | null; onPick: (name: string) => void }) {
  const max = Math.max(...rows.map((a) => a.share), 0.0001);
  return (
    <table className="data meta-table">
      <thead>
        <tr>
          <th>Archetype</th>
          <th>Share</th>
          <th className="num" />
          <th className="num" title="Share over the last 7 days minus the 7 days before">Δ 7d</th>
          <th className="num">Lists</th>
          <th className="num">Top 8</th>
          <th className="num">Wins</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((a, i) => (
          <tr key={a.name} className={`clickable ${a.name === selected ? 'on' : ''}`} onClick={() => onPick(a.name)}>
            <td>
              <span className="meta-name">
                <KeyArt card={a.keyCard} />
                <span className={a.name === 'Unknown' ? 'muted' : ''} title={a.name === 'Unknown' ? 'Unnamed' : a.name}>{a.name === 'Unknown' ? 'Unnamed' : a.name}</span>
                <ColorSymbols colors={a.colors} />
              </span>
            </td>
            <td>
              <span className={`share ${i === 0 ? 'top' : ''}`}>
                {Array.from({ length: 20 }, (_, k) => <i key={k} className={k < Math.round((a.share / max) * 20) ? 'on' : ''} />)}
              </span>
            </td>
            <td className="num">{pct1(a.share)}%</td>
            <td className={`num ${deltaClass(a.delta)}`}>{fmtDelta(a.delta)}</td>
            <td className="num dim">{a.lists}</td>
            <td className="num dim">{a.top8}</td>
            <td className="num">{a.wins || <span className="muted">–</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ArchetypePanel({ q, a }: { q: MetaQuery; a: MetaArchetype }) {
  const d = useData<MetaArchetypeView>(() => window.api.getMetaArchetype(q, a.name), [q.format, q.window, q.source, a.name]);
  const [tab, setTab] = useState<'core' | 'lists'>('core');
  return (
    <section className="card panel meta-detail">
      <div className="meta-detail-head">
        <div style={{ minWidth: 0 }}>
          <div className="meta-detail-name">
            <KeyArt card={a.keyCard} big />
            <span>{a.name === 'Unknown' ? 'Unnamed lists' : a.name}</span>
            <ColorSymbols colors={a.colors} />
          </div>
          <div className="meta-stats">
            <span><b>{pct1(a.share)}%</b> share</span>
            <span><b>{a.lists}</b> lists</span>
            <span><b>{a.top8}</b> top 8</span>
            <span><b>{a.wins}</b> wins</span>
            <span><b>{a.leagues}</b> 5-0s</span>
          </div>
        </div>
        <Segmented<'core' | 'lists'> value={tab} options={[['core', 'Core cards'], ['lists', 'Top lists']]} onChange={setTab} />
      </div>
      {!d ? null : tab === 'core' ? <CoreCards d={d} /> : <TopLists lists={d.top} />}
    </section>
  );
}

function CoreCards({ d }: { d: MetaArchetypeView }) {
  // Main deck cards most lists play; the long tail of one-offs is left out.
  const main = d.main.filter((c) => c.playRate >= 0.25 || d.lists < 4);
  const side = d.side.filter((c) => c.playRate >= 0.25).slice(0, 15);
  return (
    <>
      <div className="deck-cols">
        {groupByType(main).map((g) => (
          <div key={g.group} className="deck-group">
            <div className="group-label">{g.group}</div>
            {[...g.cards].sort((x, y) => y.playRate - x.playRate || x.cmc - y.cmc).map((c) => <UsageRow key={c.name} c={c} />)}
          </div>
        ))}
        {side.length > 0 && (
          <div className="deck-group">
            <div className="group-label">Sideboard</div>
            {[...side].sort((x, y) => TYPE_GROUPS.indexOf(x.group) - TYPE_GROUPS.indexOf(y.group) || y.playRate - x.playRate).map((c) => <UsageRow key={c.name} c={c} />)}
          </div>
        )}
      </div>
      <div className="muted small" style={{ marginTop: 6 }}>
        % of {d.lists} lists playing the card · average copies when played · under {CORE_RATE * 100}% dimmed as flex slots
      </div>
    </>
  );
}

function UsageRow({ c }: { c: MetaCard }) {
  return (
    <div className={`usage ${c.playRate < CORE_RATE ? 'flex' : ''}`}>
      <span className="n"><CardName name={c.name} /><ManaCost mana={c.mana} /></span>
      <span className="mono">{Math.round(c.playRate * 100)}%</span>
      <span className="mono">{c.avgCopies.toFixed(1)}</span>
      <span className="usage-bar"><i style={{ width: `${c.playRate * 100}%` }} /></span>
    </div>
  );
}

function TopLists({ lists }: { lists: MetaListRef[] }) {
  const [open, setOpen] = useState<number | null>(lists[0]?.id ?? null);
  return (
    <div className="meta-lists">
      {lists.map((l) => (
        <div key={l.id}>
          <button className={`meta-list ${open === l.id ? 'on' : ''}`} onClick={() => setOpen(open === l.id ? null : l.id)}>
            <span className={`chip ${l.tier === 'win' ? 'accent' : ''}`}>{finishLabel(l.finish)}</span>
            <span className="ev">
              {l.eventName ?? '—'} {l.player && <span className="muted">· {l.player}</span>}
            </span>
            <span className="label">{l.online ? 'MTGO' : 'Paper'}</span>
            <span className="mono muted small">{l.eventDate?.slice(5).replace('-', '/')}</span>
            <span className="muted">{open === l.id ? '▾' : '›'}</span>
          </button>
          {open === l.id && <ArchiveDeck l={l} />}
        </div>
      ))}
    </div>
  );
}

const pct1 = (x: number) => (x * 100).toFixed(1);
/** Percentage points with a sign; "0.0" rather than "-0.0". */
function fmtDelta(d: number | null): string {
  if (d === null) return '—';
  const v = Math.round(d * 1000) / 10;
  return v === 0 ? '0.0' : `${v > 0 ? '+' : ''}${v.toFixed(1)}`;
}
const deltaClass = (d: number | null) => (d === null || Math.abs(d) < 0.005 ? 'muted' : d > 0 ? 'win' : 'loss');
