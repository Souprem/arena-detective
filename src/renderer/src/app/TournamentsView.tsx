import { useEffect, useMemo, useRef, useState } from 'react';
import type { MetaEvent, MetaEventsView, MetaQuery } from '../../../shared/ipc';
import { ArchiveDeck, finishLabel, siteLabel } from '../ui/ArchiveDeck';
import { useData } from '../ui/hooks';
import { KeyArt } from '../ui/KeyArt';
import { ColorSymbols } from '../overlay/ManaCost';
import { DetailSheet } from '../ui/DetailSheet';

const STRIP_SLOTS = 8;
/** Border for the podium places; 3 covers both shared 3rds ("Top 4", "3-4"). */
const PODIUM: Record<number, string> = { 1: 'gold', 2: 'silver', 3: 'bronze' };

/** Meta page, Tournaments tab: the window's events on the left, the picked one's standings on the right. */
export function TournamentsView({ q, onArchetype }: { q: MetaQuery; onArchetype: (name: string) => void }) {
  const d = useData<MetaEventsView>(() => window.api.getMetaEvents(q), [q.format, q.window, q.source]);
  const [showLeagues, setShowLeagues] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  /** Narrow windows only: whether the picked event's sheet is open. */
  const [sheet, setSheet] = useState(false);
  /** A list picked from an event's art strip; `n` makes a repeat click on the same tile scroll again. */
  const [focus, setFocus] = useState<{ id: number; n: number } | null>(null);
  const all = d?.events ?? [];
  const leagueDays = all.filter((e) => e.league).length;
  const events = useMemo(() => all.filter((e) => showLeagues || !e.league), [all, showLeagues]);
  const selected = events.find((e) => e.key === picked) ?? events[0] ?? null;

  if (!d) return null;
  if (!all.length) {
    return (
      <section className="card">
        <div className="empty">
          <b>No events in this window</b>
          Lists arrive with the archive sync (see Archive).
        </div>
      </section>
    );
  }
  const colors = d.colors;
  return (
    <div className="meta-grid ev-grid">
      <section className="card panel">
        <div className="panel-head">
          <span className="label">Events · {all.length - leagueDays}</span>
          {leagueDays > 0 && (
            <button className="text-btn small mono" onClick={() => setShowLeagues(!showLeagues)}>
              {showLeagues ? 'Hide leagues' : `Show leagues (${leagueDays} days)`}
            </button>
          )}
        </div>
        <div className="ev-list">
          {events.map((e) => (
            <EventRow
              key={e.key}
              e={e} colors={colors} keyCards={d.keyCards} on={e.key === selected?.key} onPick={() => (setPicked(e.key), setFocus(null), setSheet(true))}
              onPickList={(id) => (setPicked(e.key), setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 })), setSheet(true))}
            />
          ))}
        </div>
      </section>
      {selected && (
        <DetailSheet open={sheet} onClose={() => setSheet(false)}>
          <EventPanel key={selected.key} e={selected} colors={colors} focus={focus} onArchetype={onArchetype} />
        </DetailSheet>
      )}
    </div>
  );
}

function EventRow({
  e,
  colors,
  keyCards,
  on,
  onPick,
  onPickList,
}: {
  e: MetaEvent;
  colors: Record<string, string>;
  keyCards: Record<string, string | null>;
  on: boolean;
  onPick: () => void;
  onPickList: (id: number) => void;
}) {
  const winner = e.entries[0]?.tier === 'win' ? e.entries[0] : null;
  const top = e.league ? [] : e.entries.filter((x) => x.rank <= 8).slice(0, STRIP_SLOTS);
  return (
    <button className={`ev-row ${on ? 'on' : ''}`} onClick={onPick}>
      <span className="ev-name">{e.name}</span>
      <span className="label">{e.online ? 'MTGO' : 'Paper'}</span>
      <span className="ev-meta mono">
        {dayLabel(e.date)} · {e.entries.length} list{e.entries.length === 1 ? '' : 's'}
        {e.venue && <> · {e.venue}</>}
      </span>
      <span className="ev-winner">
        {winner && (
          <>
            <ColorSymbols colors={colors[winner.archetype] ?? ''} />
            <span>{archetypeLabel(winner.archetype)}</span>
          </>
        )}
      </span>
      {top.length > 0 && (
        <span className="ev-strip">
          {Array.from({ length: STRIP_SLOTS }, (_, i) => {
            const x = top[i];
            return x ? (
              <KeyArt
                key={i}
                card={keyCards[x.archetype] ?? null}
                className={`clickable ${PODIUM[x.rank] ?? ''}`}
                title={`${finishLabel(x.finish)} · ${archetypeLabel(x.archetype)}${x.player ? ` · ${x.player}` : ''}`}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onPickList(x.id);
                }}
              />
            ) : (
              <span key={i} className="key-art blank" />
            );
          })}
        </span>
      )}
    </button>
  );
}

function EventPanel({
  e,
  colors,
  focus,
  onArchetype,
}: {
  e: MetaEvent;
  colors: Record<string, string>;
  focus: { id: number; n: number } | null;
  onArchetype: (name: string) => void;
}) {
  const [open, setOpen] = useState<number | null>(focus?.id ?? (e.entries[0]?.tier === 'win' ? e.entries[0].id : null));
  const rows = useRef(new Map<number, HTMLDivElement>());
  // A list picked from the art strip: open it and bring it into view.
  useEffect(() => {
    if (!focus) return;
    setOpen(focus.id);
    requestAnimationFrame(() => rows.current.get(focus.id)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }, [focus]);
  return (
    <section className="card panel meta-detail">
      <div className="meta-detail-head">
        <div style={{ minWidth: 0 }}>
          <div className="meta-detail-name">
            <span>{e.name}</span>
          </div>
          <div className="meta-stats">
            <span><b>{dayLabel(e.date)}</b></span>
            <span><b>{e.entries.length}</b> lists</span>
            <span>{e.online ? 'MTGO' : 'Paper'}</span>
            {e.venue && <span>{e.venue}</span>}
          </div>
        </div>
        {e.url && <button className="btn" onClick={() => window.api.openExternal(e.url!)}>{siteLabel(e.site)} ↗</button>}
      </div>
      <div className="meta-lists">
        {e.entries.map((x) => (
          <div key={x.id} ref={(el) => void (el ? rows.current.set(x.id, el) : rows.current.delete(x.id))}>
            <button className={`meta-list ev-standing ${open === x.id ? 'on' : ''}`} onClick={() => setOpen(open === x.id ? null : x.id)}>
              <span className={`chip ${x.tier === 'win' ? 'accent' : ''}`}>{finishLabel(x.finish)}</span>
              <span className="ev">{x.player ?? <span className="muted">—</span>}</span>
              <span
                className="ev-arch"
                title={`Open ${archetypeLabel(x.archetype)} on the Archetypes tab`}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onArchetype(x.archetype);
                }}
              >
                <ColorSymbols colors={colors[x.archetype] ?? ''} />
                <span className={x.archetype === 'Unknown' ? 'muted' : ''}>{archetypeLabel(x.archetype)}</span>
              </span>
              <span className="muted">{open === x.id ? '▾' : '›'}</span>
            </button>
            {open === x.id && <ArchiveDeck l={x} />}
          </div>
        ))}
      </div>
    </section>
  );
}

const archetypeLabel = (a: string) => (a === 'Unknown' ? 'Unnamed' : a);

/** "2026-12-06" → "Sun 6 Dec". */
function dayLabel(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
