/**
 * A whole line handed over at once (261231, T879). A call's opener is
 * synthesized during the pickup beat, and a later line of a reply while the
 * one before it plays, so all of it is there when its turn comes: it is
 * appended and closed within a few ms, before the element has read its first
 * bytes. The queue took "nothing read yet" for "nothing came" and dropped the
 * line, while the element went on to play it.
 *
 * The element and the MediaSource here follow the order measured in Electron
 * 42: sourceopen, updateend per append, endOfStream, and only then
 * loadedmetadata, playing and ended, each in a later task.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callLinesProps, createLineTally, type LineTrouble } from '@shared/callLines';
import { createAudioQueue } from './audioQueue';
import { createSentenceTts } from './sentenceTts';

const CLIP_MS = 2000;
/** Appends finish within a ms; the element reads its first bytes after this. */
let readMs = 8;
/** What the element makes of the bytes. */
let decodable = true;

class FakeAudio {
  static all: FakeAudio[] = [];
  volume = 1;
  muted = false;
  paused = true;
  readyState = 0;
  currentTime = 0;
  duration = NaN;
  private on = new Map<string, Array<() => void>>();
  constructor(readonly src = '') {
    if (src) FakeAudio.all.push(this);
  }
  addEventListener(type: string, fn: () => void): void {
    this.on.set(type, [...(this.on.get(type) ?? []), fn]);
  }
  removeEventListener(): void {}
  fire(type: string): void {
    for (const fn of this.on.get(type) ?? []) fn();
  }
  play(): Promise<void> {
    this.paused = false;
    if (this.readyState === 4) this.sound();
    return Promise.resolve();
  }
  private sound(): void {
    this.fire('playing');
    setTimeout(() => {
      if (this.paused) return;
      this.paused = true;
      this.fire('ended');
    }, CLIP_MS);
  }
  pause(): void {
    this.paused = true;
  }
  /** Bytes reached it. */
  fed = false;
  feed(): void {
    if (this.fed) return;
    this.fed = true;
    setTimeout(() => {
      if (!decodable) return this.fire('error');
      this.readyState = 4;
      if (!this.paused) this.sound();
    }, readMs);
  }
}

class FakeMediaSource {
  static isTypeSupported = (): boolean => true;
  readyState = 'open';
  addEventListener(_type: string, fn: () => void): void {
    setTimeout(fn, 1);
  }
  addSourceBuffer() {
    const el = FakeAudio.all.at(-1)!;
    let updateend = (): void => {};
    return {
      updating: false,
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'updateend') updateend = fn;
      },
      appendBuffer: () => {
        el.feed();
        queueMicrotask(() => updateend());
      },
    };
  }
  endOfStream(): void {
    this.readyState = 'ended';
  }
}

