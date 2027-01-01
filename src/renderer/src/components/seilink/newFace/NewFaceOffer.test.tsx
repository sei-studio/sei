import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnimaStatus } from '@shared/anima';
import type { NewFaceInfo, NewFaceOffer as Offer } from '@shared/newFace';
import { NEW_FACE_STATES, type NewFaceState } from '@shared/seilinkTelemetry';

const sei = vi.hoisted(() => ({ seilinkNewFace: vi.fn() }));
vi.mock('../../../lib/ipcClient', () => ({ sei }));

const { firstState, NewFaceView, stateFromStatus } = await import('./NewFaceOffer');

const offer = (o: Partial<Offer> = {}): Offer => ({
  answered: true, on: true, monthUsedUp: false, subscribed: true, priceUnits: 500, usesPct: 7, enough: true, resetsAt: null, mayOrder: true, nextAt: null, ...o,
});
const info = (look: NewFaceInfo['look'], o: Partial<Offer> = {}): NewFaceInfo => ({ look, offer: offer(o) });

describe('what the move-in page says about a new face (270102)', () => {
  it('offers it only for an own companion without one', () => {
    expect(firstState(info('none'))).toBe('offer');
    for (const look of ['has', 'other'] as const) for (const on of [true, false]) expect(firstState(info(look, { on }))).toBeNull();
    expect(firstState(info('making', { on: false }))).toBe('making');
    expect(firstState(info('refused'))).toBe('refused');
    expect(firstState(info('refused', { on: false }))).toBeNull();
  });
  it('sells nothing while new faces are off', () => {
    for (const subscribed of [true, false]) {
      expect(firstState(info('none', { on: false, subscribed }))).toBe('off');
      expect(firstState(info('none', { on: false, subscribed, monthUsedUp: true }))).toBe('used_up');
    }
  });
  it('free players see the way to the plans; a subscriber without usage or over the limit cannot order', () => {
    expect(firstState(info('none', { subscribed: false, enough: false, mayOrder: false }))).toBe('plans');
    expect(firstState(info('none', { enough: false }))).toBe('empty');
    expect(firstState(info('none', { mayOrder: false }))).toBe('limit');
  });
  it('says it took no usage only when the bake itself failed', () => {
    const s = (stage: AnimaStatus['stage'], failure?: AnimaStatus['failure']): AnimaStatus => ({ characterId: 'a', state: 'idle', stage, failure }) as AnimaStatus;
    expect(stateFromStatus(s('failed', 'bake_failed'))).toBe('failed');
    for (const f of ['network', 'timeout', 'install', 'http', 'auth', 'error'] as const) expect(stateFromStatus(s('failed', f))).toBe('late');
    // Only the cloud's word about the picture is a refusal; signed out, a read error and the like are not.
    expect(stateFromStatus(s('unavailable'))).toBe('late');
    expect(stateFromStatus({ ...s('unavailable'), noFace: true })).toBe('refused');
    expect(stateFromStatus(s('ready'))).toBe('ready');
    for (const on of ['queued', 'running', 'downloading'] as const) expect(stateFromStatus(s(on))).toBeNull();
  });
});

