/**
 * The call bar on the island is the last strip of the page (T845). A tip that
 * opens below its buttons made the page scroll while the pointer rested on
 * "Hang up": a scrollbar came in and pushed the picture aside.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('../screens/VoiceCallScreen.module.css', import.meta.url)), 'utf8');
const rule = (selector: string): string => css.split(`${selector} {`)[1]?.split('}')[0].replace(/\s+/g, ' ') ?? '';
const BAR = ":root[data-home-view='island'] .artChrome [data-tip]";

describe('tips of the call bar on the island', () => {
  it('open above the buttons', () => {
    expect(rule(`${BAR}::after`)).toContain('top: auto; bottom: calc(100% + 6px);');
  });

  it('the last one grows inward', () => {
    expect(rule(`${BAR}:last-child::after`)).toContain('left: auto; right: 0; transform: none;');
  });
});
