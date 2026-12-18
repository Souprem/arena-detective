import { describe, expect, it } from 'vitest';
import { packStacks } from '../src/shared/deckStacks';
import type { TypeGroup } from '../src/shared/cardTypes';

const c = (name: string, qty: number, group: TypeGroup, cmc = 1) => ({ name, qty, group, cmc });
const show = (st: ReturnType<typeof packStacks>) => st.map((p) => p.map((x) => `${x.qty} ${x.name}`).join(' + '));

describe('packStacks', () => {
  it('fills stacks of 4 within a type, never mixing types', () => {
    const out = packStacks([
      c('Axe', 2, 'Instants', 1),
      c('Torch', 4, 'Instants', 1),
      c('Town', 3, 'Instants', 4),
      c('Proft', 1, 'Enchantments', 2),
      c('Fable', 2, 'Enchantments', 3),
      c('Bolt', 1, 'Instants', 1),
    ]);
    expect(show(out)).toEqual(['2 Axe + 1 Bolt', '4 Torch', '3 Town', '1 Proft + 2 Fable']);
  });

  it('keeps a name together unless it has more than 4 copies', () => {
    const out = packStacks([c('Island', 1, 'Lands', 0), c('Mountain', 9, 'Lands', 0), c('Vents', 3, 'Lands', 0)]);
    expect(show(out)).toEqual(['1 Island + 1 Mountain', '4 Mountain', '4 Mountain', '3 Vents']);
  });
});
