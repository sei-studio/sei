/**
 * Backseat streaming STT (260728) — the glue between the normalized PCM feed
 * and the transcript ring.
 *
 * Reuses the EXACT Whisper worker voice calls ship (voice/whisperWorker.ts):
 * same model, same browser-cache download, same noise-hallucination filter. If
 * the player has ever made a voice call, the model is already on disk and this
 * costs nothing to start; if not, the first backseat session downloads ~40MB
 * once, in the background, and transcripts simply begin when it is ready —
 * a session is fully functional (video + gain) before and without STT.
 *
 * Policy lives in transcriptRing.ts (tested); this file owns the worker, the
 * accumulation buffer, and the clocks:
 *
 *   push()            accumulate 16 kHz mono PCM. When a full STT_CHUNK_MS is
 *                     pending and the worker is idle, transcribe it. Chunks
 *                     whose energy sits at the noise floor skip the worker
 *                     entirely — most game audio without speech costs nothing.
 *   tickTranscript()  what a tick calls: flush the in-progress tail through
 *                     Whisper (bounded by STT_FLUSH_WAIT_MS, the spec's "wait
 *                     a few milliseconds for the stt to catch up"), then
 *                     return the window's text.
 *
 * Ahead of the player's answer (261228, T843). Their own tick used to ask for
 * the flush once their words were ready, and then waited for it. Now
 * flushAhead() asks when they stop talking, so it runs while their words are
 * being transcribed. It transcribes a COPY of the audio pending so far: the
 * rolling chunk goes on as if nothing had happened, and replaces the copy's
 * text when it lands. The echo gate reads the same ring, so the copy stays
 * out of its first look (textAround) until someone asks for a flush, or until
 * the chunk itself would have been read by then.
 */

import {
  STT_CHUNK_MS,
  STT_FLUSH_WAIT_MS,
  STT_MIN_FLUSH_MS,
  STT_SAMPLE_RATE,
  TICK_TRANSCRIPT_MAX_CHARS,
  TICK_TRANSCRIPT_MS,
  TRANSCRIPT_KEEP_MS,
  USER_STT_FLUSH_WAIT_MS,
} from '../../../../shared/backseatIpc';
import { rmsDb } from './pcm';
import { whisperMirrorFirst } from '../voice/mirrorPref';
import {
  pushSegment,
  wantDispatch,
  windowText,
  type TranscriptSegment,
} from './transcriptRing';

/** Below this the chunk is treated as silence and never reaches the worker.
 *  Well under quiet dialogue (~-40 dBFS) but above the -100 floor, so muted
 *  and near-muted games skip Whisper entirely. */
const ENERGY_FLOOR_DB = -60;

/** Accumulation cap while the model is still downloading: keep only the most
 *  recent audio, because transcribing minutes-old sound when the model lands
 *  would backfill segments no tick will ever read. */
const MAX_PENDING_MS = 10_000;

/** A job slower than this stops holding up the tick that flushed it (the
 *  tick goes with what the ring already has). The job itself keeps running
 *  and still owns the stream until it answers; see dispatch(). */
const STT_SLOW_JOB_MS = 15_000;

/** A single job running past this is a wedged worker, not a slow one: the
 *  1-core harness that reproduced the pile-up answered within 24 s once jobs
 *  ran one at a time. See failWorker(). */
const STT_JOB_CEILING_MS = 90_000;
/** Worker replacements per session before the stream gives up for good. */
const STT_MAX_RESPAWNS = 2;

/** flushAhead() at a pause that may only be mid-sentence: at most one in this
 *  long, because each is a whole Whisper pass beside a running game. The end
 *  of an utterance always gets its own. */
const AHEAD_MIN_GAP_MS = 1_500;

/** 261228 (T843): how the player's own tick got its transcript. */
export interface PlayerFlush {
  /** 'skipped' = the screen's sound was already read through the end of their
   *  speech; 'settled' = it was within the wait; 'timeout' = it was not. */
  how: 'skipped' | 'settled' | 'timeout';
  /** How long before the tick the pass covering their speech had started.
   *  Absent when none had. */
  leadMs?: number;
}

