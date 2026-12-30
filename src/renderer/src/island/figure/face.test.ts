/** What a face shows for a moment, on top of any face at rest. */
import { describe, expect, it } from 'vitest';
import { pose } from './body';
import { figure } from './figure';
import { specOf, type Look } from './look';
import { palette } from './palette';
import type { Dir, Expression } from './types';

const draw = (mouth: Look['mouth'], dir: Dir, face: Expression, more: Look = {}): string => {
  const spec = specOf({ masc: true, skin: '#eebd94', hair: 'Buzz cut', eyes: 'Calm', mouth, ...more });
  return Buffer.from(figure(spec, dir, pose('stand', 0), { pal: palette(spec.c, {}, false), face }).px).toString('base64');
};
const MOUTHS = ['neutral', 'stern', 'smile', 'grin'] as const;

describe('a face', () => {
  it('at rest there are four from the front, and from the side a smile or none', () => {
    expect(new Set(MOUTHS.map((m) => draw(m, 'f', 'neutral'))).size).toBe(4);
    for (const d of ['l', 'r'] as const) {
      expect(draw('stern', d, 'neutral')).toBe(draw('neutral', d, 'neutral'));
      expect(draw('grin', d, 'neutral')).toBe(draw('smile', d, 'neutral'));
      expect(draw('smile', d, 'neutral')).not.toBe(draw('neutral', d, 'neutral'));
    }
  });
  it.each(['f', 'l', 'r'] as const)('for a moment looks the same whatever it is at rest (%s)', (d) => {
    const all = (['happy', 'sad', 'surprised', 'shy', 'sleepy'] as const).map((face) => {
      const drawn = MOUTHS.map((m) => draw(m, d, face));
      expect(new Set(drawn).size, face).toBe(1);
      for (const m of MOUTHS) expect(drawn[0], `${face} over ${m}`).not.toBe(draw(m, d, 'neutral'));
      return drawn[0];
    });
    expect(new Set(all).size).toBe(all.length);
  });
  it('the player still smiles unless they choose otherwise', () => {
    expect(specOf({ hair: 'Bob' }).mouth).toBe('smile');
  });
});
