/**
 * Barge-in fade (260708). clear() used to hard-pause the playing clip — an
 * abrupt mid-word glitch. Now the interrupted element fades to silence over a
 * short window and THEN tears down, while the queue itself flips to idle
 * immediately (state, captions, half-duplex hold, and any reply enqueued
 * during the fade behave exactly as with the old instant cut — that is the
 * "must not affect existing voice features" contract). stop() keeps the hard
 * cut: end-of-call teardown must leave nothing playing.
 *
 * Node environment: Audio/URL are stubbed; MediaSource stays undefined so the
 * queue takes the buffer path (the fade code is shared by both paths).
 *
 * 260731 also covers the pitch bus lifecycle — see the second describe.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createAudioQueue, estimateSpeechMs } from './audioQueue';
import { createSentenceTts } from './sentenceTts';

class FakeAudio {
  static instances: FakeAudio[] = [];
  src: string;
  volume = 1;
  muted = false;
  paused = true;
  preservesPitch = true;
  playbackRate = 1;
  listeners = new Map<string, Array<() => void>>();
  constructor(url?: string) {
    this.src = url ?? '';
    FakeAudio.instances.push(this);
  }
  addEventListener(type: string, fn: () => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(): void {}
  /** Fire a registered event by name (the queue registers with {once:true},
   *  which this fake ignores — tests fire each event at most once). */
  dispatch(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
}

