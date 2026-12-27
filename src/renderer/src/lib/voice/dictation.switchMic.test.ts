/**
 * A live call moving to another input, and the levels it hands to
 * micHealth.ts (261228, T853). Browser pieces stubbed as in
 * dictation.silence.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MicFrame } from './micHealth';
import { createDictation } from './dictation';

type Node = { stream: FakeStream; connected: boolean };
type FakeStream = { id: string; stopped: boolean };
let nodes: Array<{ port: { onmessage: ((e: { data: unknown }) => void) | null } }>;
let sources: Node[];
let streams: Array<FakeStream>;
let open: (c: MediaStreamConstraints) => Promise<string>;

beforeEach(() => {
  nodes = [];
  sources = [];
  streams = [];
  open = async (c) => ((c.audio as MediaTrackConstraints).deviceId as { exact: string } | undefined)?.exact ?? 'default';
  vi.stubGlobal('AudioContext', class {
    audioWorklet = { addModule: async () => {} };
    destination = {};
    async close() {}
    createMediaStreamSource(s: { it: FakeStream }) {
      const n: Node = { stream: s.it, connected: false };
      sources.push(n);
      return { connect: () => void (n.connected = true), disconnect: () => void (n.connected = false) };
    }
    createGain() { return { gain: { value: 0 }, connect: () => {}, disconnect: () => {} }; }
  });
  vi.stubGlobal('AudioWorkletNode', class {
    port = { onmessage: null };
    constructor() { nodes.push(this as never); }
    connect(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async (c: MediaStreamConstraints) => {
        const it: FakeStream = { id: await open(c), stopped: false };
        streams.push(it);
        const track = { stop: () => void (it.stopped = true), getSettings: () => ({ deviceId: it.id }), get readyState() { return it.stopped ? 'ended' : 'live'; } };
        return { it, getTracks: () => [track], getAudioTracks: () => [track] };
      },
    },
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function rig(micDeviceId?: string) {
  const frames: MicFrame[] = [];
  const said: string[] = [];
  const d = await createDictation({
    localModel: 'none',
    cloudTranscribe: async () => 'hello there',
    onUtterance: (t) => void said.push(t),
    onStatus: () => {},
    onFrame: (f) => void frames.push(f),
    micDeviceId,
  });
  const feed = (rms: number, n = 1): void => {
    for (let i = 0; i < n; i += 1) nodes[0].port.onmessage?.({ data: new Float32Array(2048).fill(rms) });
  };
  return { d, frames, said, feed };
}
const wired = (): string[] => sources.filter((s) => s.connected).map((s) => s.stream.id);
const running = (): string[] => streams.filter((s) => !s.stopped).map((s) => s.id);

describe('switchMic', () => {
  it('moves the same capture to the new device and lets the old one go', async () => {
    const { d, said, feed } = await rig();
    expect(d.micTrack()).toEqual({ deviceId: 'default', ended: false });
    expect(await d.switchMic('b')).toEqual({ fellBack: false });
    expect(wired()).toEqual(['b']);
    expect(running()).toEqual(['b']);
    expect(d.micTrack().deviceId).toBe('b');
    feed(0.001, 3);
    feed(0.05, 6);
    feed(0.001, 8);
    await vi.waitFor(() => expect(said).toEqual(['hello there']));
    d.stop();
    expect(running()).toEqual([]);
  });

  it('a device that refuses leaves the old one running', async () => {
    const { d } = await rig();
    open = async () => { throw new DOMException('busy', 'NotReadableError'); };
    await expect(d.switchMic('b')).rejects.toThrow('busy');
    expect(wired()).toEqual(['default']);
    expect(running()).toEqual(['default']);
  });

  it('a hang-up or a later pick while one opens leaves no mic behind', async () => {
    const { d } = await rig();
    const ready: Record<string, () => void> = {};
    open = (c) => new Promise((r) => {
      const id = ((c.audio as MediaTrackConstraints).deviceId as { exact: string }).exact;
      ready[id] = () => r(id);
    });
    const b = d.switchMic('b');
    const c = d.switchMic('c');
    ready.c();
    await c;
    ready.b(); // the slow first pick arrives last
    await b;
    expect(running()).toEqual(['c']);
    const e = d.switchMic('e');
    d.stop();
    ready.e();
    await e;
    expect(running()).toEqual([]);
  });
});

describe('the levels', () => {
  it('every unmuted frame, none while muted', async () => {
    const { d, frames, feed } = await rig();
    feed(0);
    feed(0.004);
    expect(frames.map((f) => [f.rms.toFixed(3), f.hold])).toEqual([['0.000', false], ['0.004', false]]);
    expect(frames[0].rms).toBe(0);
    expect(d.micLevel().rms).toBeCloseTo(0.004);
    expect(d.micLevel().openLevel).toBeGreaterThanOrEqual(0.012);
    d.setMuted(true);
    feed(0.05, 3);
    expect(frames).toHaveLength(2);
    expect(d.micLevel().rms).toBe(0);
  });
});