beforeEach(() => {
  FakeAudio.all = [];
  readMs = 8;
  decodable = true;
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('MediaSource', FakeMediaSource);
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:fake', revokeObjectURL: () => {} });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function rig() {
  const heard: string[] = [];
  const slot: boolean[] = [];
  const q = createAudioQueue((on) => slot.push(on), (_who, text) => heard.push(text!));
  /** Reserve a line and, as the store does for a prefetched one, hand all of
   *  it over right after (`parts` 0 = the stream ended without audio). */
  const line = (text: string, o: { who?: string; parts?: number; fail?: boolean } = {}) => {
    const done = vi.fn();
    const trouble: LineTrouble[] = [];
    const h = q.enqueueStream(o.who ?? 'sui', text, 1, { onDone: done, onTrouble: (w) => trouble.push(w) });
    for (let i = 0; i < (o.parts ?? 3); i++) h.push(new ArrayBuffer(8));
    if (o.fail) h.fail();
    else h.end();
    return { done, trouble };
  };
  const sounding = (): number => FakeAudio.all.filter((a) => !a.paused).length;
  return { q, heard, slot, line, sounding };
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('a line whose audio is all here at once (T879)', () => {
  it('is heard to its end, and the next line waits for it', async () => {
    const { q, heard, line, sounding } = rig();
    const first = line('oh hey, you called!');
    const second = line('so, what are we doing?', { who: 'lyra' });
    await pass(500);
    expect(heard).toEqual(['oh hey, you called!']);
    expect(first.done).not.toHaveBeenCalled();
    expect(sounding()).toBe(1);
    await pass(CLIP_MS);
    expect(first.done.mock.calls).toEqual([[true]]);
    expect(heard).toEqual(['oh hey, you called!', 'so, what are we doing?']);
    expect(sounding()).toBe(1);
    await pass(CLIP_MS);
    expect(second.done.mock.calls).toEqual([[true]]);
    expect(q.speaking()).toBe(false);
    // Counted: before the fix each of these was a dropped line.
    expect([first.trouble, second.trouble]).toEqual([['late_ready'], ['late_ready']]);
  });

  it('interrupted or hung up before the element has read it: silent, not counted as lost', async () => {
    for (const how of ['clear', 'stop'] as const) {
      const { q, heard, line, sounding } = rig();
      readMs = 300;
      const l = line('oh hey, you called!');
      await pass(50);
      q[how]();
      await pass(5000);
      expect(heard).toEqual([]);
      expect(sounding()).toBe(0);
      expect(l.done.mock.calls).toEqual([[false]]);
      expect(l.trouble).toEqual(['late_ready']);
    }
  });

  it('a possible interruption holds it, then it plays in full', async () => {
    const { q, heard, line } = rig();
    q.duck(true);
    const l = line('oh hey, you called!');
    await pass(100);
    expect(FakeAudio.all[0].paused).toBe(true);
    q.duck(false);
    expect(FakeAudio.all[0].paused).toBe(false);
    expect(l.done).not.toHaveBeenCalled();
    await pass(CLIP_MS + 100);
    expect(heard).toEqual(['oh hey, you called!']);
    expect(l.done.mock.calls).toEqual([[true]]);
  });

  it('a stream that ends without any audio is left at once and named', async () => {
    const { heard, line } = rig();
    const none = line('nothing came', { parts: 0 });
    line('next one.');
    await pass(100);
    expect(none.done.mock.calls).toEqual([[false]]);
    expect(none.trouble).toEqual(['empty']);
    expect(heard).toEqual(['next one.']);
  });

  it('a failed synthesis is not counted here: it is reported where it failed', async () => {
    const { heard, line } = rig();
    const none = line('never made', { parts: 0, fail: true });
    const part = line('half of it', { parts: 1, fail: true });
    await pass(CLIP_MS + 200);
    expect(none.done.mock.calls).toEqual([[false]]);
    expect(part.done.mock.calls).toEqual([[false]]);
    expect(heard).toEqual(['half of it']);
    expect([...none.trouble, ...part.trouble].filter((w) => w !== 'late_ready')).toEqual([]);
  });

  it('a clip that cannot be decoded is counted, left, and makes no sound later', async () => {
    const { q, line, sounding } = rig();
    decodable = false;
    const bad = line('garbled');
    await pass(100);
    expect(bad.done.mock.calls).toEqual([[false]]);
    expect(bad.trouble).toEqual(['late_ready', 'decode']);
    expect(sounding()).toBe(0);
    expect(q.speaking()).toBe(false);
  });

  it('says apart a clip the browser would not start and one it cannot decode', async () => {
    for (const [name, why] of [['NotAllowedError', 'refused'], ['NotSupportedError', 'decode']] as const) {
      const { line } = rig();
      const play = vi.spyOn(FakeAudio.prototype, 'play').mockRejectedValue(Object.assign(new Error('no'), { name }));
      const l = line('never started');
      await pass(0);
      expect(l.trouble).toEqual([why]);
      expect(l.done.mock.calls).toEqual([[false]]);
      play.mockRestore();
    }
  });

  it('names an on-device sentence that cannot be decoded', async () => {
    decodable = false;
    const q = createAudioQueue(() => {});
    const trouble: LineTrouble[] = [];
    const speak = createSentenceTts(q, async () => new ArrayBuffer(8), () => true);
    void speak({ characterId: 'sui', text: 'Hello there.' }, { rate: 1, onTrouble: (w) => trouble.push(w), onError: () => {} });
    await pass(20);
    FakeAudio.all[0].fire('error');
    expect(trouble).toEqual(['decode']);
  });
});

describe('lines not played, on voice_call_ended (T879)', () => {
  it('counts per companion and sends fixed words and numbers only', () => {
    const t = createLineTally();
    t.note('sui', 'late_ready');
    t.note('sui', 'decode');
    t.note('sui', 'empty');
    t.note('lyra', 'refused');
    expect(callLinesProps(t.take('sui'))).toEqual({ voice_lines_lost: 2, voice_lost_why: 'decode', voice_lines_late_ready: 1 });
    expect(callLinesProps(t.take('sui'))).toEqual({ voice_lines_lost: 0, voice_lines_late_ready: 0 });
    t.reset();
    expect(callLinesProps(t.take('lyra'))).toEqual({ voice_lines_lost: 0, voice_lines_late_ready: 0 });
    expect(callLinesProps({ lost: -1, lost_why: 'hey, you called', late_ready: 'x', text: 'hi' })).toEqual({});
    expect(callLinesProps(undefined)).toEqual({});
  });
});
