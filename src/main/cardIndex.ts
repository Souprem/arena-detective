import { canonicalCardName, type ArenaCard } from '../core/cards/arenaCardDb';
import { typeGroup, type TypedCard } from '../shared/cardTypes';

type Info = Omit<TypedCard, 'name'>;

/**
 * Card name -> type section, mana value and mana cost, from Arena's card DB. Used to sort decklists,
 * including scraped ones (paper names are matched by canonical name).
 */
export class CardIndex {
  private byName = new Map<string, Info>();

  constructor(cards: Map<number, ArenaCard>) {
    for (const c of cards.values()) {
      if (c.isToken || c.frontFace !== null) continue;
      const key = canonicalCardName(c.name);
      // Prefer the original over an Alchemy rebalance.
      if (this.byName.has(key) && c.isRebalanced) continue;
      this.byName.set(key, { group: typeGroup(c.types), cmc: c.cmc, mana: c.mana ?? [] });
    }
  }

  info(name: string): Info {
    return this.byName.get(canonicalCardName(name)) ?? { group: 'Other', cmc: 0 };
  }

  typed<T extends { name: string }>(cards: T[]): Array<T & Info> {
    return cards.map((c) => ({ ...c, ...this.info(c.name) }));
  }
}
