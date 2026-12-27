/**
 * The overlay's mute button says in words what its dot shows (261228, T853).
 * The overlay's state arrives by push and its buttons show on hover, neither
 * of which server rendering runs, so the first two states (the pushed one,
 * then `hovered`) are seeded here.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = { sei: {}, innerWidth: 300, innerHeight: 300, addEventListener: () => {} };
  return { seeds: [] as unknown[] };
});
vi.mock('react', async (orig) => {
  const real = await orig<typeof import('react')>();
  const useState = (init: unknown): unknown => real.useState(h.seeds.length ? h.seeds.shift() : init);
  return { ...real, useState };
});
vi.mock('./lib/avatar/AvatarView', () => ({ AvatarView: () => null }));
vi.mock('./components/PixelPortrait', () => ({ PixelPortrait: () => null }));

import { CallOverlay } from './CallOverlay';

const label = (over: object): string | undefined => {
  h.seeds = [{ enabled: true, onCall: true, participants: [{ id: 'x', name: 'Sui', speaking: false }], ...over }, true];
  return renderToStaticMarkup(<CallOverlay />).match(/aria-label="((?:Unm|M)ute[^"]*)"/)?.[1];
};

it('names the silent mic on the mute button', () => {
  expect(label({})).toBe('Mute');
  expect(label({ muted: true })).toBe('Unmute');
  expect(label({ micSilent: true })).toBe('Mute. No sound is coming from your microphone.');
});
