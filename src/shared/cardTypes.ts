/** Decklist sections, in display order. */
export const TYPE_GROUPS = ['Creatures', 'Planeswalkers', 'Battles', 'Instants', 'Sorceries', 'Artifacts', 'Enchantments', 'Lands', 'Other'] as const;
export type TypeGroup = (typeof TYPE_GROUPS)[number];

/** Arena CardType enum values -> one section. Creature wins over Artifact/Enchantment/Land. */
export function typeGroup(types: number[]): TypeGroup {
  const has = (t: number) => types.includes(t);
  if (has(2)) return 'Creatures';
  if (has(8)) return 'Planeswalkers';
  if (has(14)) return 'Battles';
  if (has(5)) return 'Lands';
  if (has(4)) return 'Instants';
  if (has(10)) return 'Sorceries';
  if (has(1)) return 'Artifacts';
  if (has(3)) return 'Enchantments';
  return 'Other';
}

export interface TypedCard {
  name: string;
  group: TypeGroup;
  cmc: number;
}

/** Splits a decklist into type sections, each sorted by mana value then name. */
export function groupByType<T extends TypedCard>(cards: T[]): Array<{ group: TypeGroup; cards: T[] }> {
  return TYPE_GROUPS.map((group) => ({
    group,
    cards: cards.filter((c) => c.group === group).sort((a, b) => a.cmc - b.cmc || a.name.localeCompare(b.name)),
  })).filter((g) => g.cards.length > 0);
}
