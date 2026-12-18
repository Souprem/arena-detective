import type { ReactNode } from 'react';
import { groupByType, TYPE_GROUPS } from '../../../shared/cardTypes';
import type { DeckCard } from '../../../shared/ipc';
import { ManaCost } from '../overlay/ManaCost';
import { CardName } from './CardPreview';

/**
 * A decklist split into type sections (Creatures, Instants, …, Lands), each sorted by mana
 * value. `highlight` names are drawn in the accent colour (cards the opponent has shown).
 */
export function DeckList({
  cards,
  highlight,
  className = 'deck-rows',
  title,
}: {
  cards: DeckCard[];
  highlight?: Set<string>;
  className?: string;
  title?: (group: string, count: number) => ReactNode;
}) {
  return (
    <>
      {groupByType(cards).map((g) => {
        const n = g.cards.reduce((a, c) => a + c.qty, 0);
        return (
          <div key={g.group} className="deck-group">
            {title ? title(g.group, n) : <div className="label">{g.group} · {n}</div>}
            <div className={className}>
              {g.cards.map((c) => (
                <div key={c.name} className={highlight?.has(c.name) ? 'hit' : ''}>
                  <span className="q">{c.qty}</span>
                  <CardName name={c.name} />
                  <ManaCost mana={c.mana} />
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </>
  );
}

/** Sideboard as one list, ordered by type section then mana value. */
export function SideList({ cards, highlight, className = 'deck-rows' }: { cards: DeckCard[]; highlight?: Set<string>; className?: string }) {
  const order = (c: DeckCard) => TYPE_GROUPS.indexOf(c.group);
  const sorted = [...cards].sort((a, b) => order(a) - order(b) || a.cmc - b.cmc || a.name.localeCompare(b.name));
  return (
    <div className={className}>
      {sorted.map((c) => (
        <div key={c.name} className={highlight?.has(c.name) ? 'hit' : ''}>
          <span className="q">{c.qty}</span>
          <CardName name={c.name} />
          <ManaCost mana={c.mana} />
        </div>
      ))}
    </div>
  );
}
