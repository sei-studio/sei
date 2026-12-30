/**
 * flushAhead / playerTranscript (261228, T843): the screen's sound is read from
 * when the player stops talking, not from when their words are ready.
 *
 * The fake Whisper takes a fixed time per pass and its "words" are the numbers
 * of the 100 ms frames it was given, so a transcript says exactly which audio
 * was read, once or twice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { USER_STT_FLUSH_WAIT_MS } from '../../../../shared/backseatIpc';
import { createSttStream, type PlayerFlush, type SttStream } from './sttStream';

vi.mock('../voice/mirrorPref', () => ({ whisperMirrorFirst: () => false }));

const FRAME = 1_600; // 100 ms at 16 kHz
/** How long a pass takes; null = it never answers. */
let passMs: number | null = 300;
let passes: Array<{ at: number; words: string[] }> = [];
let workers: FakeWorker[] = [];

class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  dead = false;
  constructor() {
    workers.push(this);
  }
  postMessage(m: { type: string; id?: number; audio?: Float32Array }): void {
    if (m.type !== 'transcribe') return;
    const audio = m.audio!;
    const words: string[] = [];
    for (let i = 0; i < audio.length; i += FRAME) words.push(String(Math.round(audio[i] * 10_000)));
    passes.push({ at: Date.now(), words });
    if (passMs !== null) setTimeout(() => this.reply({ type: 'transcript', id: m.id, text: words.join(' ') }), passMs);
  }
  terminate(): void {
    this.dead = true;
  }
  reply(data: unknown): void {
    if (!this.dead) this.onmessage?.({ data });
  }
}

/** Frame `n` of the screen's sound: its number, then a tone (or silence). */
function frame(n: number, loud = true): Float32Array {
  const a = new Float32Array(FRAME);
  if (loud) for (let i = 1; i < FRAME; i += 1) a[i] = Math.sin(i / 3) * 0.3;
  if (loud) a[0] = n / 10_000;
  return a;
}

let next = 1;
async function feed(stt: SttStream, ms: number, loud = true): Promise<void> {
  for (let t = 0; t < ms; t += 100) {
    await vi.advanceTimersByTimeAsync(100);
    stt.push(frame(next++, loud));
  }
}
function start(): SttStream {
  next = 1;
  passes = [];
  workers = [];
  const stt = createSttStream({ language: 'en' });
  workers[0].reply({ type: 'ready' });
  return stt;
}
/** The player's tick, and how long it waited (sound keeps coming in). */
async function tick(
  stt: SttStream,
  speechEnd: number | undefined,
): Promise<{ words: number[]; waited: number; flush: PlayerFlush }> {
  const at = Date.now();
  let flush: PlayerFlush | null = null;
  let done: { text: string; waited: number } | null = null;
  void stt
    .playerTranscript(speechEnd, (f) => (flush = f))
    .then((text) => (done = { text, waited: Date.now() - at }));
  await vi.advanceTimersByTimeAsync(0);
  for (let i = 0; !done && i < 200; i += 1) {
    await vi.advanceTimersByTimeAsync(10);
    if (i % 10 === 9) stt.push(frame(next++));
  }
  const d = done as { text: string; waited: number } | null;
  if (!d || !flush) throw new Error('the tick never got its transcript');
  return { words: nums(d.text), waited: d.waited, flush };
}
const nums = (text: string): number[] => (text ? text.split(' ').map(Number) : []);
const once = (words: number[]): boolean => new Set(words).size === words.length;

beforeEach(() => {
  passMs = 300;
  vi.useFakeTimers();
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the tick after a head start', () => {
  it('waits for nothing once the pass has landed, and carries its words', async () => {
    const stt = start();
    await feed(stt, 1_500);
    const speechEnd = Date.now() - 250;
    stt.flushAhead(speechEnd, false);
    expect(passes).toHaveLength(1);
    await feed(stt, 1_000); // their words are being transcribed
    const t = await tick(stt, speechEnd);
    expect(t.waited).toBe(0);
    expect(t.flush).toEqual({ how: 'skipped', leadMs: 1_000 });
    expect(t.words).toEqual(expect.arrayContaining([1, 8, 15]));
    expect(passes).toHaveLength(1); // no second pass for the same sound
    stt.stop();
  });

  it('leaves at once when a slow pass has had its wait, and its words come later', async () => {
    passMs = 1_500;
    const stt = start();
    await feed(stt, 1_500);
    const speechEnd = Date.now() - 250;
    stt.flushAhead(speechEnd, false);
    await feed(stt, 1_000);
    const t = await tick(stt, speechEnd);
    expect(t).toMatchObject({ words: [], waited: 0, flush: { how: 'timeout', leadMs: 1_000 } });
    await feed(stt, 600);
    // Asked for by the tick, so it is in the ring like any flushed tail.
    expect(nums(stt.textAround(0, Date.now()))).toEqual(expect.arrayContaining([1, 15]));
    stt.stop();
  });

  it('waits only for what is left of the pass, counted from its start', async () => {
    passMs = 350;
    const stt = start();
    await feed(stt, 1_500);
    const speechEnd = Date.now() - 250;
    stt.flushAhead(speechEnd, false);
    await feed(stt, 200);
    const t = await tick(stt, speechEnd);
    expect(t.flush).toEqual({ how: 'settled', leadMs: 200 });
    expect(t.waited).toBe(150);
    expect(t.words).toContain(15);
    stt.stop();
  });

  it('is as before with no head start, and for a typed line', async () => {
    passMs = 1_500;
    for (const speechEnd of [0, undefined]) {
      const stt = start();
      await feed(stt, 1_500);
      const t = await tick(stt, speechEnd === undefined ? undefined : Date.now());
      expect(t.waited).toBe(USER_STT_FLUSH_WAIT_MS);
      expect(t.flush).toEqual({ how: 'timeout' });
      stt.stop();
    }
  });
});

