/**
 * onSpeechPause (261228, T843): when a share is told that the player stopped
 * talking. Drives the real VAD frame loop with constant-level frames, stubbed
 * as in dictation.barge.test.ts (cloud-only STT, a hand-moved clock).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDictation } from './dictation';

const FRAME = 2048;
const FRAME_MS = 128;
const WALL = 1_700_000_000_000;
const ROOM = 0.002;
const VOICE = 0.05;

let node: FakeWorkletNode;
let clock = 0;

class FakeAudioContext {
  close = vi.fn(async () => {});
  audioWorklet = { addModule: vi.fn(async () => {}) };
  destination = {};
  createMediaStreamSource() {
    return { connect: () => {}, disconnect: () => {} };
  }
  createGain() {
    return { gain: { value: 0 }, connect: () => {}, disconnect: () => {} };
  }
}
class FakeWorkletNode {
  port = { onmessage: null as ((e: { data: unknown }) => void) | null };
  constructor() {
    node = this;
  }
  connect(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  clock = 0;
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: () => {} }] })) },
  });
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(Date, 'now').mockImplementation(() => WALL + clock);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function rig(stt: () => Promise<string>) {
  const pauses: Array<{ end: number; closed: boolean; at: number }> = [];
  const suspects: number[] = [];
  const dictation = await createDictation({
    localModel: 'none',
    cloudTranscribe: stt,
    onUtterance: () => {},
    onStatus: () => {},
    onBargeSuspect: () => suspects.push(clock),
    onBargeIn: () => {},
    onBargeAbort: () => {},
    shareActive: () => true,
    onSpeechPause: (end, closed) => pauses.push({ end: end - WALL, closed, at: clock }),
  });
  const feed = async (rms: number, n: number): Promise<number> => {
    for (let i = 0; i < n; i += 1) {
      clock += FRAME_MS;
      node.port.onmessage?.({ data: new Float32Array(FRAME).fill(rms) });
      await Promise.resolve();
    }
    return clock;
  };
  await feed(ROOM, 20);
  return { feed, pauses, suspects, dictation };
}
const never = (): Promise<string> => new Promise(() => {});

describe('onSpeechPause', () => {
  it('comes a quarter second into the silence, and again when the utterance closes', async () => {
    const r = await rig(never);
    const end = await r.feed(VOICE, 8);
    await r.feed(ROOM, 10);
    expect(r.pauses).toEqual([
      { end, closed: false, at: end + 2 * FRAME_MS },
      { end, closed: true, at: end + 5 * FRAME_MS },
    ]);
  });

  it('a pause and then more talking: once for the pause, then for the real end', async () => {
    const r = await rig(never);
    const first = await r.feed(VOICE, 8);
    await r.feed(ROOM, 3);
    const end = await r.feed(VOICE, 8);
    await r.feed(ROOM, 6);
    expect(r.pauses.map((p) => [p.end, p.closed])).toEqual([[first, false], [end, false], [end, true]]);
  });

  it('a click is not a pause', async () => {
    const r = await rig(never);
    await r.feed(VOICE, 1);
    await r.feed(ROOM, 8);
    expect(r.pauses).toEqual([]);
  });

  it('while she speaks: nothing until the interruption itself has ended', async () => {
    const r = await rig(never);
    r.dictation.setHold(true);
    r.dictation.armBargeGrace();
    await r.feed(ROOM, 10);
    await r.feed(VOICE, 5);
    expect(r.suspects).toHaveLength(1);
    const end = clock;
    await r.feed(ROOM, 4);
    expect(r.pauses).toEqual([]);
    await r.feed(ROOM, 2);
    expect(r.pauses.map((p) => [p.end, p.closed])).toEqual([[end, true]]);
  });
});
