/**
 * 261227: opening the move-in sheet asks for nothing. Her face set is baked
 * (paid for) when her desktop room starts, and the room editor still asks
 * for the look it shows. No DOM in this repo's tests: a server render with
 * its effects collected, then run once.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const effects = vi.hoisted(() => [] as Array<() => unknown>);
const sei = vi.hoisted(() => ({
  seilinkPacks: vi.fn(async () => []),
  seilinkRoomGet: vi.fn(async () => null),
  seilinkAnimaPrepare: vi.fn(async (characterId: string) => ({ characterId, state: 'idle' })),
  seilinkAnimaStatus: vi.fn(async (characterId: string) => ({ characterId, state: 'idle' })),
  onSeilinkAnima: vi.fn(() => () => undefined),
  seilinkHostStart: vi.fn(),
  track: vi.fn(),
}));

vi.mock('react', async (original) => {
  const real = await original<typeof import('react')>();
  const useEffect = (fn: () => unknown): void => void effects.push(fn);
  return { ...real, useEffect, default: { ...real, useEffect } };
});
vi.mock('../../lib/ipcClient', () => ({ sei }));
vi.mock('../ModalShell', () => ({
  ModalShell: (p: { children: React.ReactNode }) => <div>{p.children}</div>,
  ModalFooter: (p: { children: React.ReactNode }) => <footer>{p.children}</footer>,
}));

const { MoveInSheet } = await import('./MoveInSheet');
const { useAnimaLook } = await import('../../lib/seilink/useAnimaLook');

/** Mount: render, then run the effects. */
function mount(el: React.ReactElement): void {
  effects.length = 0;
  renderToStaticMarkup(el);
  for (const fn of effects.splice(0)) fn();
}

const CHAR = '3f2f1a34-9b2a-4d86-8f5e-2a1f0c9d7e11';

describe('who asks for her look', () => {
  beforeEach(() => vi.clearAllMocks());

  it('opening the move-in sheet neither bakes nor asks about her look', async () => {
    mount(<MoveInSheet characterId={CHAR} name="Sui" otherName={null} onClose={() => {}} />);
    await new Promise((r) => setTimeout(r, 20));
    // Its effects ran (it loads her room and reports itself shown) ...
    expect(sei.seilinkRoomGet).toHaveBeenCalledWith(CHAR);
    expect(sei.track).toHaveBeenCalledWith('seilink_movein_sheet', expect.objectContaining({ action: 'shown' }));
    // ... and nothing went to the anima client.
    expect(sei.seilinkAnimaPrepare).not.toHaveBeenCalled();
    expect(sei.seilinkAnimaStatus).not.toHaveBeenCalled();
    expect(sei.seilinkHostStart).not.toHaveBeenCalled();
  });

  it('the room editor still asks for it', () => {
    const Editor = (): React.ReactElement => <i>{useAnimaLook(CHAR, 'editor')}</i>;
    mount(<Editor />);
    expect(sei.seilinkAnimaPrepare).toHaveBeenCalledExactlyOnceWith(CHAR, 'editor');
  });
});