export interface SttStream {
  /** Feed normalized PCM: mono Float32 at STT_SAMPLE_RATE. */
  push(pcm: Float32Array): void;
  /** Bounded flush, then the transcript window a tick should carry.
   *  Resolves '' when there is no audio, no speech, or no model yet. */
  /** `maxWaitMs` (261213) bounds the flush below STT_FLUSH_WAIT_MS; 0 reads
   *  what is already transcribed without waiting. `onWait` (261225, T796,
   *  reply_latency only) hears how a flush that did wait ended: 'settled'
   *  (the tail was judged, or there was nothing to judge) or 'timeout' (the
   *  bound ran out first). Not called when no wait was asked for.
   *  `through` (261228): only the audio up to this wall-clock time matters. A
   *  pass that covers it is waited for alone, or not at all once it is done. */
  tickTranscript(
    maxWaitMs?: number,
    onWait?: (how: 'settled' | 'timeout') => void,
    through?: number,
  ): Promise<string>;
  /**
   * 261228 (T843): the player stopped talking at `speechEnd`; start reading
   * the tail now. Never waits. `closed`: their utterance is over (false = a
   * pause they may talk on after).
   */
  flushAhead(speechEnd: number, closed: boolean): void;
  /**
   * 261228 (T843): the transcript for the player's own tick. A pass covering
   * their speech (up to `speechEnd`) that flushAhead() started has had its wait
   * while their words were transcribed, so it seldom costs the answer anything
   * (waitFor). With none under way, or a typed line (no `speechEnd`), it is as
   * before: flush now, wait up to USER_STT_FLUSH_WAIT_MS.
   */
  playerTranscript(speechEnd: number | undefined, onFlush?: (f: PlayerFlush) => void): Promise<string>;
  /** Echo gate (260807): every segment overlapping [t0, t1], joined. Reads
   *  what has been chewed so far — no flush, no cap; the gate compares words,
   *  it does not ship them to a model. A flushAhead() nobody has asked for yet
   *  is left out (see the header). */
  textAround(t0: number, t1: number): string;
  /**
   * 260925 act: wall-clock ms up to which the share audio has been JUDGED
   * (transcribed, or found silent). Past it the ring's silence means nothing
   * yet: the audio was not transcribed (no model, a wedged worker, a flush
   * that timed out). 0 before anything was judged.
   */
  judgedThrough(): number;
  stop(): void;
}

