import { describe, expect, it } from 'vitest';
import { PARTS } from './parts';
import { houseLine, thingName } from './words';

describe('what they know about their own house', () => {
  it('every part makes one plain sentence', () => {
    for (const p of PARTS.values()) for (const player of [null, 'the player']) {
      const s = houseLine({ slot: p.slot ?? 'yard', part: p.id, ...(p.hard ? { find: 'amber' as const } : {}) }, 'Sui', 'yesterday', player);
      expect(s, p.id).toMatch(/^[A-Z][^.]*\.$/);
      expect(s, p.id).not.toMatch(/undefined|\byour?\b|\ban? an? |\ba [aeiou]|[_~]| s /);
      expect(s.length, p.id).toBeLessThan(120);
    }
  });
  it('names things as one would say them', () => {
    expect(thingName('axe and stump')).toBe('a stump with an axe in it');
    expect(thingName('apples')).toBe('apples');
    expect(thingName('ore block', 'glass')).toBe('an ore block made of blue glass');
    expect(houseLine({ slot: 'roof_top', part: 'old tree' }, 'Sui', 'yesterday', null)).toBe('The tree on top of Sui\'s house has grown.');
    expect(houseLine({ slot: 'wall' }, 'Sui', 'earlier today', null)).toBe('Earlier today Sui painted the walls of Sui\'s house.');
  });
});
