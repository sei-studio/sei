/**
 * A comment held at the playhead (261228, T852). A line she says on her own
 * waits there for a moment when the player's mic has just opened (opts.stale
 * returning a number). An answer that arrived in that moment removed the held
 * comment, and nothing started the queue again: she stayed silent, "speaking",
 * until an interruption cleared it.
 *
 * Every way a held clip can go, or be joined, on the real queue: the queue goes
 * on, "speaking" ends, one clip plays at a time, and what was removed is never
 * heard. Audio is stubbed as in audioQueue.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlayerFloor, playheadHoldMs } from '../backseat/playerFloor';
import { createStaleGate } from '../backseat/staleGate';
import { createAudioQueue } from './audioQueue';
import { createSentenceTts } from './sentenceTts';

/** A MediaSource clip's url. The streams here never get a byte of speech, so
 *  such an element never sounds. */
const MSE = 'mse';

class FakeAudio {
  static all: FakeAudio[] = [];
  volume = 1;
  muted = false;
  paused = true;
  src: string;
  readyState = 0;
  duration = 4;
  currentTime = 0;
  private on = new Map<string, Array<{ fn: () => void; once: boolean }>>();
  constructor(url?: string) {
    this.src = url ?? '';
    FakeAudio.all.push(this);
  }
  addEventListener(type: string, fn: () => void, o?: { once?: boolean }): void {
    this.on.set(type, [...(this.on.get(type) ?? []), { fn, once: o?.once === true }]);
  }
  removeEventListener(): void {}
  dispatch(type: string): void {
    const all = this.on.get(type) ?? [];
    this.on.set(type, all.filter((l) => !l.once));
    for (const l of all) l.fn();
  }
  play(): Promise<void> {
    this.paused = false;
    if (this.src !== MSE) this.dispatch('playing');
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
}

/** MediaSource, as far as a stream that opens and ends without speech needs
 *  it. An empty one still gets the closing silence, so its element ends. */
class FakeMediaSource {
  static isTypeSupported = (): boolean => true;
  readyState = 'open';
  private filled = false;
  addEventListener(type: string, fn: () => void): void {
    if (type === 'sourceopen') queueMicrotask(fn);
  }
  addSourceBuffer() {
    const on = new Map<string, () => void>();
    return {
      updating: false,
      addEventListener: (type: string, fn: () => void) => void on.set(type, fn),
      appendBuffer: () => {
        this.filled = true;
        FakeAudio.all.at(-1)!.readyState = 4;
        queueMicrotask(() => on.get('updateend')?.());
      },
    };
  }
  endOfStream(): void {
    this.readyState = 'ended';
    const el = FakeAudio.all.at(-1)!;
    if (this.filled) queueMicrotask(() => el.dispatch('ended'));
  }
}

/** The gate remembers the frames it has let start, so no two tests share one. */
let day = 0;

beforeEach(() => {
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('window', { setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms) });
  vi.stubGlobal('URL', { createObjectURL: (o: unknown) => (o instanceof FakeMediaSource ? MSE : 'blob:fake'), revokeObjectURL: () => {} });
  vi.useFakeTimers({ now: 1_800_000_000_000 + ++day * 86_400_000, toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const playing = (): FakeAudio[] => FakeAudio.all.filter((a) => !a.paused && a.src !== MSE);

type Opts = NonNullable<Parameters<ReturnType<typeof createAudioQueue>['enqueueStream']>[3]>;

function rig() {
  FakeAudio.all = [];
  /** What was heard, in order, and the most clips that ever played at once. */
  const heard: string[] = [];
  let most = 0;
  const speaking: boolean[] = [];
  const q = createAudioQueue(
    (on) => speaking.push(on),
    (_who, text) => {
      heard.push(text!);
      most = Math.max(most, playing().length);
    },
  );
  const add = (text: string, opts: Opts = {}, o: { who?: string; bytes?: boolean } = {}) => {
    const h = q.enqueueStream(o.who ?? 'sui', text, 1, { blob: true, ...opts });
    const land = (): void => {
      h.push(new ArrayBuffer(8));
      h.end();
    };
    if (o.bytes !== false) land();
    return { ...h, land };
  };
  return {
    q,
    heard,
    add,
    /** A comment of her own that the player's mic holds: `then` = what the gate
     *  says when asked again. */
    hold(then: boolean | number = false, opts: Opts = {}, o: { bytes?: boolean } = {}) {
      const done = vi.fn();
      const verdicts: Array<boolean | number> = [300];
      const stale = vi.fn(() => verdicts.shift() ?? then);
      const h = add('Nice shot!', { turn: 'A', unprompted: true, stale, onDone: done, ...opts }, o);
      expect(playing()).toEqual([]);
      expect(q.speaking()).toBe(true);
      return { ...h, done, stale };
    },
    /** Play everything out. The queue must end idle and say so. */
    async out(): Promise<string[]> {
      for (let i = 0; i < 20; i++) {
        await vi.advanceTimersByTimeAsync(1_000);
        const el = playing()[0];
        if (!el) continue;
        el.paused = true;
        el.dispatch('ended');
      }
      expect(q.speaking()).toBe(false);
      expect(speaking.at(-1)).toBe(false);
      expect(most).toBeLessThanOrEqual(1);
      return heard;
    },
  };
}

describe('a comment held at the playhead', () => {
  it('replaced by an answer: the answer plays, the comment never does', async () => {
    const r = rig();
    const held = r.hold();
    await vi.advanceTimersByTimeAsync(100);
    r.add('The left one.', { turn: 'B' });
    expect(r.heard).toEqual(['The left one.']); // at once, as into an idle queue
    expect(held.done).toHaveBeenCalledExactlyOnceWith(false);
    // The old hold's time passes under the answer.
    await vi.advanceTimersByTimeAsync(400);
    expect(playing()).toHaveLength(1);
    held.land();
    r.add('And hurry.', { turn: 'B' });
    expect(await r.out()).toEqual(['The left one.', 'And hurry.']);
  });

  it('replaced by an answer whose audio is still on its way', async () => {
    for (const stream of [false, true]) {
      const r = rig();
      r.hold();
      const b = r.add('The left one.', { turn: 'B', ...(stream ? { blob: false, sniff: true } : {}) }, { bytes: false });
      await vi.advanceTimersByTimeAsync(1_500);
      expect(playing()).toEqual([]);
      b.land();
      expect(await r.out()).toEqual(['The left one.']);
    }
  });

  it('replaced by an answer that then fails: the queue is free again', async () => {
    const r = rig();
    r.hold();
    r.add('The left one.', { turn: 'B' }, { bytes: false }).fail();
    expect(r.q.speaking()).toBe(false);
    r.add('Later.', { turn: 'C' });
    expect(await r.out()).toEqual(['Later.']);
  });

  it('replaced by another comment, which is asked for itself and held in turn', async () => {
    const r = rig();
    r.hold();
    await vi.advanceTimersByTimeAsync(250);
    const verdicts: Array<boolean | number> = [300, false];
    const stale = vi.fn(() => verdicts.shift()!);
    r.add('Round won!', { turn: 'B', unprompted: true, stale });
    expect(stale).toHaveBeenCalledTimes(1);
    // The first hold's timer (at 300 ms) does not end the second one's.
    await vi.advanceTimersByTimeAsync(299);
    expect(r.heard).toEqual([]);
    expect(stale).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.heard).toEqual(['Round won!']);
    expect(await r.out()).toEqual(['Round won!']);
  });

  it('replaced by a big-event comment that may cut in', async () => {
    const r = rig();
    r.hold();
    r.add('Ace!', { turn: 'B', unprompted: true, cutIn: true, stale: () => false });
    expect(await r.out()).toEqual(['Ace!']);
  });

  it("another companion's line waits behind it, and plays when the comment is replaced", async () => {
    const r = rig();
    r.hold();
    r.add('I saw that.', {}, { who: 'lyra' });
    expect(r.heard).toEqual([]);
    r.add('The left one.', { turn: 'B' });
    expect(r.heard).toEqual(['I saw that.']); // it was queued first
    expect(await r.out()).toEqual(['I saw that.', 'The left one.']);
  });

  it("another companion's line does not end the hold", async () => {
    for (const then of [false, true]) {
      const r = rig();
      const held = r.hold(then);
      r.add('I saw that.', { turn: 'L' }, { who: 'lyra' });
      await vi.advanceTimersByTimeAsync(299);
      expect(r.heard).toEqual([]);
      expect(await r.out()).toEqual(then ? ['I saw that.'] : ['Nice shot!', 'I saw that.']);
      expect(held.done).toHaveBeenCalledExactlyOnceWith(!then);
    }
  });

  it('several sentences held at once are all replaced', async () => {
    const r = rig();
    const synthesize = vi.fn(async () => new TextEncoder().encode('RIFFtest').buffer as ArrayBuffer);
    const speak = createSentenceTts(r.q, synthesize, () => true);
    const said = vi.fn();
    void speak({ characterId: 'sui', text: 'Nice shot! That was far.' }, {
      rate: 1, turn: 'A', unprompted: true, stale: () => 300, onDone: said, onError: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(100);
    void speak({ characterId: 'sui', text: 'The left one. Hurry.' }, { rate: 1, turn: 'B', onError: vi.fn() });
    expect(await r.out()).toEqual(['The left one.', 'Hurry.']);
    expect(said).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('empty or failed while it is held: the queue goes on', async () => {
    for (const mse of [false, true]) {
      if (mse) vi.stubGlobal('MediaSource', FakeMediaSource);
      for (const opts of [{ blob: true }, { blob: false }, { blob: false, sniff: true }]) {
        for (const how of ['end', 'fail'] as const) {
          const r = rig();
          const held = r.hold(false, opts, { bytes: false });
          held[how]();
          r.add('I saw that.', {}, { who: 'lyra' });
          expect(await r.out(), `${mse} ${JSON.stringify(opts)} ${how}`).toEqual(['I saw that.']);
          expect(held.done).toHaveBeenCalledTimes(1);
        }
      }
    }
  });

  it('replaced while its own audio is still missing, then its bytes or its failure arrive', async () => {
    for (const how of ['land', 'fail'] as const) {
      const r = rig();
      const held = r.hold(false, {}, { bytes: false });
      r.add('The left one.', { turn: 'B' });
      held[how]();
      expect(await r.out()).toEqual(['The left one.']);
    }
  });

  it('interrupted or hung up: idle at once, and nothing of it plays later', async () => {
    for (const how of ['clear', 'stop'] as const) {
      const r = rig();
      const held = r.hold();
      r.add('I saw that.', {}, { who: 'lyra' });
      r.q[how]();
      expect(r.q.speaking()).toBe(false);
      expect(held.done).toHaveBeenCalledExactlyOnceWith(false);
      const after = r.add('The left one.', { turn: 'B' });
      held.land();
      after.land();
      expect(await r.out()).toEqual(how === 'clear' ? ['The left one.'] : []);
    }
  });

  it('interrupted just after it was replaced', async () => {
    const r = rig();
    r.hold();
    r.add('The left one.', { turn: 'B' });
    r.q.clear();
    expect(r.q.speaking()).toBe(false);
    await vi.advanceTimersByTimeAsync(200); // her voice trails off for 140 ms
    r.add('Go on.', { turn: 'C' });
    expect(await r.out()).toEqual(['The left one.', 'Go on.']);
  });

  it('a maybe-interruption during the hold: whatever comes next waits for it to be decided', async () => {
    for (const replaced of [false, true]) {
      const r = rig();
      r.hold();
      r.q.duck(true);
      if (replaced) r.add('The left one.', { turn: 'B' });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(r.heard).toEqual([]);
      r.q.duck(false);
      expect(await r.out()).toEqual([replaced ? 'The left one.' : 'Nice shot!']);
    }
  });
});

describe('a comment at the playhead whose audio is not here yet', () => {
  it('an answer waits for it, and plays whatever becomes of it', async () => {
    for (const opts of [{ blob: true }, { blob: false }, { blob: false, sniff: true }]) {
      for (const [how, verdict, want] of [
        ['land', false, ['Nice shot!', 'The left one.']],
        ['land', true, ['The left one.']],
        ['land', 300, ['Nice shot!', 'The left one.']],
        ['fail', false, ['The left one.']],
        ['end', false, ['The left one.']],
      ] as const) {
        const r = rig();
        const verdicts: Array<boolean | number> = [false, verdict];
        const c = r.add('Nice shot!', { turn: 'A', unprompted: true, ...opts, stale: () => verdicts.shift() ?? false }, { bytes: false });
        r.add('The left one.', { turn: 'B' });
        await vi.advanceTimersByTimeAsync(500);
        expect(r.heard).toEqual([]);
        c[how]();
        expect(await r.out(), `${JSON.stringify(opts)} ${how} ${verdict}`).toEqual(want);
      }
    }
  });

  it('held once its audio came, then replaced by an answer', async () => {
    const r = rig();
    const verdicts: Array<boolean | number> = [false, 300];
    const c = r.add('Nice shot!', { turn: 'A', unprompted: true, stale: () => verdicts.shift() ?? false }, { bytes: false });
    c.land();
    expect(r.heard).toEqual([]);
    r.add('The left one.', { turn: 'B' });
    expect(await r.out()).toEqual(['The left one.']);
  });
});

/**
 * Any order of what can happen to the queue. Once every clip has its audio (or
 * failed) and nothing holds her back, it must play out and go idle, with no two
 * clips at once and nothing that was dropped heard afterwards. Seeded, so a
 * failure names a run that fails again.
 */
it('any mix of lines, holds, failures, ducks and interruptions ends idle', async () => {
  for (let seed = 1; seed <= 400; seed++) {
    let x = seed * 2_654_435_761;
    const rnd = (n: number): number => {
      x = (Math.imul(x ^ (x >>> 15), 2_246_822_519) + 0x9e3779b9) >>> 0;
      return (x >>> 8) % n;
    };
    const r = rig();
    const dropped = new Set<string>();
    const open: Array<{ land: () => void; fail: () => void; end: () => void }> = [];
    const step = async (ms: number): Promise<void> => {
      await vi.advanceTimersByTimeAsync(ms);
      for (const el of playing()) el.currentTime += ms / 1_000;
      for (const el of playing()) {
        if (el.currentTime < el.duration) continue;
        el.paused = true;
        el.dispatch('ended');
      }
    };
    const log: string[] = [];
    let turn = 0;
    for (let i = 0; i < 14; i++) {
      const op = rnd(10);
      if (op < 5) {
        const comment = rnd(2) === 0;
        const text = `line ${i}`;
        if (rnd(3)) turn++;
        log.push(`${comment ? 'comment' : 'answer'} ${text}`);
        const c = r.add(text, {
          ...(rnd(8) ? { turn: `t${turn}` } : {}),
          blob: rnd(2) === 0,
          ...(comment
            ? { unprompted: true, cutIn: rnd(3) === 0, stale: () => ([false, false, true, 150, 400] as const)[rnd(5)] }
            : {}),
          onDone: (completed) => {
            if (!completed && !r.heard.includes(text)) dropped.add(text);
          },
        }, { who: rnd(4) ? 'sui' : 'lyra', bytes: rnd(2) === 0 });
        open.push(c);
      } else if (op < 7 && open.length) {
        const how = (['land', 'land', 'fail', 'end'] as const)[rnd(4)];
        log.push(how);
        open[rnd(open.length)][how]();
      } else if (op === 7) {
        const on = rnd(2) === 0;
        log.push(`duck ${on}`);
        r.q.duck(on);
      } else if (op === 8 && rnd(3) === 0) {
        log.push('clear');
        r.q.clear();
      }
      const ms = [0, 50, 200, 300, 1_600][rnd(5)];
      log.push(`+${ms}`);
      await step(ms);
    }
    for (const c of open) c.land();
    r.q.duck(false);
    for (let i = 0; i < 90; i++) {
      await step(1_000);
      expect(playing().length, `seed ${seed}: ${log.join(', ')}`).toBeLessThanOrEqual(1);
    }
    expect(r.q.speaking(), `seed ${seed}: ${log.join(', ')}`).toBe(false);
    expect(new Set(r.heard).size, `seed ${seed}: ${log.join(', ')}`).toBe(r.heard.length);
    expect(r.heard.filter((t) => dropped.has(t)), `seed ${seed}: ${log.join(', ')}`).toEqual([]);
    r.q.stop();
  }
}, 60_000);

describe('what the hold is for', () => {
  /** The real gate and the real mic record, as useVoiceStore joins them. */
  function gated(r: ReturnType<typeof rig>, scene: () => number | null = () => 0) {
    const floor = createPlayerFloor();
    const stale = (text: string) => {
      const gate = createStaleGate(text, Date.now(), {
        sceneChangeSince: scene,
        playerHasFloor: () => floor.talking(400),
        playerHoldMs: () => playheadHoldMs(floor),
      });
      return (phase: 'slot' | 'start') => gate('playhead', phase);
    };
    return {
      floor,
      comment: (text: string, turn: string) => r.add(text, { turn, unprompted: true, stale: stale(text) }),
    };
  }

  it('the player goes on talking: neither the comment nor the one replacing it is heard', async () => {
    const r = rig();
    const g = gated(r);
    g.floor.setSpeaking(true);
    g.comment('Nice shot!', 'A');
    await vi.advanceTimersByTimeAsync(150);
    g.comment('Round won!', 'B');
    expect(r.q.speaking()).toBe(true);
    expect(await r.out()).toEqual([]);
  });

  it('the mic closes again: the comment that replaced it is heard', async () => {
    const r = rig();
    const g = gated(r);
    g.floor.setSpeaking(true);
    g.comment('Nice shot!', 'A');
    await vi.advanceTimersByTimeAsync(100);
    g.floor.setSpeaking(false);
    g.floor.noteNoWords();
    g.comment('Round won!', 'B');
    expect(await r.out()).toEqual(['Round won!']);
  });

  it('the share ends during the hold: it is asked again without a screen, and the queue goes on', async () => {
    for (const talking of [false, true]) {
      const r = rig();
      let sharing = true;
      const g = gated(r, () => (sharing ? 0 : null));
      vi.setSystemTime(Date.now() + 60_000);
      g.floor.setSpeaking(true);
      g.comment('Nice shot!', 'A');
      await vi.advanceTimersByTimeAsync(100);
      sharing = false;
      if (!talking) {
        g.floor.setSpeaking(false);
        g.floor.noteNoWords();
      }
      expect(await r.out()).toEqual(talking ? [] : ['Nice shot!']);
    }
  });

  it('an answer is not held, with or without a comment in the way', () => {
    for (const comment of [false, true]) {
      const r = rig();
      const g = gated(r);
      vi.setSystemTime(Date.now() + 60_000);
      g.floor.setSpeaking(true);
      if (comment) g.comment('Nice shot!', 'A');
      expect(r.heard).toEqual([]);
      r.add('The left one.', { turn: 'B' });
      expect(r.heard).toEqual(['The left one.']);
    }
  });
});
