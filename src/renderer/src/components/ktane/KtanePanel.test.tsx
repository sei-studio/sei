/**
 * KtanePanel (261227): the lines the player has to see before and during a
 * bomb. Rendered to markup, so no DOM is needed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.hoisted(() => {
  const g = globalThis as unknown as { window?: unknown };
  g.window = new Proxy(
    { sei: new Proxy({}, { get: () => () => () => undefined }), localStorage: { getItem: () => null, setItem: () => undefined } },
    { get: (t, k) => (k in t ? (t as Record<PropertyKey, unknown>)[k] : (globalThis as Record<PropertyKey, unknown>)[k]) },
  );
});

import { KtanePanelView, modelNoteDue } from './KtanePanel';
import { emptySheet, type KtaneSheet } from '@shared/ktaneSheet';
import type { KtaneState } from '@shared/ktaneIpc';

const live = (over: Partial<KtaneSheet> = {}, state: Partial<KtaneState> = {}): KtaneState => ({
  characterId: 'sui',
  active: true,
  startedAt: 1,
  modelThinks: true,
  sheet: { ...emptySheet(), ...over },
  totals: { bombs: 1, defused: 0, exploded: 0, modulesSolved: 0, strikes: 0 },
  ...state,
});

const html = (session: KtaneState | null, props: { modelNote?: boolean } = {}): string =>
  renderToStaticMarkup(<KtanePanelView characterId="sui" name="Sui" session={session} starting={false} error={null} onCall={false} {...props} />);

afterEach(() => vi.restoreAllMocks());

describe('KtanePanel', () => {
  it('says the game has to be in English, before the start and during the bomb', () => {
    const line = 'Set the game&#x27;s language to English. Sui&#x27;s manual only fits the English version.';
    expect(html(null)).toContain(line);
    expect(html(live())).toContain(line);
  });

  it('says how a finished bomb ended', () => {
    expect(html(live({ ended: 'defused' }))).toContain('Bomb 1, defused');
    expect(html(live({ ended: 'exploded', bomb: 2 }))).toContain('Bomb 2, exploded');
    expect(html(live())).not.toContain('defused');
  });

  it('says once that the model answers without thinking first', () => {
    const line = 'answers without thinking it through first';
    expect(html(live(), { modelNote: true })).toContain(line);
    expect(html(live())).not.toContain(line);
    const seen = new Map<string, string>();
    const store = { getItem: (k: string) => seen.get(k) ?? null, setItem: (k: string, v: string) => void seen.set(k, v) };
    expect(modelNoteDue(live({}, { modelThinks: true }), store)).toBe(false);
    expect(modelNoteDue(live({}, { modelThinks: false, startedAt: 5 }), store)).toBe(true);
    expect(modelNoteDue(live({}, { modelThinks: false, startedAt: 5 }), store)).toBe(true); // the same session, panel reopened
    expect(modelNoteDue(live({}, { modelThinks: false, startedAt: 9 }), store)).toBe(false); // the next one
    expect(modelNoteDue(null, store)).toBe(false);
  });

  it('shows module names as words', () => {
    const out = html(live({ module: 'whos_on_first', solved: ['wire_sequence', 'wires'] }));
    expect(out).toContain('whos on first');
    expect(out).toContain('wire sequence, wires');
  });
});