describe('the rolling chunk', () => {
  it('goes on as if nothing happened and replaces the head start', async () => {
    const stt = start();
    await feed(stt, 1_500);
    stt.flushAhead(Date.now() - 250, true);
    await feed(stt, 1_600);
    await tick(stt, Date.now() - 1_600);
    expect(passes.map((p) => p.words.length)).toEqual([15, 30]);
    await feed(stt, 400);
    const words = nums(stt.textAround(0, Date.now()));
    expect(once(words)).toBe(true);
    expect(words).toHaveLength(30);
    stt.stop();
  });

  it('is enough by itself when it already reaches the end of their speech', async () => {
    const stt = start();
    await feed(stt, 3_000);
    expect(passes).toHaveLength(1);
    stt.flushAhead(Date.now() - 250, true);
    await feed(stt, 1_000);
    const t = await tick(stt, Date.now() - 1_250);
    expect(passes).toHaveLength(1);
    expect(t).toMatchObject({ waited: 0, flush: { how: 'skipped', leadMs: 1_000 } });
    stt.stop();
  });
});

describe('the cases around it', () => {
  it('a pause and then more talking: one pass per 1.5 s, and a new one at the end', async () => {
    const stt = start();
    await feed(stt, 1_000);
    stt.flushAhead(Date.now() - 250, false); // a pause
    await feed(stt, 600);
    stt.flushAhead(Date.now() - 250, false); // another, too soon
    await feed(stt, 200);
    expect(passes).toHaveLength(1);
    const speechEnd = Date.now() - 600;
    stt.flushAhead(speechEnd, true); // the end: 1.2 s in, past the first pass
    expect(passes).toHaveLength(2);
    await feed(stt, 400);
    const t = await tick(stt, speechEnd);
    expect(t.waited).toBe(0);
    expect(t.words).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
    stt.stop();
  });

  it('the end of speech while a pass is running: the next one covers it, and the tick waits as before', async () => {
    passMs = 700;
    const stt = start();
    await feed(stt, 1_000);
    stt.flushAhead(Date.now() - 250, false);
    await feed(stt, 400);
    const speechEnd = Date.now() - 50;
    stt.flushAhead(speechEnd, true);
    expect(passes).toHaveLength(1); // one pass at a time
    const t = await tick(stt, speechEnd);
    expect(t.waited).toBe(USER_STT_FLUSH_WAIT_MS);
    expect(t.words).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(passes).toHaveLength(2);
    stt.stop();
  });

  it('a screen look flushing at the same time gets its own answer, and no word comes twice', async () => {
    const stt = start();
    await feed(stt, 1_000);
    const speechEnd = Date.now() - 250;
    stt.flushAhead(speechEnd, true);
    let look = '';
    void stt.tickTranscript().then((t) => (look = t));
    const t = await tick(stt, speechEnd);
    expect(t.flush.how).toBe('settled');
    await feed(stt, 700);
    expect(once(t.words)).toBe(true);
    expect(once(nums(look))).toBe(true);
    expect(nums(look)).toEqual(expect.arrayContaining([1, 10]));
    expect(once(nums(stt.textAround(0, Date.now())))).toBe(true);
    stt.stop();
  });

  it('no sound from the screen: nothing to read, nothing to wait for', async () => {
    const none = start();
    await vi.advanceTimersByTimeAsync(2_000);
    none.flushAhead(Date.now() - 250, true);
    expect((await tick(none, Date.now() - 250)).waited).toBe(0);
    expect(passes).toHaveLength(0);
    none.stop();
    const quiet = start();
    await feed(quiet, 1_500, false);
    const speechEnd = Date.now() - 250;
    quiet.flushAhead(speechEnd, true);
    expect(await tick(quiet, speechEnd)).toMatchObject({ words: [], waited: 0, flush: { how: 'skipped' } });
    expect(passes).toHaveLength(0);
    quiet.stop();
  });

  it('a pass that crashes loses nothing the chunk still holds, and holds nobody up', async () => {
    passMs = null;
    const stt = start();
    await feed(stt, 1_000);
    const speechEnd = Date.now() - 250;
    stt.flushAhead(speechEnd, true);
    await feed(stt, 100);
    let waited = -1;
    const at = Date.now();
    void stt.playerTranscript(speechEnd).then(() => (waited = Date.now() - at));
    await vi.advanceTimersByTimeAsync(50);
    workers[0].onerror!({ message: 'boom' });
    await vi.advanceTimersByTimeAsync(0);
    expect(waited).toBe(50);
    passMs = 300;
    workers[1].reply({ type: 'ready' });
    await feed(stt, 2_500);
    expect(passes[1].words).toHaveLength(30);
    stt.stop();
  });

  it('a pass that never answers holds a tick no longer than before, and the worker is replaced', async () => {
    passMs = null;
    const stt = start();
    await feed(stt, 1_000);
    const speechEnd = Date.now() - 250;
    stt.flushAhead(speechEnd, true);
    await feed(stt, 100);
    expect((await tick(stt, speechEnd)).waited).toBe(USER_STT_FLUSH_WAIT_MS - 100);
    await feed(stt, 1_000);
    stt.flushAhead(Date.now() - 250, true);
    expect((await tick(stt, speechEnd)).waited).toBe(USER_STT_FLUSH_WAIT_MS);
    await feed(stt, 90_000);
    expect(workers).toHaveLength(2);
    stt.stop();
  });

  it('does nothing before the model is there or after stop', () => {
    passes = [];
    workers = [];
    const stt = createSttStream({ language: 'en' });
    for (let i = 0; i < 10; i += 1) stt.push(frame(i + 1));
    stt.flushAhead(Date.now(), true);
    expect(passes).toHaveLength(0);
    stt.stop();
    stt.flushAhead(Date.now(), true);
    expect(passes).toHaveLength(0);
  });
});

