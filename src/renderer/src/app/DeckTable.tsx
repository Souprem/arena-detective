import { Fragment, useState } from 'react';
import type { DeckListView, DeckStats } from '../../../shared/ipc';
import { clock, formatLabel, pct, record } from '../ui/format';
import { useData } from '../ui/hooks';

/**
 * Decks with each version nested underneath. With `expandable`, clicking a deck opens its
 * latest list and the archetype override editor.
 */
export function DeckTable({ decks, expandable = false }: { decks: DeckStats[]; expandable?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!decks.length) {
    return (
      <div className="empty">
        <b>No Bo3 matches yet</b>
        Play a Traditional (Bo3) Standard or Explorer match and it will show up here.
      </div>
    );
  }
  return (
    <table className="data">
      <thead>
        <tr>
          <th>Deck</th>
          <th>Archetype</th>
          <th>Format</th>
          <th className="num">Matches</th>
          <th className="num">Win %</th>
          <th className="num">Games</th>
          <th className="num">Last played</th>
        </tr>
      </thead>
      <tbody>
        {decks.map((d) => {
          const isOpen = open === d.deckId;
          const latest = d.versions.at(-1);
          return (
            <Fragment key={d.deckId}>
              <tr className={expandable ? 'clickable' : ''} onClick={() => expandable && setOpen(isOpen ? null : d.deckId)}>
                <td style={{ fontWeight: 500 }}>
                  {expandable && <span className="muted mono" style={{ marginRight: 6 }}>{isOpen ? '▾' : '▸'}</span>}
                  {d.name}
                </td>
                <td className="dim">
                  {d.archetype ?? <span className="muted">Unlabelled</span>}
                  {d.archetypeOverride && <span className="muted mono" style={{ marginLeft: 6, fontSize: 10 }}>EDITED</span>}
                </td>
                <td className="dim">{d.formats.map(formatLabel).join(', ')}</td>
                <td className="num">{record(d.matches)}</td>
                <td className="num">{pct(d.matches.winrate)}<span className="muted">%</span></td>
                <td className="num dim">{record(d.games)}</td>
                <td className="num muted">{clock(d.lastPlayed)}</td>
              </tr>
              {d.versions.length > 1 &&
                [...d.versions].reverse().map((v) => (
                  <tr className="sub" key={v.versionId}>
                    <td style={{ paddingLeft: expandable ? 30 : 18 }} className="mono">
                      └ v{v.versionNo}
                      {v === latest && <span className="muted"> · current</span>}
                    </td>
                    <td />
                    <td />
                    <td className="num">{record(v.matches)}</td>
                    <td className="num">{pct(v.matches.winrate)}<span className="muted">%</span></td>
                    <td className="num">{record(v.games)}</td>
                    <td className="num muted">{clock(v.firstSeen)}</td>
                  </tr>
                ))}
              {isOpen && latest && (
                <tr>
                  <td colSpan={7} style={{ padding: 0 }}>
                    <DeckDetail deck={d} versionId={latest.versionId} />
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}


function DeckDetail({ deck, versionId }: { deck: DeckStats; versionId: number }) {
  const list = useData<DeckListView>(() => window.api.getDeckList(versionId), [versionId]);
  const [draft, setDraft] = useState(deck.archetypeOverride ?? '');
  const save = () => window.api.setArchetypeOverride(deck.deckId, draft.trim() || null);
  return (
    <div className="deck-detail" onClick={(e) => e.stopPropagation()}>
      <div>
        <div className="label" style={{ marginBottom: 8 }}>Main · {list?.main.reduce((a, c) => a + c.qty, 0) ?? '…'}</div>
        <div className="decklist">
          {list?.main.map((c) => (
            <div key={c.name}><span className="q">{c.qty}</span>{c.name}</div>
          ))}
        </div>
      </div>
      <div style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
        <div>
          <div className="label" style={{ marginBottom: 8 }}>Archetype</div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              className="inline-input"
              placeholder={deck.archetypeAuto ?? 'e.g. Orzhov Lifegain'}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && save()}
            />
            <button className="btn" onClick={save}>Save</button>
            {deck.archetypeOverride && (
              <button className="btn" onClick={() => (setDraft(''), window.api.setArchetypeOverride(deck.deckId, null))}>Reset</button>
            )}
          </div>
          <div className="muted hint" style={{ marginTop: 6 }}>
            Auto: {deck.archetypeAuto ?? 'no close match in the archive yet'}
          </div>
        </div>
        {list && list.side.length > 0 && (
          <div>
            <div className="label" style={{ marginBottom: 8 }}>Sideboard · {list.side.reduce((a, c) => a + c.qty, 0)}</div>
            <div className="decklist">
              {list.side.map((c) => (
                <div key={c.name}><span className="q">{c.qty}</span>{c.name}</div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