export function createSttStream(opts: { language?: string } = {}): SttStream {
  const segments: TranscriptSegment[] = [];

  let worker: Worker | null = null;
  let ready = false;
  let dead = false;
  let nextId = 1;
  const waiters = new Map<number, (text: string) => void>();

  /** Workers replaced after a crash or a job past STT_JOB_CEILING_MS. */
  let respawns = 0;

  function spawn(): void {
    ready = false;
    let w: Worker;
    try {
      w = new Worker(new URL('../voice/whisperWorker.ts', import.meta.url), {
        type: 'module',
      });
    } catch {
      dead = true;
      worker = null;
      return;
    }
    worker = w;
    w.onmessage = (e: MessageEvent) => {
      if (worker !== w) return; // a replaced worker's late message
      const msg = e.data as { type: string; id?: number; text?: string; message?: string };
      if (msg.type === 'ready') {
        ready = true;
        return;
      }
      if (msg.type === 'init-error') {
        // No model, no transcripts — the session stays fully functional.
        console.warn(`[sei] backseat stt unavailable: ${msg.message}`);
        failWorker('init-error', false);
        return;
      }
      if (msg.type === 'transcript' && typeof msg.id === 'number') {
        waiters.get(msg.id)?.(msg.text ?? '');
        waiters.delete(msg.id);
      }
    };
    // 261121: with one job in flight, a worker that dies without answering
    // would hold the stream forever. A crash (an uncaught error, a WASM
    // abort, an undeserializable message) fails the job and replaces the
    // worker, so a session keeps its transcript.
    w.onerror = (e: ErrorEvent) => {
      e.preventDefault?.();
      if (worker === w) failWorker(`worker error: ${e.message ?? 'unknown'}`, true);
    };
    w.onmessageerror = () => {
      if (worker === w) failWorker('worker messageerror', true);
    };
    w.postMessage({ type: 'init', language: opts.language ?? 'en', mirrorFirst: whisperMirrorFirst() });
  }

  /** Accumulated PCM since the last dispatch, plus when its audio began. */
  let pending: Float32Array[] = [];
  let pendingSamples = 0;
  let pendingStartedAt = 0;
  let busy = false;
  /** A flush arrived while a job was in flight: transcribe the tail too when
   *  it completes, before settling (all inside the tick's bounded wait). */
  let flushArmed = false;
  /** Resolvers waiting on the CURRENT dispatch (the flush path). */
  let settleWaiters: Array<() => void> = [];
  /** 261228: resolvers waiting only for the audio up to `through`. */
  let coverWaiters: Array<{ through: number; done: () => void }> = [];

  /** One Whisper pass: the end of its audio, and when it started. */
  interface Pass {
    t1: number;
    startedAt: number;
    /** flushAhead()'s copy, not the rolling chunk itself. */
    copy: boolean;
  }
  /** The pass in flight, and the last rolling chunk that landed. */
  let inflight: Pass | null = null;
  let lastChunk: Pass | null = null;
  /** How long the last answered pass took: about what the next one will. */
  let lastPassMs = 0;

  /** The newest flushAhead() pass, once it answered: provisional text for
   *  audio the rolling chunk still holds. Dropped when that chunk lands. */
  let ahead: (Pass & TranscriptSegment & { landedAt: number }) | null = null;
  /** flushAhead() was asked for and has not started: a pass is in flight, or
   *  the tail is still too short. */
  let aheadWanted = false;
  /** The ahead text a flush has asked for: part of the transcript from then
   *  on, like any flushed tail. */
  let aheadSeen: TranscriptSegment | null = null;
  /** A flush asked while it was still running: it is seen when it lands. */
  let aheadAsked = false;
  let aheadAt = 0;
  /** See SttStream.judgedThrough. */
  let judgedUntil = 0;
  const judged = (t: number): void => {
    if (t > judgedUntil) judgedUntil = t;
  };

  /** The in-flight job's slow-tick and ceiling timers. */
  let jobTimers: ReturnType<typeof setTimeout>[] = [];

  /**
   * The worker crashed, failed to load, or sat on a job past the ceiling.
   * Fail the in-flight job (its audio is gone, the stream is free again),
   * release any waiting tick, and either replace the worker (up to
   * STT_MAX_RESPAWNS per session, same language and mirror options) or mark
   * the stream dead. A replacement is not ready until its model loads; audio
   * meanwhile is dropped exactly as during the first-run download.
   */
  function failWorker(reason: string, respawn: boolean): void {
    const old = worker;
    worker = null;
    ready = false;
    old?.terminate();
    for (const t of jobTimers) clearTimeout(t);
    jobTimers = [];
    waiters.clear();
    busy = false;
    inflight = null;
    flushArmed = false;
    aheadWanted = false;
    keepAhead(); // the chunk that would have replaced it may be the one that died
    if (respawn && !dead && respawns < STT_MAX_RESPAWNS) {
      respawns++;
      console.warn(`[sei] backseat stt worker replaced (${reason}), ${respawns}/${STT_MAX_RESPAWNS}`);
      spawn();
    } else {
      if (!dead) console.warn(`[sei] backseat stt stopped (${reason})`);
      dead = true;
      pending = [];
      pendingSamples = 0;
    }
    settle();
    wakeCovered(true);
  }

  const pendingMs = (): number => (pendingSamples / STT_SAMPLE_RATE) * 1000;

  function settle(): void {
    const w = settleWaiters;
    settleWaiters = [];
    for (const resolve of w) resolve();
  }

  const judgedThrough = (): number => Math.max(judgedUntil, ahead?.t1 ?? 0);

  /** Release whoever waited only for audio that has been judged by now. */
  function wakeCovered(all = false): void {
    const through = judgedThrough();
    const done = coverWaiters.filter((w) => all || w.through <= through);
    if (!done.length) return;
    coverWaiters = coverWaiters.filter((w) => !done.includes(w));
    for (const w of done) w.done();
  }

  /** The chunk that would have replaced the ahead text will not: keep it. */
  function keepAhead(): void {
    if (!ahead) return;
    if (ahead.text) {
      pushSegment(segments, { t0: ahead.t0, t1: ahead.t1, text: ahead.text }, Date.now(), TRANSCRIPT_KEEP_MS);
    }
    judged(ahead.t1);
    ahead = aheadSeen = null;
  }

  /** The rolling audio [t0, t1] was judged: ahead text for it is superseded.
   *  Unless it is older than all of it (audio trimmed at MAX_PENDING_MS). */
  function chunkJudged(t0: number, pass: Pass): void {
    if (ahead && t0 >= ahead.t1) keepAhead();
    ahead = aheadSeen = null;
    lastChunk = pass;
    judged(pass.t1);
  }

  /** The ring as readers see it. `asked` false = the echo gate's first look:
   *  it must find what it would have found without flushAhead(), so the ahead
   *  text shows once the rolling chunk holding the same audio is due. */
  function readable(asked: boolean): TranscriptSegment[] {
    if (!ahead) return segments;
    const due = Date.now() >= ahead.t0 + STT_CHUNK_MS + (ahead.landedAt - ahead.startedAt);
    const seen = asked || due ? ahead : aheadSeen;
    return seen?.text ? [...segments, seen] : segments;
  }

  function aheadLanded(pass: Pass, t0: number, text: string): void {
    ahead = { ...pass, t0, text, landedAt: Date.now() };
    if (aheadAsked) aheadSeen = ahead;
    aheadAsked = false;
  }

  /** `copy` = flushAhead(): transcribe what is pending and leave it pending. */
  function dispatch(copy = false): void {
    const frames = pending;
    const samples = pendingSamples;
    const t0 = pendingStartedAt;
    const t1 = Date.now();
    const pass: Pass = { t1, startedAt: t1, copy };
    aheadWanted = false; // either way this pass covers what it was wanted for
    if (!copy) {
      pending = [];
      pendingSamples = 0;
    }

    const audio = new Float32Array(samples);
    let off = 0;
    for (const f of frames) {
      audio.set(f, off);
      off += f.length;
    }

    // Silence never reaches the worker; the empty segment is simply not added.
    if (!worker || !ready || rmsDb(audio) < ENERGY_FLOOR_DB) {
      // Silence is a judgement; audio with no model to hear it is not.
      if (samples && rmsDb(audio) < ENERGY_FLOOR_DB) {
        if (copy) aheadLanded(pass, t0, '');
        else chunkJudged(t0, pass);
      }
      if (!copy) settle();
      wakeCovered();
      return;
    }

    busy = true;
    inflight = pass;
    const id = nextId++;
    // 261121: a slow job releases the tick waiting on it, NOT the stream.
    // This used to clear `busy` here too, so a Whisper that ran slower than
    // real time (a CPU-starved machine: a game, two clip encoders and
    // the call's own Whisper all at once) was handed a new job every 15 s on
    // top of the ones it had not finished. The worker runs every message it
    // gets concurrently, so the backlog grew without bound, each job holding
    // its own inference buffers: measured on a 1-core quota, 5+ jobs in
    // flight at 30-60 s each and renderer malloc climbing past 1.4 GB, which
    // is the v0.7.0 backseat renderer OOM. Now there is exactly one job in
    // flight; audio that arrives meanwhile stays capped at MAX_PENDING_MS,
    // so a late answer is followed by the newest audio, not a queue of old.
    const timeout = setTimeout(() => {
      if (waiters.has(id)) settle();
    }, STT_SLOW_JOB_MS);
    // Past the ceiling the worker is taken for wedged, not slow: it is
    // terminated (which frees whatever the job holds) and replaced.
    const ceiling = setTimeout(() => {
      if (waiters.has(id)) failWorker(`job ${id} past ${STT_JOB_CEILING_MS} ms`, true);
    }, STT_JOB_CEILING_MS);
    jobTimers = [timeout, ceiling];
    waiters.set(id, (text) => {
      clearTimeout(timeout);
      clearTimeout(ceiling);
      jobTimers = [];
      busy = false;
      inflight = null;
      lastPassMs = Date.now() - pass.startedAt;
      if (copy) {
        aheadLanded(pass, t0, text);
      } else {
        chunkJudged(t0, pass);
        if (text) pushSegment(segments, { t0, t1, text }, Date.now(), TRANSCRIPT_KEEP_MS);
      }
      wakeCovered();
      if (flushArmed) {
        // A tick is waiting on the tail that piled up behind this job.
        flushArmed = false;
        maybeDispatch(true);
        return;
      }
      settle();
      // Audio kept arriving while we transcribed; if a whole chunk piled up,
      // keep the pipeline hot rather than waiting for the next push().
      pump();
    });
    worker.postMessage({ type: 'transcribe', id, audio }, [audio.buffer]);
  }

  function maybeDispatch(flush: boolean): void {
    if (dead) {
      pending = [];
      pendingSamples = 0;
      settle();
      return;
    }
    if (
      wantDispatch({
        pendingMs: pendingMs(),
        busy,
        flush,
        chunkMs: STT_CHUNK_MS,
        minFlushMs: STT_MIN_FLUSH_MS,
      })
    ) {
      dispatch();
    } else if (flush && busy) {
      // The in-flight job's completion will re-run the flush for the tail.
      flushArmed = true;
    } else if (flush) {
      // Nothing worth transcribing: the flush is already settled.
      settle();
    }
  }

  /** What the audio so far calls for: a full rolling chunk, else the ahead
   *  pass that was waiting for the worker or for enough audio. */
  function pump(): void {
    maybeDispatch(false);
    if (aheadWanted && !busy && !dead && pendingMs() >= STT_MIN_FLUSH_MS) dispatch(true);
  }

  /** A pass whose audio reaches `through`: a landed one, else the one running. */
  function passCovering(through: number): Pass | null {
    for (const p of [ahead, lastChunk, inflight]) if (p && p.t1 >= through) return p;
    return null;
  }

  /**
   * How long the player's tick waits for a pass that is still running. One that
   * runs only because it was started early has USER_STT_FLUSH_WAIT_MS from its
   * start: without the head start it would begin now, so past that the tick
   * would have left without it too. The rolling chunk, an early pass that holds
   * it up, and one the echo gate has already waited on keep the whole wait,
   * because their words did make the tick before; except when the pass cannot
   * land in time at the speed of the last one.
   */
  function waitFor(pass: Pass, now: number): number {
    const early = pass.copy && !aheadAsked && now < pendingStartedAt + STT_CHUNK_MS;
    if (early) return Math.max(0, pass.startedAt + USER_STT_FLUSH_WAIT_MS - now);
    return pass.startedAt + lastPassMs > now + USER_STT_FLUSH_WAIT_MS ? 0 : USER_STT_FLUSH_WAIT_MS;
  }

  async function transcript(
    maxWaitMs: number,
    onWait?: (how: 'settled' | 'timeout') => void,
    through?: number,
  ): Promise<string> {
    aheadAsked = aheadWanted || inflight?.copy === true;
    // Bounded wait: let the current job finish and the tail go through, but
    // never hold a tick longer than STT_FLUSH_WAIT_MS past its trigger.
    const waitMs = Math.max(0, Math.min(maxWaitMs, STT_FLUSH_WAIT_MS));
    const report = (how: 'settled' | 'timeout'): void => {
      try {
        onWait?.(how);
      } catch {
        /* telemetry never holds a tick */
      }
    };
    if (waitMs > 0 && through !== undefined && judgedThrough() >= through) {
      report('settled');
    } else if (waitMs > 0) {
      await new Promise<void>((resolve) => {
        const waiter = (): void => {
          clearTimeout(timer);
          report('settled');
          resolve();
        };
        // On timeout the waiter leaves the list too: with one job allowed in
        // flight, a slow Whisper can hold the list open for a long time.
        const timer = setTimeout(() => {
          settleWaiters = settleWaiters.filter((w) => w !== waiter);
          coverWaiters = coverWaiters.filter((w) => w.done !== waiter);
          report('timeout');
          resolve();
        }, waitMs);
        // A pass covering all that matters is running, or next in line: wait
        // for it alone, not for the sound that came in since.
        if (through !== undefined && inflight && (inflight.t1 >= through || aheadWanted)) {
          coverWaiters.push({ through, done: waiter });
          return;
        }
        settleWaiters.push(waiter);
        maybeDispatch(true);
      });
    }
    aheadSeen = ahead;
    return windowText(readable(true), Date.now(), TICK_TRANSCRIPT_MS, TICK_TRANSCRIPT_MAX_CHARS);
  }

  spawn();

  return {
    push(pcm: Float32Array): void {
      if (dead || !pcm.length) return;
      if (pendingSamples === 0) {
        // The chunk's audio ends now and began (chunk length) ago.
        pendingStartedAt = Date.now() - (pcm.length / STT_SAMPLE_RATE) * 1000;
      }
      pending.push(pcm);
      pendingSamples += pcm.length;
      // Model still downloading: retain only the tail (see MAX_PENDING_MS).
      while (pendingMs() > MAX_PENDING_MS && pending.length > 1) {
        const droppedFrame = pending.shift()!;
        pendingSamples -= droppedFrame.length;
        pendingStartedAt += (droppedFrame.length / STT_SAMPLE_RATE) * 1000;
      }
      pump();
    },

    tickTranscript: (maxWaitMs = STT_FLUSH_WAIT_MS, onWait, through) => transcript(maxWaitMs, onWait, through),

    flushAhead(speechEnd: number, closed: boolean): void {
      if (dead || !worker || !ready || passCovering(speechEnd)) return;
      const now = Date.now();
      if (!closed && now - aheadAt < AHEAD_MIN_GAP_MS) return;
      aheadAt = now;
      aheadWanted = true;
      pump();
    },

    async playerTranscript(speechEnd, onFlush): Promise<string> {
      const pass = speechEnd === undefined ? null : passCovering(speechEnd);
      const now = Date.now();
      const lead = pass ? Math.max(0, now - pass.startedAt) : undefined;
      const flush: PlayerFlush = { how: 'timeout', ...(lead !== undefined ? { leadMs: lead } : {}) };
      if (speechEnd !== undefined && judgedThrough() >= speechEnd) flush.how = 'skipped';
      const waitMs = flush.how === 'skipped' ? 0 : pass ? waitFor(pass, now) : USER_STT_FLUSH_WAIT_MS;
      const text = await transcript(waitMs, (how) => (flush.how = how), speechEnd);
      try {
        onFlush?.(flush);
      } catch {
        /* telemetry never holds a tick */
      }
      return text;
    },

    judgedThrough,

    textAround(t0: number, t1: number): string {
      return readable(false)
        .filter((s) => s.t1 >= t0 && s.t0 <= t1)
        .map((s) => s.text.trim())
        .filter(Boolean)
        .join(' ');
    },

    stop(): void {
      dead = true;
      worker?.terminate();
      worker = null;
      for (const t of jobTimers) clearTimeout(t);
      jobTimers = [];
      waiters.clear();
      pending = [];
      pendingSamples = 0;
      inflight = null;
      ahead = aheadSeen = null;
      aheadWanted = false;
      settle();
      wakeCovered(true);
      segments.length = 0;
    },
  };
}
