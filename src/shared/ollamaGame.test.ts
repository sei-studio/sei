import { describe, expect, it } from 'vitest';
import { ollamaGameLine } from './ollamaGame';

const tr = (s: string, p?: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(p?.[k]));

describe('ollamaGameLine (T891)', () => {
  it('says the number in steps of five', () => {
    expect(ollamaGameLine(tr, 'slow', 53)).toBe("Your Ollama model is slow in games: one answer takes about 55 seconds. Pick a smaller model in Playtime, or switch to Sei's free AI.");
  });
  it('without a number, or with one that means nothing any more, it is just too slow', () => {
    for (const n of [undefined, 121, 900]) expect(ollamaGameLine(tr, 'slow', n)).toMatch(/^Your Ollama model is too slow for games\./);
  });
});
