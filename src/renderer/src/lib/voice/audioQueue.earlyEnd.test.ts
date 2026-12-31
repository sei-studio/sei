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
/** The browser refuses the nth play() (1 = the first), as NotAllowedError. */
let refuse = 0;
/** A pause() reaches the play() it interrupts this much later, as measured. */
const ABORT_MS = 3;
const named = (name: string): Error => Object.assign(new Error(name), { name });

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
  plays = 0;
  private waiting: { ok(): void; no(e: Error): void } | null = null;
  play(): Promise<void> {
    if (++this.plays === refuse) return Promise.reject(named('NotAllowedError'));
    this.paused = false;
    if (this.readyState === 4) {
      this.sound();
      return Promise.resolve();
    }
    return new Promise((ok, no) => (this.waiting = { ok, no }));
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
    const w = this.waiting;
    this.waiting = null;
    if (w) setTimeout(() => w.no(named('AbortError')), ABORT_MS);
  }
  /** Bytes reached it. */
  fed = false;
  feed(): void {
    if (this.fed) return;
    this.fed = true;
    setTimeout(() => {
      const w = this.waiting;
      this.waiting = null;
      if (!decodable) {
        w?.no(named('NotSupportedError'));
        return this.fire('error');
      }
      this.readyState = 4;
      w?.ok();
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
  refuse = 0;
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
  const line = (text: string, o: { who?: string; parts?: number; fail?: boolean; body?: Uint8Array[]; blob?: boolean; open?: boolean } = {}) => {
    const done = vi.fn();
    const trouble: LineTrouble[] = [];
    const h = q.enqueueStream(o.who ?? 'sui', text, 1, { onDone: done, onTrouble: (w) => trouble.push(w), blob: o.blob });
    if (o.body) for (const b of o.body) h.push(new Uint8Array(b).buffer);
    else for (let i = 0; i < (o.parts ?? 3); i++) h.push(new ArrayBuffer(8));
    if (o.fail) h.fail();
    else if (!o.open) h.end();
    return { done, trouble, h };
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
      expect(l.trouble).toEqual([]);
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

  it('nor is one that left a scrap nothing can decode, on either path', async () => {
    decodable = false;
    for (const blob of [false, true]) {
      const { q, heard, line } = rig();
      const scrap = line('half of it', { parts: 1, fail: true, blob });
      await pass(20);
      if (blob) FakeAudio.all.at(-1)!.fire('error');
      expect(scrap.done.mock.calls).toEqual([[false]]);
      expect(scrap.trouble).toEqual([]);
      expect(heard).toEqual([]);
      expect(q.speaking()).toBe(false);
    }
  });

  it('a clip that cannot be decoded is counted, left, and makes no sound later', async () => {
    const { q, line, sounding } = rig();
    decodable = false;
    const bad = line('garbled');
    await pass(100);
    expect(bad.done.mock.calls).toEqual([[false]]);
    expect(bad.trouble).toEqual(['decode']);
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

  it('a whole clip that failed part way is heard, but not as the whole line', async () => {
    const { heard, line } = rig();
    const half = line('half of it', { parts: 1, fail: true, blob: true });
    await pass(20);
    FakeAudio.all[0].fire('playing');
    FakeAudio.all[0].fire('ended');
    expect(heard).toEqual(['half of it']);
    expect(half.done.mock.calls).toEqual([[false]]);
    expect(half.trouble).toEqual([]);
  });

  it('an error body in place of the audio is a lost line, not a spoken one', async () => {
    const enc = new TextEncoder();
    const bodies = ['{"error":"upstream"}', '<!doctype html>\n<p>502</p>', '[]', 'Zu viele Anfragen für heute'];
    for (const body of bodies) {
      for (const blob of [false, true]) {
        const { heard, line } = rig();
        const bytes = enc.encode(body);
        const bad = line('never spoken', { body: [bytes.slice(0, 1), bytes.slice(1)], blob });
        await pass(CLIP_MS + 100);
        expect(bad.trouble).toEqual(['decode']);
        expect(bad.done.mock.calls).toEqual([[false]]);
        expect(heard).toEqual([]);
      }
    }
  });

  it('an mp3 is played whatever comes before its first frame', async () => {
    const enc = new TextEncoder();
    const frame = new Uint8Array([0xff, 0xfb, 0x90, 0xc4]);
    const id3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);
    for (const lead of [enc.encode('{"odd":1}\r\n'), enc.encode('<html>'), id3, new Uint8Array(40)]) {
      const { heard, line } = rig();
      const l = line('spoken', { body: [lead, frame] });
      await pass(CLIP_MS + 100);
      expect(heard).toEqual(['spoken']);
      expect(l.done.mock.calls).toEqual([[true]]);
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

describe('a possible interruption of a line that has not sounded yet (T879)', () => {
  /** The duck pauses the element after its 60 ms ramp; `gap` is how long the
   *  duck lasts. The line's audio comes after it. */
  const shortDuck = async (gap: number) => {
    const r = rig();
    const l = r.line('oh hey, you called!', { parts: 0, open: true });
    await pass(20);
    r.q.duck(true);
    await pass(gap);
    r.q.duck(false);
    return { ...r, l };
  };

  it('however long it lasts, the line is heard once in full', async () => {
    for (let gap = 40; gap <= 90; gap++) {
      const { heard, l } = await shortDuck(gap);
      await pass(100);
      expect(l.done, `gap ${gap}`).not.toHaveBeenCalled();
      l.h.push(new ArrayBuffer(8));
      l.h.end();
      await pass(CLIP_MS + 200);
      expect(heard, `gap ${gap}`).toEqual(['oh hey, you called!']);
      expect(l.done.mock.calls, `gap ${gap}`).toEqual([[true]]);
    }
  });

  it('a real failure of the play() after it still moves on at once', async () => {
    refuse = 2;
    const { heard, line, l } = await shortDuck(66);
    line('next one.');
    await pass(30);
    expect(l.trouble).toEqual(['refused']);
    expect(l.done.mock.calls).toEqual([[false]]);
    expect(heard).toEqual(['next one.']);
  });

  it('a start refused during it is tried again after it, not left silent', async () => {
    // Refused in the ramp, before the duck's own pause.
    let refuseNow!: (e: Error) => void;
    const play = vi.spyOn(FakeAudio.prototype, 'play').mockImplementationOnce(() => new Promise((_ok, no) => (refuseNow = no)));
    const { q, heard, line } = rig();
    const l = line('oh hey, you called!');
    await pass(20);
    q.duck(true);
    refuseNow(named('NotAllowedError'));
    await pass(20);
    expect(l.done).not.toHaveBeenCalled();
    q.duck(false);
    await pass(CLIP_MS + 200);
    expect(heard).toEqual(['oh hey, you called!']);
    expect(l.done.mock.calls).toEqual([[true]]);
    play.mockRestore();
  });
});

describe('someone leaves a group call (T879)', () => {
  it('their line stops, their waiting ones go, the others are heard', async () => {
    const { q, heard, line, sounding } = rig();
    const s1 = line('Sui one.');
    const l1 = line('Lyra one.', { who: 'lyra' });
    const s2 = line('Sui two.');
    const s3 = line('Sui three.', { parts: 0, open: true });
    const l2 = line('Lyra two.', { who: 'lyra' });
    await pass(500);
    expect(q.hasLines('sui')).toBe(true);
    q.dropSpeaker('sui');
    expect(q.hasLines('sui')).toBe(false);
    expect([s1, s2, s3].map((x) => x.done.mock.calls)).toEqual([[[false]], [[false]], [[false]]]);
    s3.h.push(new ArrayBuffer(8)); // still on its way when they left
    s3.h.end();
    await pass(200);
    expect(sounding()).toBe(1);
    await pass(2 * CLIP_MS + 200);
    expect(heard).toEqual(['Sui one.', 'Lyra one.', 'Lyra two.']);
    expect([l1, l2].map((x) => x.done.mock.calls)).toEqual([[[true]], [[true]]]);
    expect(q.speaking()).toBe(false);
    expect([s1, s2, s3].flatMap((x) => x.trouble).filter((w) => w !== 'late_ready')).toEqual([]);
  });

  it('while another speaks, only the waiting lines go', async () => {
    const { q, heard, line } = rig();
    const l1 = line('Lyra one.', { who: 'lyra' });
    line('Sui one.');
    await pass(500);
    q.dropSpeaker('sui');
    await pass(CLIP_MS + 200);
    expect(heard).toEqual(['Lyra one.']);
    expect(l1.done.mock.calls).toEqual([[true]]);
  });

  it('a line of theirs waiting for its audio, or held, does not block the next', async () => {
    const { q, heard, line } = rig();
    line('Sui one.', { parts: 0, open: true, blob: true });
    line('Lyra one.', { who: 'lyra' });
    await pass(50);
    q.dropSpeaker('sui');
    await pass(50);
    expect(heard).toEqual(['Lyra one.']);
    q.clear();
    const h = q.enqueueStream('sui', 'Sui held.', 1, { stale: () => 900 });
    h.push(new ArrayBuffer(8));
    h.end();
    line('Lyra two.', { who: 'lyra' });
    await pass(20);
    q.dropSpeaker('sui');
    await pass(50);
    expect(heard).toEqual(['Lyra one.', 'Lyra two.']);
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