describe('NewFaceView', () => {
  const view = (state: NewFaceState, extra: Partial<React.ComponentProps<typeof NewFaceView>> = {}): string =>
    renderToStaticMarkup(
      <NewFaceView name="Aria" state={state} usesPct={7} resetsAt={null} nextAt={null} busy={false} ordered onMake={() => {}} onPlans={() => {}} {...extra} />,
    );
  it('has the price next to the button that orders', () => {
    for (const s of ['offer', 'failed', 'retry', 'later'] as const) {
      expect(view(s)).toMatch(/<button/);
      expect(view(s)).toContain('Uses about 7% of your 3 days');
    }
    expect(view('plans')).toContain('See the plans');
    expect(view('plans')).toContain('Uses about 7% of 3 days on Quest');
    expect(view('plans')).not.toContain('Make the face');
  });
  it('has no button anywhere else, and never a second primary one', () => {
    for (const s of NEW_FACE_STATES) {
      const html = view(s);
      if (!['offer', 'failed', 'retry', 'later', 'plans'].includes(s)) expect(html, s).not.toContain('<button');
      expect(html, s).not.toMatch(/primary/);
      expect(html, s).not.toMatch(/—|\{|undefined/);
    }
  });
  it('off does not mention new faces', () => {
    const html = view('off');
    expect(html).toContain('>Aria moves in with a still picture.</p>');
    expect(html).not.toMatch(/moving face|Quest|Party|%/i);
  });
  it('speaks of usage on a refused picture only after an order', () => {
    expect(view('refused')).toContain('it took none of your usage');
    expect(view('refused', { ordered: false })).not.toContain('usage');
  });
});

describe('newFaceToOffer: her room is saved already', () => {
  const store = new Map<string, string>();
  let newFaceToOffer: typeof import('../../../lib/seilink/newFaces').newFaceToOffer;
  beforeEach(async () => {
    // A new start of the app: what it remembers for the session is gone.
    vi.resetModules();
    ({ newFaceToOffer } = await import('../../../lib/seilink/newFaces'));
    store.clear();
    sei.seilinkNewFace.mockReset();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  });
  it('once per companion, for someone who can have one now', async () => {
    sei.seilinkNewFace.mockResolvedValue(info('none'));
    expect(await newFaceToOffer('a')).toBe(true);
    expect(await newFaceToOffer('a')).toBe(false);
    expect(await newFaceToOffer('b')).toBe(true);
    expect(sei.seilinkNewFace).toHaveBeenCalledTimes(2);
  });
  it('never stands in the way of anyone else, and asks again later', async () => {
    for (const i of [info('none', { subscribed: false }), info('none', { on: false, answered: false }), info('none', { enough: false }), info('none', { mayOrder: false }), info('has'), info('other')]) {
      sei.seilinkNewFace.mockResolvedValue(i);
      expect(await newFaceToOffer('a')).toBe(false);
    }
    sei.seilinkNewFace.mockRejectedValue(new Error('x'));
    expect(await newFaceToOffer('a')).toBe(false);
    sei.seilinkNewFace.mockReturnValue(new Promise(() => {}));
    expect(await newFaceToOffer('a')).toBe(false);
    expect(store.size).toBe(0);
  });
  it('off is remembered for the session: the next one does not wait or ask', async () => {
    sei.seilinkNewFace.mockResolvedValue(info('none', { on: false }));
    expect(await newFaceToOffer('a')).toBe(false);
    sei.seilinkNewFace.mockReturnValue(new Promise(() => {}));
    const t = Date.now();
    for (const id of ['a', 'b', 'c']) expect(await newFaceToOffer(id)).toBe(false);
    expect(Date.now() - t).toBeLessThan(500);
    expect(sei.seilinkNewFace).toHaveBeenCalledTimes(1);
  });
  it('also when the answer came too late for the first one', async () => {
    let answer: (i: NewFaceInfo) => void = () => {};
    sei.seilinkNewFace.mockReturnValue(new Promise((r) => (answer = r)));
    expect(await newFaceToOffer('a')).toBe(false);
    answer(info('none', { on: false }));
    await Promise.resolve();
    expect(await newFaceToOffer('a')).toBe(false);
    expect(sei.seilinkNewFace).toHaveBeenCalledTimes(1);
  });
  it('not being able to ask is not off', async () => {
    sei.seilinkNewFace.mockResolvedValueOnce(info('none', { on: false, answered: false }));
    expect(await newFaceToOffer('a')).toBe(false);
    sei.seilinkNewFace.mockResolvedValueOnce(info('none'));
    expect(await newFaceToOffer('a')).toBe(true);
  });
});