beforeEach(() => {
  FakeAudio.instances = [];
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('URL', {
    createObjectURL: () => 'blob:fake',
    revokeObjectURL: () => {},
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function playingQueue() {
  const onSpeak = vi.fn();
  const q = createAudioQueue(onSpeak);
  q.enqueue(new ArrayBuffer(8), 'sui', 'hi there', 1);
  const el = FakeAudio.instances.at(-1)!;
  expect(el.paused).toBe(false);
  return { q, el, onSpeak };
}

describe('Kokoro sentences through the real audio queue', () => {
  it('plays and captions sentence one before sentence two finishes, then clears pending synthesis', async () => {
    const audible = vi.fn();
    const q = createAudioQueue(vi.fn(), audible);
    let resolveSecond!: (buf: ArrayBuffer) => void;
    const second = new Promise<ArrayBuffer>((resolve) => { resolveSecond = resolve; });
    const synthesize = vi.fn().mockResolvedValueOnce(new TextEncoder().encode('RIFFtest').buffer)
      .mockReturnValueOnce(second);
    const heard = vi.fn();
    const speak = createSentenceTts(q, synthesize, () => true);
    const generation = speak({ characterId: 'sui', text: 'Hello Marco. Second sentence. Third sentence.' }, {
      rate: 1, onDone: heard, onError: vi.fn(),
    });
    for (let i = 0; i < 12; i++) await Promise.resolve();
    const first = FakeAudio.instances.at(-1)!;
    expect(first.src).toBe('blob:fake');
    expect(first.paused).toBe(false);
    first.dispatch('playing');
    expect(audible).toHaveBeenCalledWith('sui', 'Hello Marco.');
    expect(synthesize).toHaveBeenCalledTimes(2);
    q.clear();
    resolveSecond(new TextEncoder().encode('RIFFlate').buffer);
    await generation;
    expect(q.speaking()).toBe(false);
    expect(synthesize).toHaveBeenCalledTimes(2);
    expect(heard).toHaveBeenCalledExactlyOnceWith(false);
    q.stop();
  });
});

describe('audioQueue barge-in fade', () => {
  it('clear() flips the queue idle immediately but fades the clip before pausing it', async () => {
    const { q, el, onSpeak } = playingQueue();

    q.clear();

    // Queue state is instant — same as the old hard cut.
    expect(q.speaking()).toBe(false);
    expect(onSpeak).toHaveBeenLastCalledWith(false, null);
    // ...but the audio is still playing, mid-fade.
    expect(el.paused).toBe(false);

    await vi.advanceTimersByTimeAsync(70);
    expect(el.paused).toBe(false);
    expect(el.volume).toBeLessThan(1);
    expect(el.volume).toBeGreaterThan(0);

    await vi.advanceTimersByTimeAsync(120);
    expect(el.paused).toBe(true); // fade complete → torn down
  });

  it('a reply enqueued during the fade starts immediately (queue stays usable)', async () => {
    const { q, el } = playingQueue();
    q.clear();

    q.enqueue(new ArrayBuffer(8), 'sui', 'oh, go ahead', 1);
    const next = FakeAudio.instances.at(-1)!;
    expect(next).not.toBe(el);
    expect(next.paused).toBe(false); // new clip playing while the old one trails off
    expect(q.speaking()).toBe(true);

    await vi.advanceTimersByTimeAsync(200);
    expect(el.paused).toBe(true); // the interrupted clip still tore down
    expect(next.paused).toBe(false); // without touching the new one
  });

  it('deafened output skips the fade (nothing audible to trail off)', () => {
    const { q, el } = playingQueue();
    q.setOutputMuted(true);
    q.clear();
    expect(el.paused).toBe(true); // immediate teardown, no timers pending
  });

  it('stop() remains a hard cut (end-of-call teardown leaves nothing playing)', () => {
    const { q, el } = playingQueue();
    q.stop();
    expect(el.paused).toBe(true);
    expect(q.speaking()).toBe(false);
  });
});

describe('audioQueue duck (261031: pause, not mute)', () => {
  // The duck ramp schedules through window.setTimeout (renderer code).
  beforeEach(() => {
    vi.stubGlobal('window', globalThis);
  });

  it('a duck ramps the clip down and pauses it; un-duck resumes the same element', async () => {
    const { q, el } = playingQueue();
    q.duck(true);
    expect(el.paused).toBe(false); // ramping
    await vi.advanceTimersByTimeAsync(100);
    expect(el.volume).toBe(0);
    expect(el.paused).toBe(true); // paused, so the words under the duck are kept
    expect(q.speaking()).toBe(true); // the slot still holds the playhead

    q.duck(false);
    expect(el.paused).toBe(false); // resumed where it stopped, same element
    expect(FakeAudio.instances.at(-1)).toBe(el);
    await vi.advanceTimersByTimeAsync(100);
    expect(el.volume).toBe(1);
  });

  it('an un-duck inside the ramp never pauses at all', async () => {
    const { q, el } = playingQueue();
    q.duck(true);
    await vi.advanceTimersByTimeAsync(20);
    q.duck(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(el.paused).toBe(false);
    expect(el.volume).toBe(1);
  });

  it('a clip that reaches the playhead while ducked waits unstarted', async () => {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    q.duck(true);
    q.enqueue(new ArrayBuffer(8), 'sui', 'next line', 1);
    const el = FakeAudio.instances.at(-1)!;
    expect(el.paused).toBe(true);
    expect(q.speaking()).toBe(true);
    q.duck(false);
    expect(el.paused).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(el.volume).toBe(1);
  });

  it('the AbortError a duck pause gives a pending play() does not end the clip', async () => {
    const rejects: Array<(e: Error) => void> = [];
    const realPlay = FakeAudio.prototype.play;
    FakeAudio.prototype.play = function (this: FakeAudio): Promise<void> {
      this.paused = false;
      return new Promise((_, reject) => rejects.push(reject)); // still loading
    };
    try {
      const onSpeak = vi.fn();
      const q = createAudioQueue(onSpeak);
      q.enqueue(new ArrayBuffer(8), 'sui', 'hi there', 1);
      const el = FakeAudio.instances.at(-1)!;
      q.duck(true);
      await vi.advanceTimersByTimeAsync(100);
      expect(el.paused).toBe(true);
      // The browser now rejects the interrupted play() with AbortError.
      rejects.shift()!(new Error('AbortError'));
      await vi.advanceTimersByTimeAsync(0);
      expect(q.speaking()).toBe(true); // still this clip's slot, not skipped
      expect(onSpeak).not.toHaveBeenLastCalledWith(false, null);
      q.duck(false);
      expect(el.paused).toBe(false);
      expect(rejects.length).toBe(1); // play() asked again on resume
    } finally {
      FakeAudio.prototype.play = realPlay;
    }
  });

  it('a confirmed barge clears a paused clip at once and the reply plays at full volume', async () => {
    const { q, el } = playingQueue();
    q.duck(true);
    await vi.advanceTimersByTimeAsync(100);
    q.clear();
    expect(el.src).toBe(''); // torn down without a fade: it was already silent
    q.enqueue(new ArrayBuffer(8), 'sui', 'oh, go ahead', 1);
    const next = FakeAudio.instances.at(-1)!;
    expect(next.paused).toBe(false);
    expect(next.volume).toBe(1);
  });
});

/**
 * Turn supersession (260806). Backseat turns land every 10-20 s while TTS
 * playback of a multi-part reply can run longer, so a new turn's lines used to
 * queue behind the old turn's and the spoken commentary drifted a turn behind
 * the screen. A clip tagged with a NEW turn drops the same speaker's QUEUED
 * clips from an older turn; the clip at the playhead always finishes (the
 * "current sentence ends" boundary — parts are sentence-sized).
 */
describe('audioQueue turn supersession', () => {
  /** Enqueue a blob-reserved clip whose bytes have already landed. */
  function ready(q: ReturnType<typeof createAudioQueue>, id: string, text: string, turn?: string) {
    const h = q.enqueueStream(id, text, 1, { blob: true, ...(turn ? { turn } : {}) });
    h.push(new ArrayBuffer(8));
    h.end();
    return h;
  }
  /**
   * The texts onSpeakingChange reported, consecutive repeats collapsed. The
   * FIRST clip of each queue run reports twice by design: once when its
   * reserved slot takes the playhead (bytes not yet landed — the waiting
   * placeholder), once when real playback starts. Only the ORDER is under test
   * here.
   */
  function spokenTexts(onSpeak: ReturnType<typeof vi.fn>): Array<string | undefined> {
    const texts = onSpeak.mock.calls
      .filter((c) => c[0] === true)
      .map((c) => c[2] as string | undefined);
    return texts.filter((t, i) => i === 0 || t !== texts[i - 1]);
  }

  it("a new turn drops the old turn's queued clips but never the playing one", () => {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    ready(q, 'sui', 'first sentence.', 'A'); // takes the playhead
    const playing = FakeAudio.instances.at(-1)!; // the realized element (index 0 is the placeholder)
    expect(playing.paused).toBe(false);
    const a2 = ready(q, 'sui', 'second sentence.', 'A'); // queued

    // Turn B arrives while A is still speaking: A's queued tail is retired.
    ready(q, 'sui', 'newer thought.', 'B');
    expect(playing.paused).toBe(false); // the current sentence is untouched

    // A2's TTS resolving later must be a no-op on a dropped item.
    a2.push(new ArrayBuffer(8));
    a2.end();

    // The current sentence ends → playback jumps straight to turn B,
    // 'second sentence.' is never spoken.
    playing.dispatch('ended');
    expect(spokenTexts(onSpeak)).toEqual(['first sentence.', 'newer thought.']);
  });

  it('untagged clips are never dropped by a tagged one', () => {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    ready(q, 'sui', 'greeting'); // playhead, no tag
    ready(q, 'sui', 'held line'); // queued, no tag
    ready(q, 'sui', 'backseat line', 'B');
    FakeAudio.instances.at(-1)!.dispatch('ended');
    FakeAudio.instances.at(-1)!.dispatch('ended');
    // The untagged line survived and played in order.
    expect(spokenTexts(onSpeak)).toEqual(['greeting', 'held line', 'backseat line']);
  });

  it('scopes supersession to the speaker', () => {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    ready(q, 'sui', 'sui old.', 'A'); // playhead
    ready(q, 'marv', 'marv line.', 'X'); // queued, other speaker
    ready(q, 'sui', 'sui new.', 'B'); // supersedes nothing of marv's
    FakeAudio.instances.at(-1)!.dispatch('ended');
    FakeAudio.instances.at(-1)!.dispatch('ended');
    expect(spokenTexts(onSpeak)).toEqual(['sui old.', 'marv line.', 'sui new.']);
  });
});

/**
 * The pitch shift moved off playbackRate and into a Web Audio node (260731,
 * see pitchBus.ts), so what the queue owes it is lifecycle: every clip routed
 * through the bus must be routed OUT again when it tears down, or the graph
 * accumulates a dead source node per line the companion speaks. The bus is
 * injected here because jsdom has no AudioContext, and stubbing Web Audio well
 * enough to test the real one would only be testing the stub.
 */
describe('audioQueue pitch shifting', () => {
  /** Mirrors the real bus's contract: no shift at rate 1, a detach otherwise. */
  function fakeBus() {
    const attach = vi.fn((_el: HTMLAudioElement, rate: number) => {
      if (rate === 1) return null;
      const detach = vi.fn();
      detaches.push(detach);
      return detach;
    });
    const detaches: Array<ReturnType<typeof vi.fn>> = [];
    return { bus: { attach }, attach, detaches };
  }

  it('routes a pitched clip through the bus at its rate', () => {
    const { bus, attach } = fakeBus();
    const q = createAudioQueue(vi.fn(), undefined, bus);
    q.enqueue(new ArrayBuffer(8), 'sui', 'hey!', 1.224);
    const el = FakeAudio.instances.at(-1)!;
    expect(attach).toHaveBeenCalledWith(el, 1.224);
    // The old contract set these two; nothing should any more, or the clip
    // would be pitched twice and play fast.
    expect(el.preservesPitch).toBe(true);
    expect(el.playbackRate).toBe(1);
  });

  it('detaches when the clip is torn down, so the graph does not accumulate', async () => {
    const { bus, detaches } = fakeBus();
    const q = createAudioQueue(vi.fn(), undefined, bus);
    q.enqueue(new ArrayBuffer(8), 'sui', 'hey!', 1.224);
    expect(detaches).toHaveLength(1);
    expect(detaches[0]).not.toHaveBeenCalled();

    q.clear();
    // Detach rides the element's cleanup, which runs AFTER the barge-in fade —
    // a clip yanked out of the graph mid-fade would cut instead of trailing off.
    expect(detaches[0]).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(detaches[0]).toHaveBeenCalledTimes(1);
  });

  it('leaves an unpitched clip alone (no graph, straight to the output)', () => {
    const { bus, detaches } = fakeBus();
    const q = createAudioQueue(vi.fn(), undefined, bus);
    q.enqueue(new ArrayBuffer(8), 'marv', 'sure', 1);
    expect(detaches).toHaveLength(0);
    const el = FakeAudio.instances.at(-1)!;
    expect(el.paused).toBe(false);
  });
});

describe('audioQueue per-clip completion (260925 act offers)', () => {
  function clip(q: ReturnType<typeof createAudioQueue>, text: string, onDone: (c: boolean) => void, turn?: string) {
    const h = q.enqueueStream('sui', text, 1, { blob: true, onDone, ...(turn ? { turn } : {}) });
    h.push(new ArrayBuffer(8));
    h.end();
    return h;
  }

  it('reports true once when the clip plays to its end', () => {
    const q = createAudioQueue(vi.fn());
    const done = vi.fn();
    clip(q, 'want me to close the popup?', done);
    const el = FakeAudio.instances.at(-1)!;
    expect(done).not.toHaveBeenCalled();
    el.dispatch('ended');
    el.dispatch('ended');
    expect(done.mock.calls).toEqual([[true]]);
  });

  it('reports false when a barge-in clears it mid-clip', () => {
    const q = createAudioQueue(vi.fn());
    const done = vi.fn();
    clip(q, 'want me to close the popup?', done);
    const el = FakeAudio.instances.at(-1)!;
    q.clear();
    el.dispatch('ended');
    expect(done.mock.calls).toEqual([[false]]);
  });

  it('reports false for a queued clip dropped by clear() or by a newer turn', () => {
    const q = createAudioQueue(vi.fn());
    const first = vi.fn();
    const cleared = vi.fn();
    clip(q, 'first.', first);
    clip(q, 'want me to close the popup?', cleared);
    q.clear();
    expect(cleared.mock.calls).toEqual([[false]]);

    const superseded = vi.fn();
    clip(q, 'playing now.', vi.fn(), 'A');
    clip(q, 'want me to open settings?', superseded, 'A');
    clip(q, 'newer.', vi.fn(), 'B');
    expect(superseded.mock.calls).toEqual([[false]]);
  });

  it('reports false when deafened (the player did not hear it), on error, and on stop()', () => {
    const q = createAudioQueue(vi.fn());
    const deaf = vi.fn();
    clip(q, 'one.', deaf);
    q.setOutputMuted(true);
    FakeAudio.instances.at(-1)!.dispatch('ended');
    expect(deaf.mock.calls).toEqual([[false]]);
    q.setOutputMuted(false);

    const err = vi.fn();
    clip(q, 'two.', err);
    FakeAudio.instances.at(-1)!.dispatch('error');
    expect(err.mock.calls).toEqual([[false]]);

    const stopped = vi.fn();
    clip(q, 'three.', stopped);
    q.stop();
    expect(stopped.mock.calls).toEqual([[false]]);
    const late = vi.fn();
    clip(q, 'four.', late);
    expect(late.mock.calls).toEqual([[false]]);
  });

  it('reports false for a clip whose synthesis failed with no audio', () => {
    const q = createAudioQueue(vi.fn());
    const done = vi.fn();
    const h = q.enqueueStream('sui', 'want me to?', 1, { blob: true, onDone: done });
    h.fail();
    expect(done.mock.calls).toEqual([[false]]);
  });
});

/**
 * 261010 backseat staleness gate: a clip may carry a check that runs once, as
 * it reaches the playhead. True drops it unplayed; the queue moves on.
 */
describe('audioQueue playhead stale check (261010)', () => {
  function clip(q: ReturnType<typeof createAudioQueue>, text: string, stale?: () => boolean, onDone?: (c: boolean) => void) {
    const h = q.enqueueStream('sui', text, 1, { blob: true, ...(stale ? { stale } : {}), ...(onDone ? { onDone } : {}) });
    h.push(new ArrayBuffer(8));
    h.end();
    return h;
  }
  const said = (onSpeak: ReturnType<typeof vi.fn>) => {
    const texts = onSpeak.mock.calls.filter((c) => c[0] === true).map((c) => c[2] as string | undefined);
    return texts.filter((t, i) => i === 0 || t !== texts[i - 1]);
  };

  it('drops a clip whose check says stale when it reaches the playhead, and plays the next', () => {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    let late = false;
    const checked = vi.fn(() => late);
    const done = vi.fn();
    clip(q, 'still talking.');
    const playing = FakeAudio.instances.at(-1)!;
    clip(q, 'that ladder looks fun.', checked, done);
    clip(q, 'next one.');
    // Not asked while queued: only at the playhead.
    expect(checked).not.toHaveBeenCalled();
    late = true;
    playing.dispatch('ended');
    expect(checked).toHaveBeenCalledTimes(1);
    expect(done.mock.calls).toEqual([[false]]);
    expect(said(onSpeak)).toEqual(['still talking.', 'next one.']);
  });

  it('plays a clip whose check says fresh', () => {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    clip(q, 'fresh line.', () => false);
    expect(said(onSpeak)).toEqual(['fresh line.']);
  });
});

describe('audioQueue container sniff (261103 Fish Audio fallback)', () => {
  class FakeMediaSource {
    static instances: FakeMediaSource[] = [];
    static isTypeSupported(): boolean { return true; }
    readyState = 'closed';
    constructor() { FakeMediaSource.instances.push(this); }
    addEventListener(): void {}
    removeEventListener(): void {}
  }
  let urls: unknown[];
  beforeEach(() => {
    FakeMediaSource.instances = [];
    urls = [];
    vi.stubGlobal('MediaSource', FakeMediaSource);
    vi.stubGlobal('URL', {
      createObjectURL: (o: unknown) => { urls.push(o); return 'blob:fake'; },
      revokeObjectURL: () => {},
    });
  });
  const riff = (): ArrayBuffer => new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]).buffer;
  const mp3 = (): ArrayBuffer => new Uint8Array([0xff, 0xf3, 1, 2]).buffer;

  it('a sniffing stream whose first chunk is WAV plays one WAV Blob, never MediaSource', () => {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    const h = q.enqueueStream('sui', 'fallback line', 1, { sniff: true });
    expect(urls).toEqual([]); // waiting for the first chunk
    expect(onSpeak).toHaveBeenCalledWith(true, 'sui', 'fallback line');
    h.push(riff());
    h.end();
    expect(FakeMediaSource.instances).toHaveLength(0);
    expect(urls).toHaveLength(1);
    expect((urls[0] as Blob).type).toBe('audio/wav');
    expect(FakeAudio.instances.at(-1)!.paused).toBe(false);
  });

  it('a sniffing stream of mp3 goes through MediaSource as before', () => {
    const q = createAudioQueue(vi.fn());
    const h = q.enqueueStream('sui', 'fish line', 1, { sniff: true });
    h.push(mp3());
    expect(FakeMediaSource.instances).toHaveLength(1);
    expect(urls[0]).toBe(FakeMediaSource.instances[0]);
  });

  it('without sniff a stream opens MediaSource at once (ElevenLabs path unchanged)', () => {
    const q = createAudioQueue(vi.fn());
    q.enqueueStream('sui', 'eleven line', 1);
    expect(FakeMediaSource.instances).toHaveLength(1);
  });

  it('hands every clip to the speaker delay once: all of it, or what a cut left (261227, T847)', () => {
    const followed: Array<{ el: unknown; bytes: number[][]; stopped: number }> = [];
    const q = createAudioQueue(vi.fn(), undefined, undefined, (el) => {
      const c = { el, bytes: [] as number[][], stopped: 0 };
      followed.push(c);
      return {
        audio: (parts) => void c.bytes.push(parts.flatMap((p) => [...new Uint8Array(p)])),
        stop: () => { c.stopped += 1; },
      };
    });
    const whole = q.enqueueStream('sui', 'streamed', 1);
    whole.push(mp3());
    whole.push(mp3());
    expect(followed[0]).toMatchObject({ el: FakeAudio.instances[0], bytes: [], stopped: 0 });
    whole.end();
    expect(followed[0].bytes).toEqual([[0xff, 0xf3, 1, 2, 0xff, 0xf3, 1, 2]]);
    FakeAudio.instances[0].dispatch('ended');
    expect(followed[0].stopped).toBe(1);
    const cut = q.enqueueStream('sui', 'cut', 1);
    cut.push(mp3());
    q.stop();
    cut.push(mp3());
    expect(followed[1]).toMatchObject({ bytes: [[0xff, 0xf3, 1, 2]], stopped: 1 });
    const p = createAudioQueue(vi.fn(), undefined, undefined, (el) => {
      const c = { el, bytes: [] as number[][], stopped: 0 };
      followed.push(c);
      return { audio: (parts) => void c.bytes.push(parts.map((b) => b.byteLength)), stop: () => { c.stopped += 1; } };
    });
    p.enqueue(riff(), 'sui', 'one blob', 1);
    expect(followed[2].bytes).toEqual([[8]]);
    p.stop();
    expect(followed[2].stopped).toBe(1);
  });

  it('clear() while sniffing drops the slot; late bytes are ignored', () => {
    const onDone = vi.fn();
    const q = createAudioQueue(vi.fn());
    const h = q.enqueueStream('sui', 'never heard', 1, { sniff: true, onDone });
    q.clear();
    h.push(riff());
    h.end();
    expect(urls).toEqual([]);
    expect(onDone).toHaveBeenCalledWith(false);
    expect(q.speaking()).toBe(false);
  });
});

describe('audioQueue big-event cut-in (261214, backseat QA6 fix-next 1)', () => {
  beforeEach(() => {
    vi.stubGlobal('window', globalThis);
  });
  type El = FakeAudio & { currentTime?: number; duration?: number };
  function line(
    q: ReturnType<typeof createAudioQueue>,
    text: string,
    turn: string,
    opts: { cutIn?: boolean; unprompted?: boolean; onDone?: (c: boolean) => void; id?: string; bytes?: boolean } = {},
  ) {
    const h = q.enqueueStream(opts.id ?? 'sui', text, 1, {
      blob: true,
      turn,
      ...(opts.cutIn ? { cutIn: true } : {}),
      // A cut-in line is one she says on her own (useVoiceStore sets both).
      ...(opts.unprompted ?? opts.cutIn ? { unprompted: true } : {}),
      ...(opts.onDone ? { onDone: opts.onDone } : {}),
    });
    if (opts.bytes !== false) {
      h.push(new ArrayBuffer(8));
      h.end();
    }
    return h;
  }
  const said = (onSpeak: ReturnType<typeof vi.fn>) => {
    const texts = onSpeak.mock.calls.filter((c) => c[0] === true).map((c) => c[2] as string | undefined);
    return texts.filter((t, i) => i === 0 || t !== texts[i - 1]);
  };
  /** Her own older line is playing: unprompted (an idle or event remark)
   *  unless `reply`, an answer to the player. */
  function answering(playedS: number, durationS?: number, reply = false) {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    const answerDone = vi.fn();
    line(q, 'a long answer about the build.', 'A', { onDone: answerDone, unprompted: !reply });
    const answer = FakeAudio.instances.at(-1)! as El;
    answer.currentTime = playedS;
    if (durationS !== undefined) answer.duration = durationS;
    return { q, onSpeak, answer, answerDone };
  }

  it('a kill line breaks into her own older remark once it has played a moment, with a short fade', async () => {
    const { q, onSpeak, answer, answerDone } = answering(3, 11);
    const killDone = vi.fn();
    line(q, 'Clean shot!', 'B', { cutIn: true, onDone: killDone });
    // Its bytes land right after the slot is reserved; the next check (at
    // most 100 ms) cuts in. The answer trails off.
    await vi.advanceTimersByTimeAsync(100);
    expect(said(onSpeak)).toEqual(['a long answer about the build.', 'Clean shot!']);
    expect(answerDone).toHaveBeenCalledExactlyOnceWith(false);
    expect(answer.paused).toBe(false);
    await vi.advanceTimersByTimeAsync(250);
    expect(answer.paused).toBe(true);
    // The answer's late 'ended' does not move the queue again.
    answer.dispatch('ended');
    const kill = FakeAudio.instances.at(-1)!;
    expect(kill).not.toBe(answer);
    expect(kill.paused).toBe(false);
    kill.dispatch('ended');
    expect(killDone).toHaveBeenCalledExactlyOnceWith(true);
    expect(q.speaking()).toBe(false);
  });

  it('waits until the answer has played CUT_IN_MIN_PLAYED_MS', async () => {
    const { q, onSpeak, answer } = answering(0.4, 11);
    line(q, 'Clean shot!', 'B', { cutIn: true });
    expect(said(onSpeak)).toEqual(['a long answer about the build.']);
    answer.currentTime = 1.0;
    await vi.advanceTimersByTimeAsync(500);
    expect(said(onSpeak)).toEqual(['a long answer about the build.']);
    answer.currentTime = 1.6;
    await vi.advanceTimersByTimeAsync(500);
    expect(said(onSpeak)).toEqual(['a long answer about the build.', 'Clean shot!']);
  });

  it('does not cut an answer that is about to end; the line follows it', () => {
    const { q, onSpeak, answer } = answering(10.2, 11);
    line(q, 'Clean shot!', 'B', { cutIn: true });
    expect(said(onSpeak)).toEqual(['a long answer about the build.']);
    answer.dispatch('ended');
    expect(said(onSpeak)).toEqual(['a long answer about the build.', 'Clean shot!']);
  });

  it('waits for its own audio, so she is not cut off into silence', async () => {
    const { q, onSpeak } = answering(3, 11);
    const h = line(q, 'Clean shot!', 'B', { cutIn: true, bytes: false });
    await vi.advanceTimersByTimeAsync(400);
    expect(said(onSpeak)).toEqual(['a long answer about the build.']);
    h.push(new ArrayBuffer(8));
    h.end();
    await vi.advanceTimersByTimeAsync(600);
    expect(said(onSpeak)).toEqual(['a long answer about the build.', 'Clean shot!']);
  });

  it('never cuts without the flag, within its own turn, another speaker, or while ducked', async () => {
    for (const setup of ['flag', 'turn', 'speaker', 'duck'] as const) {
      const { q, onSpeak } = answering(3, 11);
      if (setup === 'duck') q.duck(true);
      line(q, 'Clean shot!', setup === 'turn' ? 'A' : 'B', {
        cutIn: setup !== 'flag',
        id: setup === 'speaker' ? 'lyra' : 'sui',
      });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(said(onSpeak)).toEqual(['a long answer about the build.']);
      q.stop();
    }
  });

  it('never cuts an answer to the player; the kill line waits behind it (261214b, QA7)', async () => {
    const { q, onSpeak, answer, answerDone } = answering(3, 11, true);
    const killDone = vi.fn();
    line(q, 'Clean shot!', 'B', { cutIn: true, onDone: killDone });
    answer.currentTime = 6;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(said(onSpeak)).toEqual(['a long answer about the build.']);
    expect(answer.paused).toBe(false);
    expect(answerDone).not.toHaveBeenCalled();
    answer.dispatch('ended');
    expect(answerDone).toHaveBeenCalledExactlyOnceWith(true);
    expect(said(onSpeak)).toEqual(['a long answer about the build.', 'Clean shot!']);
  });

  it("a line she says on her own never drops the rest of an answer (261214b, QA7)", async () => {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    line(q, 'It is about two minutes.', 'A');
    const first = FakeAudio.instances.at(-1)! as El;
    first.currentTime = 2;
    first.duration = 4;
    const restDone = vi.fn();
    line(q, 'So hold the point.', 'A', { onDone: restDone });
    line(q, 'Clean shot!', 'B', { cutIn: true });
    await vi.advanceTimersByTimeAsync(2_000);
    first.dispatch('ended');
    expect(said(onSpeak)).toEqual(['It is about two minutes.', 'So hold the point.']);
    FakeAudio.instances.at(-1)!.dispatch('ended');
    expect(restDone).toHaveBeenCalledExactlyOnceWith(true);
    expect(said(onSpeak)).toEqual(['It is about two minutes.', 'So hold the point.', 'Clean shot!']);
  });

  it('a new answer still supersedes her queued remark (supersession unchanged for answers)', () => {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    line(q, 'Look at that tower.', 'A', { unprompted: true });
    const dropped = vi.fn();
    line(q, 'And the bridge.', 'A', { unprompted: true, onDone: dropped });
    line(q, 'Go left.', 'B');
    expect(dropped).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('a line split into parts cuts in like a one-part line (261214b, QA7)', async () => {
    const { q, onSpeak, answerDone } = answering(3, 11);
    line(q, 'Clean shot!', 'B', { cutIn: true });
    line(q, 'That was the last one.', 'B', { cutIn: true });
    await vi.advanceTimersByTimeAsync(100);
    expect(answerDone).toHaveBeenCalledExactlyOnceWith(false);
    expect(said(onSpeak)).toEqual(['a long answer about the build.', 'Clean shot!']);
    FakeAudio.instances.at(-1)!.dispatch('ended');
    expect(said(onSpeak)).toEqual(['a long answer about the build.', 'Clean shot!', 'That was the last one.']);
  });

  it('...also when its parts are reserved before their audio lands (sentence TTS)', async () => {
    const { q, onSpeak, answerDone } = answering(3, 11);
    const tts = createSentenceTts(q, async () => new ArrayBuffer(8), () => true);
    void tts(
      { characterId: 'sui', text: 'Clean shot! That was the last one.' },
      { rate: 1, turn: 'B', cutIn: true, unprompted: true, onError: () => {} },
    );
    await vi.advanceTimersByTimeAsync(600);
    expect(answerDone).toHaveBeenCalledExactlyOnceWith(false);
    expect(said(onSpeak)).toEqual(['a long answer about the build.', 'Clean shot!']);
  });
});

describe('audioQueue playhead hold (261214, backseat QA6 fix-next 6)', () => {
  function clip(q: ReturnType<typeof createAudioQueue>, text: string, stale?: () => boolean | number, onDone?: (c: boolean) => void) {
    const h = q.enqueueStream('sui', text, 1, { blob: true, ...(stale ? { stale } : {}), ...(onDone ? { onDone } : {}) });
    h.push(new ArrayBuffer(8));
    h.end();
    return h;
  }
  const said = (onSpeak: ReturnType<typeof vi.fn>) =>
    onSpeak.mock.calls.filter((c) => c[0] === true).map((c) => c[2] as string | undefined).filter((t, i, a) => i === 0 || t !== a[i - 1]);

  it('a number holds the clip unstarted, then asks again: plays when the mic closed', async () => {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    const verdicts: Array<boolean | number> = [300, false];
    const check = vi.fn(() => verdicts.shift()!);
    clip(q, 'round won!', check);
    expect(said(onSpeak)).toEqual([]);
    expect(q.speaking()).toBe(true);
    // Later clips keep their place behind it.
    clip(q, 'next one.');
    await vi.advanceTimersByTimeAsync(299);
    expect(said(onSpeak)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(2);
    expect(said(onSpeak)).toEqual(['round won!']);
  });

  it('...and drops it when the player turned out to be talking', async () => {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    const verdicts: Array<boolean | number> = [300, true];
    const done = vi.fn();
    clip(q, 'round won!', () => verdicts.shift()!, done);
    await vi.advanceTimersByTimeAsync(300);
    expect(done).toHaveBeenCalledExactlyOnceWith(false);
    expect(said(onSpeak)).toEqual([]);
    expect(q.speaking()).toBe(false);
  });

  it('a clear() during the hold drops it for good', async () => {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    const done = vi.fn();
    const check = vi.fn(() => 300);
    clip(q, 'round won!', check, done);
    q.clear();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(check).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledExactlyOnceWith(false);
    expect(said(onSpeak)).toEqual([]);
  });
});

describe('audioQueue: asked again when the audio is ready (261214b, QA7)', () => {
  const said = (onSpeak: ReturnType<typeof vi.fn>) =>
    onSpeak.mock.calls.filter((c) => c[0] === true).map((c) => c[2] as string | undefined).filter((t, i, a) => i === 0 || t !== a[i - 1]);
  const audible = () => FakeAudio.instances.filter((a) => !a.paused);

  for (const blob of [true, false]) {
    const route = blob ? 'a whole clip' : 'a stream';
    it(`${route}: the player started talking while it was synthesized, so it is dropped unheard`, () => {
      const onSpeak = vi.fn();
      const q = createAudioQueue(onSpeak);
      let talking = false;
      const check = vi.fn((_phase: 'slot' | 'start') => talking);
      const done = vi.fn();
      const h = q.enqueueStream('sui', 'round won, nice!', 1, { blob, stale: check, onDone: done });
      // The idle queue reached it at once, before any audio existed.
      expect(check.mock.calls).toEqual([['slot']]);
      talking = true;
      h.push(new ArrayBuffer(8));
      h.end();
      expect(check.mock.calls).toEqual([['slot'], ['start']]);
      expect(done).toHaveBeenCalledExactlyOnceWith(false);
      expect(audible()).toEqual([]);
      expect(q.speaking()).toBe(false);
      // The queue goes on.
      q.enqueueStream('sui', 'next one.', 1, { blob: true }).end();
      expect(said(onSpeak).at(-1)).toBe('next one.');
    });

    it(`${route}: it plays when the second ask says fresh, and can be held then`, async () => {
      const onSpeak = vi.fn();
      const q = createAudioQueue(onSpeak);
      const verdicts: Array<boolean | number> = [false, 300, false];
      const check = vi.fn(() => verdicts.shift()!);
      const h = q.enqueueStream('sui', 'round won, nice!', 1, { blob, stale: check });
      h.push(new ArrayBuffer(8));
      h.end();
      expect(check).toHaveBeenCalledTimes(2);
      expect(audible()).toEqual([]);
      await vi.advanceTimersByTimeAsync(300);
      expect(check).toHaveBeenCalledTimes(3);
      expect(said(onSpeak).at(-1)).toBe('round won, nice!');
      expect(audible()).toHaveLength(1);
    });
  }

  it('a clip whose audio is already here is asked once', () => {
    const q = createAudioQueue(vi.fn());
    const check = vi.fn(() => false);
    const h = q.enqueueStream('sui', 'busy line.', 1, { blob: true });
    h.push(new ArrayBuffer(8));
    h.end();
    const g = q.enqueueStream('sui', 'gated line.', 1, { blob: true, stale: check });
    g.push(new ArrayBuffer(8));
    g.end();
    FakeAudio.instances.at(-1)!.dispatch('ended');
    expect(check.mock.calls).toEqual([['start']]);
  });

  it('clear() while it waits for audio drops it; late bytes are ignored', () => {
    const q = createAudioQueue(vi.fn());
    const check = vi.fn(() => false);
    const done = vi.fn();
    const h = q.enqueueStream('sui', 'never heard.', 1, { blob: true, stale: check, onDone: done });
    q.clear();
    h.push(new ArrayBuffer(8));
    h.end();
    expect(check).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledExactlyOnceWith(false);
    expect(q.speaking()).toBe(false);
  });

  it('a failed synthesis while it waits moves the queue on', () => {
    const onSpeak = vi.fn();
    const q = createAudioQueue(onSpeak);
    const done = vi.fn();
    const h = q.enqueueStream('sui', 'never heard.', 1, { blob: true, stale: () => false, onDone: done });
    const next = q.enqueueStream('sui', 'next one.', 1, { blob: true });
    next.push(new ArrayBuffer(8));
    next.end();
    h.fail();
    expect(done).toHaveBeenCalledExactlyOnceWith(false);
    expect(said(onSpeak).at(-1)).toBe('next one.');
  });
});

describe('audioQueue answerLeftMs (261215, backseat QA8)', () => {
  type El = FakeAudio & { currentTime?: number; duration?: number };
  function clip(
    q: ReturnType<typeof createAudioQueue>,
    text: string,
    opts: { unprompted?: boolean; id?: string; bytes?: boolean; turn?: string } = {},
  ) {
    const h = q.enqueueStream(opts.id ?? 'sui', text, 1, {
      blob: true,
      turn: opts.turn ?? 'A',
      ...(opts.unprompted ? { unprompted: true } : {}),
    });
    if (opts.bytes !== false) {
      h.push(new ArrayBuffer(8));
      h.end();
    }
    return h;
  }

  it('is null with nothing queued, and for a remark she made on her own', () => {
    const q = createAudioQueue(vi.fn());
    expect(q.answerLeftMs('sui')).toBeNull();
    clip(q, 'nice view up there.', { unprompted: true });
    expect(q.answerLeftMs('sui')).toBeNull();
  });

  it('a playing answer: what its element has left', () => {
    const q = createAudioQueue(vi.fn());
    clip(q, 'The vault is on the right side, past the wall with the gap in the middle.');
    const el = FakeAudio.instances.at(-1)! as El;
    el.duration = 11;
    el.currentTime = 3;
    expect(q.answerLeftMs('sui')).toBe(8_000);
    expect(q.answerLeftMs('lyra')).toBeNull();
  });

  it('counts queued answer parts from their text, and the clips ahead of the last one', () => {
    const q = createAudioQueue(vi.fn());
    clip(q, 'First part.');
    const el = FakeAudio.instances.at(-1)! as El;
    el.duration = 2;
    el.currentTime = 1;
    const second = 'Second part of the answer, still to come.';
    clip(q, second, { bytes: false });
    expect(q.answerLeftMs('sui')).toBe(1_000 + estimateSpeechMs(second));
    // A remark queued after the answer does not extend it.
    clip(q, 'ooh.', { unprompted: true, turn: 'B' });
    expect(q.answerLeftMs('sui')).toBe(1_000 + estimateSpeechMs(second));
  });

  it('an answer waiting for its audio is estimated from its text', () => {
    const q = createAudioQueue(vi.fn());
    const text = 'Go round the top, the guard there is looking the other way.';
    clip(q, text, { bytes: false });
    expect(q.answerLeftMs('sui')).toBe(estimateSpeechMs(text));
  });

  it('goes back to null when the answer ends or is cleared', () => {
    const q = createAudioQueue(vi.fn());
    clip(q, 'Short answer.');
    FakeAudio.instances.at(-1)!.dispatch('ended');
    expect(q.answerLeftMs('sui')).toBeNull();
    clip(q, 'Another answer.');
    q.clear();
    expect(q.answerLeftMs('sui')).toBeNull();
  });
});

describe('a ready answer behind her older one (261228, T843)', () => {
  type Wait = { ms: number; behind?: string };
  const now = () => FakeAudio.instances.at(-1)!;
  /** A clip whose audio is here, as the cloud voices enqueue one. */
  function clip(
    q: ReturnType<typeof createAudioQueue>,
    text: string,
    o: { id?: string; turn?: string; unprompted?: boolean; stream?: boolean; bytes?: boolean } = {},
  ) {
    const waits: Wait[] = [];
    const h = q.enqueueStream(o.id ?? 'sui', text, 1, {
      ...(o.stream ? { sniff: true } : { blob: true }),
      turn: o.turn ?? 'A',
      ...(o.unprompted ? { unprompted: true } : {}),
      onHeard: (w) => waits.push(w),
    });
    const land = (): void => {
      h.push(new ArrayBuffer(8));
      h.end();
    };
    if (o.bytes !== false) land();
    return { waits, land };
  }

  for (const stream of [false, true]) {
    it(`${stream ? 'streamed' : 'whole'} clips: starts when the sentence playing ends; the wait is counted from its audio`, async () => {
      const q = createAudioQueue(vi.fn(), vi.fn());
      const a1 = clip(q, 'One.', { stream });
      now().dispatch('playing');
      const playing = now();
      const a2 = clip(q, 'Two.', { stream });
      await vi.advanceTimersByTimeAsync(1_000);
      const b = clip(q, 'The new answer.', { turn: 'B', stream, bytes: false });
      await vi.advanceTimersByTimeAsync(400);
      b.land();
      await vi.advanceTimersByTimeAsync(900);
      expect(playing.paused).toBe(false); // her sentence is not cut
      playing.dispatch('ended');
      expect(now()).not.toBe(playing);
      expect(b.waits).toEqual([]); // told when it sounds
      now().dispatch('playing');
      expect(b.waits).toEqual([{ ms: 900, behind: 'answer' }]);
      expect(a1.waits).toEqual([{ ms: 0 }]);
      expect(a2.waits).toEqual([]); // the rest of the older answer is not said
    });
  }

  it('says what was playing: a line of her own, or another companion', async () => {
    for (const [first, behind] of [[{ unprompted: true }, 'comment'], [{ id: 'lyra' }, 'other']] as const) {
      const q = createAudioQueue(vi.fn(), vi.fn());
      clip(q, 'Nice shot.', first);
      const playing = now();
      const b = clip(q, 'The answer.', { turn: 'B' });
      await vi.advanceTimersByTimeAsync(700);
      playing.dispatch('ended');
      now().dispatch('playing');
      expect(b.waits).toEqual([{ ms: 700, behind }]);
      q.stop();
    }
  });

  it('no wait when its audio came after the older clip had ended', async () => {
    const q = createAudioQueue(vi.fn(), vi.fn());
    clip(q, 'One.');
    const playing = now();
    const b = clip(q, 'The answer.', { turn: 'B', bytes: false });
    playing.dispatch('ended');
    await vi.advanceTimersByTimeAsync(500);
    b.land();
    now().dispatch('playing');
    expect(b.waits).toEqual([{ ms: 0 }]);
  });

  it('Kokoro: her older answer ends at its sentence too, and only the first sentence reports', async () => {
    const said: string[] = [];
    const q = createAudioQueue(vi.fn(), (_id, text) => said.push(text!));
    const speak = createSentenceTts(q, async () => new TextEncoder().encode('RIFFtest').buffer as ArrayBuffer, () => true);
    const settle = async () => {
      for (let i = 0; i < 30; i++) await Promise.resolve();
    };
    const waits: Wait[] = [];
    void speak({ characterId: 'sui', text: 'One here. Two here.' }, { rate: 1, turn: 'A', onError: vi.fn() });
    await settle();
    const playing = now();
    playing.dispatch('playing');
    void speak({ characterId: 'sui', text: 'New one. New two.' }, { rate: 1, turn: 'B', onError: vi.fn(), onHeard: (w) => waits.push(w) });
    await settle();
    await vi.advanceTimersByTimeAsync(600);
    playing.dispatch('ended');
    now().dispatch('playing');
    now().dispatch('ended');
    now().dispatch('playing');
    expect(said).toEqual(['One here.', 'New one.', 'New two.']);
    expect(waits).toEqual([{ ms: 600, behind: 'answer' }]);
  });
});
