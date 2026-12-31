/**
 * When a board game sound plays and when it must stay silent (T829), and that
 * every sound writes something that ends when it says it does.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  ui: { callDeafened: false },
  voice: { status: 'idle' as string },
  store: {} as Record<string, string>,
  ctx: null as unknown,
}));
vi.mock('../../lib/stores/useUiStore', () => ({ useUiStore: { getState: () => h.ui } }));
vi.mock('../../lib/stores/useVoiceStore', () => ({ useVoiceStore: { getState: () => h.voice } }));
vi.mock('../../lib/voice/voiceAudio', () => ({ sharedContext: () => h.ctx, startTime: () => 10 }));
vi.stubGlobal('document', { hidden: false });
vi.stubGlobal('window', { setTimeout: () => 0 });
vi.stubGlobal('localStorage', {
  getItem: (k: string) => h.store[k] ?? null,
  setItem: (k: string, v: string) => {
    h.store[k] = v;
  },
});

import { playTableSound, renderTableSound, tableSoundVolume, useTableSounds, type TableSound } from './tableSounds';

/** A context that only notes when each source starts and stops. */
function fakeCtx(): { ctx: BaseAudioContext; starts: number[]; stops: number[] } {
  const starts: number[] = [];
  const stops: number[] = [];
  const param = () => ({ value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() });
  const node = () => ({
    gain: param(),
    frequency: param(),
    Q: param(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    start: (t: number) => starts.push(t),
    stop: (t: number) => stops.push(t),
  });
  const ctx = {
    sampleRate: 100,
    currentTime: 10,
    destination: {},
    createGain: node,
    createOscillator: node,
    createBufferSource: node,
    createBiquadFilter: node,
    createBuffer: (_c: number, n: number) => ({ getChannelData: () => new Float32Array(n) }),
  };
  return { ctx: ctx as unknown as BaseAudioContext, starts, stops };
}

const ALL: TableSound[] = ['lift', 'place', 'drop', 'shot', 'miss', 'hit', 'sunk', 'win', 'loss', 'draw'];

describe('tableSounds', () => {
  beforeEach(() => {
    h.ui.callDeafened = false;
    h.voice.status = 'idle';
    (document as unknown as { hidden: boolean }).hidden = false;
    if (!useTableSounds.getState().on) useTableSounds.getState().toggle();
  });

  it('plays by default, quieter during a call', () => {
    const plain = tableSoundVolume();
    expect(plain).toBeGreaterThan(0);
    h.voice.status = 'live';
    expect(tableSoundVolume()).toBeGreaterThan(0);
    expect(tableSoundVolume()).toBeLessThan(plain);
  });

  it('stays silent when turned off, and the choice is kept', () => {
    useTableSounds.getState().toggle();
    expect(tableSoundVolume()).toBe(0);
    expect(h.store['sei.tableSounds']).toBe('off');
    const f = fakeCtx();
    h.ctx = f.ctx;
    playTableSound('hit');
    expect(f.starts).toEqual([]);
    useTableSounds.getState().toggle();
    expect(h.store['sei.tableSounds']).toBe('on');
    playTableSound('hit');
    expect(f.starts.length).toBeGreaterThan(0);
  });

  it('turning it off ends what is playing or still to come (the end tune starts late)', () => {
    const f = fakeCtx();
    const out: Array<ReturnType<BaseAudioContext['createGain']>> = [];
    const createGain = f.ctx.createGain.bind(f.ctx);
    f.ctx.createGain = () => {
      const g = createGain();
      out.push(g);
      return g;
    };
    h.ctx = f.ctx;
    playTableSound('win', 1.3);
    expect(out[0].disconnect).not.toHaveBeenCalled();
    useTableSounds.getState().toggle();
    expect(out[0].disconnect).toHaveBeenCalledTimes(1);
  });

  it('stays silent in a deafened call and in a hidden window', () => {
    h.voice.status = 'live';
    h.ui.callDeafened = true;
    expect(tableSoundVolume()).toBe(0);
    // Deafen is a call setting: a leftover from the last call does not count.
    h.voice.status = 'idle';
    expect(tableSoundVolume()).toBeGreaterThan(0);
    (document as unknown as { hidden: boolean }).hidden = true;
    expect(tableSoundVolume()).toBe(0);
  });

  it('starts after the delay it is given', () => {
    const f = fakeCtx();
    h.ctx = f.ctx;
    playTableSound('drop', 0.4);
    expect(Math.min(...f.starts)).toBeCloseTo(10.4);
  });

  it.each(ALL)('%s starts on time and is over when it says so', (sound) => {
    const f = fakeCtx();
    const secs = renderTableSound(f.ctx, {} as AudioNode, sound, 5);
    expect(Math.min(...f.starts)).toBe(5);
    expect(Math.max(...f.stops)).toBeLessThanOrEqual(5 + secs + 0.1);
  });
});
