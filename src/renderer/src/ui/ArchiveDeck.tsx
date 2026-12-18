import { useEffect, useState } from 'react';
import { arenaExport } from '../../../shared/deckExport';
import type { DeckCard, ListDeck } from '../../../shared/ipc';
import { DeckList, SideList } from './DeckList';
import { DeckView, type VisualDeckInfo } from './VisualDeck';

/** An archive list's full 75 (fetched on mount) with Copy for Arena and a link to its source page. */
export function ArchiveDeck({ l }: { l: { id: number; url: string; site: string } }) {
  const [deck, setDeck] = useState<ListDeck | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let alive = true;
    window.api.getArchiveDeck(l.id).then((d) => alive && setDeck(d));
    return () => {
      alive = false;
    };
  }, [l.id]);
  if (!deck) return <div className="meta-deck muted small">Loading…</div>;
  const n = (cs: DeckCard[]) => cs.reduce((a, c) => a + c.qty, 0);
  const copy = async () => {
    await navigator.clipboard.writeText(arenaExport(deck));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const actions = (
    <>
      <button className="btn" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy for Arena'}</button>
      <button className="btn" onClick={() => window.api.openExternal(l.url)}>Open on {siteLabel(l.site)} ↗</button>
    </>
  );
  return (
    <div className="meta-deck">
      <DeckView
        main={deck.main}
        side={deck.side}
        info={archiveDeckInfo(deck)}
        actions={actions}
        text={
          <div className="deck-cols">
            <DeckList cards={deck.main} title={(g, k) => <div className="group-label">{g} <span>{k}</span></div>} />
            {deck.side.length > 0 && (
              <div className="deck-group">
                <div className="group-label">Sideboard <span>{n(deck.side)}</span></div>
                <SideList cards={deck.side} />
              </div>
            )}
          </div>
        }
      />
    </div>
  );
}

/** Header for an archive list's visual view. */
export function archiveDeckInfo(d: ListDeck): VisualDeckInfo {
  return {
    title: d.archetype,
    player: d.player,
    finish: d.finish ? finishLabel(d.finish) : null,
    line: [d.eventName, d.eventDate].filter(Boolean).join(' · ') || null,
  };
}

export const siteLabel = (site: string) => (site === 'mtgo' ? 'MTGO.com' : 'MTGTop8');

/** "1" → "1st" (mtgtop8 places), others as the site wrote them ("Top 8", "5-0", "9-16"). */
export function finishLabel(f: string | null): string {
  const s = (f ?? '').trim();
  if (!/^\d+$/.test(s)) return s || '—';
  const n = Number(s);
  return `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
}
