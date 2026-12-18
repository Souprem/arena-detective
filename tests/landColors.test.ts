import { describe, expect, it } from 'vitest';
import { landColors } from '../src/core/cards/arenaCardDb';

describe('landColors', () => {
  it('reads basic land types (Arena SubType ids)', () => {
    expect(landColors([29], [])).toBe('G');
    expect(landColors([43, 49], ['({oT}: Add {oU} or {oR}.)'])).toBe('UR'); // Steam Vents
  });
  it('reads mana abilities, including multi-color and any-color', () => {
    expect(landColors([], ['{oT}: Add {oU} or {oB}.', 'CARDNAME enters tapped unless you control two or fewer other lands.'])).toBe('UB');
    expect(landColors([], ['{oT}: Add {oC}.', '{oT}, Pay 1 life: Add one mana of any color.'])).toBe('WUBRG');
    expect(landColors([], ['{oT}: Add three mana of any one color.'])).toBe('WUBRG');
    expect(landColors([], ['{oT}: Add {oC}.'])).toBe('');
  });
  it('reads fetches: named basic types, or "*" for any basic', () => {
    expect(landColors([], ['{oT}, Pay 1 life, Sacrifice this land: Search your library for a Mountain or Plains card, put it onto the battlefield, then shuffle.'])).toBe('WR');
    expect(landColors([], ['{oT}, Sacrifice CARDNAME: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.'])).toBe('*');
  });
});
