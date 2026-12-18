import { describe, expect, it } from 'vitest';
import { manaSymbols } from '../src/core/cards/arenaCardDb';

describe('manaSymbols', () => {
  it("splits Arena's mana text into symbols, unwrapping hybrids", () => {
    expect(manaSymbols('o2oGoG')).toEqual(['2', 'G', 'G']);
    expect(manaSymbols('o1oGo(G/W/P)oW')).toEqual(['1', 'G', 'G/W/P', 'W']);
    expect(manaSymbols('o(2/B)o(2/R)')).toEqual(['2/B', '2/R']);
    expect(manaSymbols(null)).toEqual([]);
  });
});
