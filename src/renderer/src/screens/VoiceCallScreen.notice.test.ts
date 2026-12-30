/**
 * T864: a call notice can be the only explanation of a failed call, and it sits
 * over a picture. Its text must reach 4.5:1 on its box in every theme, whatever
 * is behind it. Her subtitles keep their own look.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const css = read('./VoiceCallScreen.module.css');
const tokens = read('../styles/tokens.css');

/** The last value `prop` gets from the rules with exactly these selectors, in order. */
const value = (source: string, selectors: string[], prop: string): string | undefined =>
  selectors
    .flatMap((sel) => [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === sel))
    .flatMap((m) => [...m[2].matchAll(new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+);`, 'g'))].map((v) => v[1].trim()))
    .at(-1);

const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const lum = (c: number[]): number => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: number[], b: number[]): number => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('the call notice can be read over the picture', () => {
  it.each(['ice', 'midnight', 'acorn', 'mint'])('%s: at least 4.5:1 on black and on white', (theme) => {
    const token = (v: string): number[] => rgb(value(tokens, [`:root[data-theme="${theme}"]`], v)!);
    const color = value(css, ['.captionNotice', '.captionsOnArt', '.captionNotice.captionsOnArt'], 'color')!;
    const box = value(css, ['.captionsOnArt', '.captionNotice.captionsOnArt'], 'background')!;
    const [, fill, pct] = /color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, transparent\)/.exec(box)!;
    const text = token(/var\((--[\w-]+)\)/.exec(color)![1]);
    for (const behind of [0, 255]) {
      const under = token(fill).map((v) => (v * Number(pct) + behind * (100 - Number(pct))) / 100);
      expect(contrast(text, under)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('her subtitles keep their box and colours', () => {
    expect(value(css, ['.captionsOnArt'], 'background')).toBe('color-mix(in srgb, var(--window) 78%, transparent)');
    expect(value(css, ['.captionCompanion'], 'color')).toBe('var(--text)');
    expect(value(css, ['.captionUser'], 'color')).toBe('var(--muted)');
  });
});
