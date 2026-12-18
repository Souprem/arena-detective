import { groupByType, type TypedCard } from './cardTypes';

const STACK_SIZE = 4;

/**
 * Packs a list into stacks of up to 4 cards. Each type section (Creatures, Instants, …, Lands)
 * is packed on its own, in mana-value order, so a stack never mixes types; a name's copies stay
 * together (first stack with room), except a 5+ pile like basics, which fills stacks of 4.
 */
export function packStacks<T extends TypedCard & { qty: number }>(cards: T[]): T[][] {
  const out: T[][] = [];
  for (const g of groupByType(cards)) {
    const piles: Array<{ cards: T[]; n: number }> = [];
    for (const c of g.cards) {
      let left = c.qty;
      while (left >= STACK_SIZE) {
        piles.push({ cards: [{ ...c, qty: STACK_SIZE }], n: STACK_SIZE });
        left -= STACK_SIZE;
      }
      if (!left) continue;
      const pile = piles.find((p) => p.n + left <= STACK_SIZE);
      if (pile) {
        pile.cards.push({ ...c, qty: left });
        pile.n += left;
      } else piles.push({ cards: [{ ...c, qty: left }], n: left });
    }
    out.push(...piles.map((p) => p.cards));
  }
  return out;
}
