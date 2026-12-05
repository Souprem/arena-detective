import { describe, expect, it } from 'vitest';
import { finishTier } from '../src/core/archive/weights';

describe('finishTier', () => {
  it.each([
    ['1st', 'win'], ['1', 'win'], ['1st (8-1)', 'win'],
    ['2nd', 'top8'], ['2', 'top8'], ['3-4', 'top8'], ['5-8', 'top8'], ['Top 4', 'top8'], ['Top 8', 'top8'],
    ['Top4 (6-2)', 'top8'], ['Top8 (5-2)', 'top8'], ['7th', 'top8'],
    ['5-0', 'league'],
    ['9th', 'other'], ['9-16', 'other'], ['10th', 'other'], ['17-32', 'other'], ['4-1', 'other'], [null, 'other'], ['', 'other'],
  ] as const)('%s → %s', (f, tier) => expect(finishTier(f)).toBe(tier));
});