/**
 * Same sound, same Whisper, same moments, with and without the head start:
 * every phase of the 3 s chunk, five Whisper speeds, several waits for the
 * player's words. Only the sound up to the end of their speech is compared.
 * What came after it cannot be in what the mic heard.
 */
describe('against the same call without a head start', () => {
  interface Run {
    first: number[];
    flushed: number[];
    tick: number[];
    waited: number;
  }
  async function run(ahead: boolean, phase: number, ms: number, lead: number): Promise<Run[]> {
    const out: Run[] = [];
    for (const echo of [false, true]) {
      passMs = ms;
      const stt = start();
      await feed(stt, 3_000 + phase);
      const speechEnd = Date.now() - 250;
      const last = next - 1 - 2; // the last whole frame of their speech
      const spoken = (text: string): number[] => nums(text).filter((n) => n <= last);
      if (ahead) stt.flushAhead(speechEnd, false);
      await feed(stt, lead);
      const first = spoken(stt.textAround(0, Date.now()));
      let flushed = first;
      if (echo) {
        let text: string | null = null;
        void stt
          .tickTranscript(undefined, undefined, ahead ? speechEnd : undefined)
          .then(() => (text = stt.textAround(0, Date.now())));
        for (let i = 0; text === null && i < 20; i += 1) await feed(stt, 100);
        flushed = spoken(text!);
      }
      const at = Date.now();
      let got: Run | null = null;
      const land = (text: string): void => {
        got = { first, flushed, tick: spoken(text), waited: Date.now() - at };
      };
      if (ahead) void stt.playerTranscript(speechEnd).then(land);
      // The old rule: wait unless judged through the end of the utterance (350 ms on).
      else void stt.tickTranscript(stt.judgedThrough() >= speechEnd + 600 ? 0 : USER_STT_FLUSH_WAIT_MS).then(land);
      for (let i = 0; !got && i < 60; i += 1) await vi.advanceTimersByTimeAsync(10);
      out.push(got!);
      expect(once(nums(stt.textAround(0, Date.now())))).toBe(true);
      stt.stop();
    }
    return out;
  }

  it('the echo gate finds the same words at first, and never fewer after its flush', async () => {
    for (const ms of [150, 350, 700, 1_200, 2_000]) {
      for (let phase = 0; phase < 3_000; phase += 300) {
        for (const lead of [400, 1_100]) {
          const was = await run(false, phase, ms, lead);
          const now = await run(true, phase, ms, lead);
          const at = `pass ${ms} phase ${phase} lead ${lead}`;
          for (const i of [0, 1]) {
            expect(now[i].first, at).toEqual(was[i].first);
            expect(now[i].flushed, at).toEqual(expect.arrayContaining(was[i].flushed));
            expect(now[i].tick, at).toEqual(expect.arrayContaining(was[i].tick));
            expect(now[i].waited, at).toBeLessThanOrEqual(was[i].waited);
          }
        }
      }
    }
  }, 60_000);
});
