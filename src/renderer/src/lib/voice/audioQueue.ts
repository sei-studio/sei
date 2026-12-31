/**
 * Sequential companion-speech playback (260705).
 *
 * TTS clips arrive per say()-line / chat bubble; this queue plays them in
 * arrival order through a single HTMLAudioElement so overlapping replies never
 * talk over each other. `onSpeakingChange` reports the PLAYHEAD (which slot is
 * occupied) and drives the dictation half-duplex hold; `onAudible` reports the
 * first real sample and is what every visible sign of speech follows. The two
 * are a whole TTS round trip apart on a streamed clip — see onAudible.
 *
 * 260705 streaming: enqueueStream() reserves a queue slot BEFORE the audio
 * exists and plays it through MediaSource as chunks arrive from the proxy's
 * ElevenLabs stream — first audio lands as soon as the first mp3 chunk does,
 * instead of after the whole clip downloads. Slots are reserved at request
 * time, so reply order is preserved even when fetches resolve out of order.
 * When MSE can't take audio/mpeg (never on Chromium in practice) the handle
 * degrades to collect-then-play.
 *
 * clear() (barge-in) drops everything without killing the queue; stop() is
 * the permanent end-of-call teardown.
 *
 * 260731 pitch: `rate` used to be an HTMLAudioElement playbackRate with
 * preservesPitch off, paid for by a matching slowdown asked of ElevenLabs at
 * synthesis. It is now a true pitch shift applied locally (see pitchBus.ts) and
 * the clip arrives at its natural pace. The parameter name and meaning are
 * unchanged — 1 is as recorded, >1 is higher.
 */
import type { LineLostWhy, LineTrouble } from '@shared/callLines';
import type { QueueBlocker, QueueWait } from './queueWait';
import * as defaultPitchBus from './pitchBus';
import { tapClipLevel } from './avatarLevelTap';
import type { PlaybackReference } from './playbackReference';

export interface TtsStreamHandle {
  /** Append encoded audio/mpeg bytes as they arrive. */
  push(chunk: ArrayBuffer): void;
  /** All chunks delivered — the clip may finish playing out. */
  end(): void;
  /** Upstream failed. Whatever already arrived plays out; nothing more comes. */
  fail(): void;
}

export interface AudioQueue {
  /** Enqueue a complete encoded clip (audio/mpeg bytes) spoken by `characterId`.
   * `text` is the line being spoken, reported back via onSpeakingChange when this
   * clip reaches the playhead so captions track the audio (not the enqueue order).
   * `rate` (default 1) is the per-character voice-pitch knob: >1 speaks higher,
   * at the SAME pace (ElevenLabs has no pitch parameter, so the shift happens
   * here at playback — see pitchBus.ts).
   *
   * This takes its slot at CALL time, which for a clip fetched whole is AFTER
   * its synthesis finished — so it lands behind any line enqueued in the
   * meantime. That REORDERED live replies (260729): every line under
   * STREAM_MIN_CHARS takes the fetch-whole path, so "oh." was emitted first and
   * heard last, behind the long sentence that reserved its slot instantly. A
   * caller whose clip belongs at a fixed position must reserve with
   * `enqueueStream(..., { blob: true })` instead. */
  enqueue(buf: ArrayBuffer, characterId: string, text?: string, rate?: number): void;
  /** Reserve the next slot for a clip (spoken by `characterId`) that will stream in.
   * `text` is the line being spoken, `rate` the pitch/pace shift (see enqueue).
   *
   * `opts.blob` reserves the slot but plays the finished clip from ONE Blob
   * instead of through MediaSource (260729) — for a clip fetched whole, which
   * must still hold its place in the reply. See the reordering note on
   * `enqueue`.
   *
   * `opts.turn` (260806) tags the clip with the turn its line belongs to.
   * Enqueuing a clip whose tag DIFFERS from a queued clip's (same speaker)
   * drops the queued one: the reply it belonged to has been superseded by a
   * newer turn, and playing it out would put the voice a whole turn behind
   * whatever the two of you are looking at (the backseat drift). The clip at
   * the playhead is never touched — the current sentence finishes, then
   * playback jumps to the new turn. Untagged clips are never dropped.
   *
   * `opts.onDone` (260925) is called exactly once for this clip: `true` when
   * it played to its natural end, audibly (not deafened); `false` when it was
   * cut off (barge-in clear, stop), superseded, failed, or empty. */
  enqueueStream(
    characterId: string,
    text?: string,
    rate?: number,
    opts?: {
      blob?: boolean;
      turn?: string;
      onDone?: (completed: boolean) => void;
      /** 261010: asked as this clip reaches the playhead; true drops it
       *  unplayed (onDone(false)). The backseat staleness gate.
       *  261214: a number holds it at the playhead that many ms and asks
       *  again (the player's mic just opened: wait to see if they talk).
       *  261214b (QA7): `phase` says which ask it is. 'start' is the last one,
       *  made when the clip's audio is here and it is about to be heard.
       *  'slot' is an earlier one, made when an idle queue reaches a clip
       *  whose audio is still being synthesized: the clip then waits for its
       *  audio and is asked again with 'start', because the player may have
       *  started talking in that gap (about one TTS round trip). */
      stale?: (phase: 'slot' | 'start') => boolean | number;
      /** 261214 (backseat QA6 fix-next 1): this clip may cut in on the same
       *  speaker's clip from an OLDER turn that is playing, once that one
       *  has played CUT_IN_MIN_PLAYED_MS (a short fade, like her breaking off
       *  to react). Set on a big event line (a kill, a death, a win): queued
       *  behind her own long answer it went stale and was dropped unheard.
       *  261214b (QA7): only into an `unprompted` clip; an answer to the
       *  player is never cut, the line waits behind it. */
      cutIn?: boolean;
      /** 261214b (backseat QA7): a line she said on her own, not an answer
       *  to the player. Only such a clip can be cut by a cutIn clip, and an
       *  unprompted clip never supersedes (drops) a queued clip that is not
       *  unprompted: the rest of her answer still plays, the new line waits
       *  behind it. Absent = an answer, never cut. */
      unprompted?: boolean;
      /** 261228 (T843, reply_latency only): this clip's first sound, told just
       *  before onAudible, with how long it had waited ready behind another. */
      onHeard?: (wait: QueueWait) => void;
      /** 261231 (T879): the queue gave this clip up by itself, just before
       *  onDone(false), or it is heard although all of it was handed over
       *  before the element had read any (`late_ready`, told at its first
       *  sound). See shared/callLines.ts. */
      onTrouble?: (what: LineTrouble) => void;
      /** 261103: the stream may turn out to be ONE WAV clip instead of mp3
       *  (Fish Audio's Fast-voice fallback). The clip waits for its first
       *  chunk before choosing MediaSource or one Blob. */
      sniff?: boolean;
    },
  ): TtsStreamHandle;
  /** True while a clip is playing (or queued clips remain). */
  speaking(): boolean;
  /**
   * 261215 (backseat QA8): about how long until `characterId`'s answer to the
   * player has finished playing, in ms: the clip at the playhead plus every
   * queued clip up to and including that speaker's last clip that is not
   * `unprompted`. Null when no such clip is playing or queued. A clip whose
   * length is not known yet (still being synthesized or streamed) is
   * estimated from its text (estimateSpeechMs). Backseat uses it to hold a
   * screen look that could only be heard after the line went stale.
   */
  answerLeftMs(characterId: string): number | null;
  /** `characterId` has a clip playing or waiting (its audio may still be on
   *  its way). */
  hasLines(characterId: string): boolean;
  /** 261231 (T879): `characterId` left the call: stop their clip (the barge-in
   *  fade) and drop their waiting ones. Everyone else's stay and move up. */
  dropSpeaker(characterId: string): void;
  /** Barge-in: stop playback and drop everything queued; queue stays usable. */
  clear(): void;
  /**
   * Provisional barge-in (260804): silence the current clip without dropping
   * it, so it can be brought back if the noise that triggered this turns out
   * not to have been a word.
   *
   * This is what lets the barge-in trigger be a hair-trigger. A false clear()
   * destroys the line; a false duck costs a short pause.
   *
   * 261031: the duck PAUSES the clip (after the volume ramp) and un-ducking
   * resumes it where it stopped. It used to only mute it while it kept
   * playing, so every false duck silently skipped the words spoken under it
   * (about a second each, several times a minute over a loud game). A clip
   * that reaches the playhead while ducked waits, unstarted, the same way.
   */
  duck(ducked: boolean): void;
  /** Deafen (260705): silence the output without pausing it — clips keep
   * "playing" (order/timing preserved) so undeafening rejoins live. */
  setOutputMuted(muted: boolean): void;
  /** Permanent teardown: stop playback, drop everything, refuse new work. */
  stop(): void;
}

type BufferItem = { kind: 'buffer'; buf: ArrayBuffer; characterId: string; text?: string; rate: number };
type StreamItem = {
  kind: 'stream';
  /** Which companion is speaking this clip (drives per-companion speaking state). */
  characterId: string;
  /** The line being spoken — surfaced to captions when this clip starts playing. */
  text?: string;
  /** Pitch shift applied at playback (pace unchanged; 1 = as recorded). */
  rate: number;
  /** Turn tag: a same-speaker clip with a DIFFERENT tag supersedes this one
   *  while it is still queued (see enqueueStream). Absent = never dropped. */
  turn?: string;
  /** Play from one Blob once complete, never through MediaSource (see enqueueStream). */
  blob: boolean;
  /** Choose the container from the first chunk (see enqueueStream's opts.sniff). */
  sniff: boolean;
  chunks: ArrayBuffer[];
  ended: boolean;
  failed: boolean;
  dropped: boolean;
  /** Set while this item is the one playing — new chunks flow straight in. */
  onChunk: ((c: ArrayBuffer) => void) | null;
  onEnd: (() => void) | null;
  /** Once-only completion report (see enqueueStream's opts.onDone). */
  onDone: ((completed: boolean) => void) | null;
  /** Playhead check (see enqueueStream's opts.stale). */
  stale: ((phase: 'slot' | 'start') => boolean | number) | null;
  /** May cut in on an older turn's clip (see enqueueStream's opts.cutIn). */
  cutIn: boolean;
  /** She said it on her own: a cut-in may break into it (opts.unprompted). */
  unprompted: boolean;
  /** 261228 (T843): see enqueueStream's opts.onHeard. */
  onHeard: ((wait: QueueWait) => void) | null;
  /** 261231 (T879): see enqueueStream's opts.onTrouble. */
  onTrouble: ((what: LineTrouble) => void) | null;
  /** When its audio was ready while another clip had the playhead, and whose. */
  readyBehind: { at: number; behind: QueueBlocker } | null;
};

/** Wrap a completion callback so only its first call counts. */
function once(fn?: (completed: boolean) => void): ((completed: boolean) => void) | null {
  if (!fn) return null;
  let fired = false;
  return (completed) => {
    if (fired) return;
    fired = true;
    try {
      fn(completed);
    } catch {
      /* a report must never break playback */
    }
  };
}
type Item = BufferItem | StreamItem;

/** 261214: a cut-in waits until the clip it cuts has played this long, so
 *  she breaks off a sentence the player has started hearing rather than
 *  swallowing it whole. */
export const CUT_IN_MIN_PLAYED_MS = 1_500;
/** ...and does not cut a clip with less than this left: it ends soon anyway. */
export const CUT_IN_MIN_LEFT_MS = 1_200;
/** How the cut clip trails off (the barge-in fade is 140 ms). */
export const CUT_IN_FADE_MS = 180;
/** Longest a playhead hold (opts.stale returning a number) may last. */
export const PLAYHEAD_HOLD_MAX_MS = 1_000;

/** 261215: about how long a line takes to say, per character of text. The
 *  QA8 answers ran 66-72 ms a character (a 155-character answer in 11.2 s). */
export const SPEECH_MS_PER_CHAR = 65;
/** A clip's length before its audio is here, from its text (answerLeftMs). */
export function estimateSpeechMs(text: string | undefined): number {
  return Math.max(600, (text?.trim().length ?? 0) * SPEECH_MS_PER_CHAR);
}

const canStreamMpeg = (): boolean =>
  typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('audio/mpeg');

/**
 * A short run of silent MPEG-1 Layer III frames (128kbps, 44.1kHz), appended to
 * the END of every TTS clip. Chromium's MP3 decoder needs the NEXT frame header
 * to finalize the previous frame, so the true last frame of a clip gets dropped
 * at end-of-stream — heard as the last word cut off abruptly. A few trailing
 * silent frames (~100ms) give the real final frame something to lean on so it
 * plays out in full. Each frame: sync header FF FB 90 C4 then zeroed side-info +
 * main-data (silence); length 417 bytes for these params. Built at runtime (no
 * base64 asset); if the decoder ever rejects it, the append simply no-ops and we
 * fall back to today's behavior.
 *
 * 260726: the 4th header byte was 0x00, which declares STEREO. Every clip
 * ElevenLabs returns under main's ELEVENLABS_OUTPUT_FORMAT (mp3_44100_128) is
 * MONO (verified against cached clips: their frames are FF FB 90 C4), so the
 * padding forced a channel-mode change at the exact frame boundary the padding
 * exists to protect. 0xC4 matches the stream: mode 11 (single channel),
 * original bit set, no emphasis. Keep this header in sync if the output format
 * constant in src/main/voice/tts.ts ever changes — bitrate and sample rate are
 * baked into both this header and FRAME.
 */
function buildSilenceMp3(frames = 4): ArrayBuffer {
  const FRAME = 417;
  const out = new Uint8Array(FRAME * frames);
  for (let i = 0; i < frames; i++) {
    const off = i * FRAME;
    out[off] = 0xff;
    out[off + 1] = 0xfb;
    out[off + 2] = 0x90;
    out[off + 3] = 0xc4;
    // remaining bytes stay 0 → decoded silence
  }
  return out.buffer;
}
const SILENCE_MP3 = buildSilenceMp3();

/**
 * The pitch shifter, injectable so the queue's own tests stay in jsdom (there
 * is no AudioContext there, and stubbing Web Audio to test a barge-in fade
 * would be testing the stub). Production always takes the default.
 */
export interface PitchBus {
  attach(el: HTMLAudioElement, rate: number): (() => void) | null;
}

export function createAudioQueue(
  onSpeakingChange: (speaking: boolean, characterId: string | null, text?: string) => void,
  /**
   * 260726: a clip just produced its FIRST audible sample. Distinct from
   * onSpeakingChange(true), which fires when the slot reaches the playhead —
   * for a streamed clip that is before the TTS request has even been sent, so
   * the whole synthesis round trip sits between the two. The barge-in grace
   * window (AEC convergence) must be armed from THIS event, not from the slot:
   * on the call's first line the round trip is the coldest of the session and
   * used to consume the entire window in silence, leaving the greeting
   * interruptible from its first spoken word. Fires once per clip.
   *
   * It carries the speaker and the line because it is also the only honest
   * "sound is coming out NOW" signal, and every visible sign of speech — the
   * avatar ring, the caption, a call scene's talking animation — has to agree
   * with it rather than with the slot (260730).
   */
  onAudible?: (characterId: string, text?: string) => void,
  pitchBus: PitchBus = defaultPitchBus,
  /** 261227 (T847): follows each clip to measure how late the speakers are. */
  reference?: PlaybackReference,
): AudioQueue {
  const pending: Item[] = [];
  let current: HTMLAudioElement | null = null;
  /** Who is speaking the current clip, for which turn, and whether she said
   *  it unprompted (cut-in). */
  let currentMeta: { characterId: string; turn?: string; unprompted: boolean } | null = null;
  /** 261215: the item at the playhead, of either kind, for answerLeftMs.
   *  `exact`: its element holds the whole clip, so its duration is final. */
  let currentInfo: { characterId: string; text?: string; unprompted: boolean; exact: boolean } | null = null;
  /** 261228: the current clip's onHeard, bound to how long it waited. */
  let currentHeard: (() => void) | null = null;
  /** A cut-in waiting for the current clip to have played long enough. */
  let cutTimer: ReturnType<typeof setTimeout> | null = null;
  /** A clip held at the playhead by its stale check (opts.stale). */
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  /** ...and which clip that is. It waits at the head of `pending`. */
  let heldItem: StreamItem | null = null;
  let currentCleanup: (() => void) | null = null;
  /** The playing clip's completion report, if it asked for one. */
  let currentDone: ((completed: boolean) => void) | null = null;

  /** Report the current clip's outcome (first report wins; see `once`). */
  function settleCurrent(el: HTMLAudioElement | null, completed: boolean): void {
    if (el && current !== el) return;
    const d = currentDone;
    currentDone = null;
    d?.(completed);
  }
  /** An item is occupying the playhead (incl. a stream slot still waiting for
   * its first bytes, when no HTMLAudioElement exists yet). */
  let busy = false;
  let stopped = false;
  let outputMuted = false;
  /** Provisional barge-in: the current clip is playing at DUCK_VOLUME pending a
   *  transcript that says a word was actually spoken. Sticky across clips —
   *  while the player might be talking, the next clip must not start at full
   *  volume either. */
  let ducked = false;
  /** Starts (or restarts) the current element; null for a placeholder slot
   *  that has no audio yet. Kept so a duck can pause the clip and the un-duck
   *  resume it. */
  let currentPlay: (() => void) | null = null;
  /** The current element is stopped by the duck: never started (it reached the
   *  playhead while ducked) or paused at the end of the duck ramp. */
  let playHeld = false;

  /** Start a clip's element now, or hold it unstarted while ducked. A play()
   *  that a duck's pause() interrupts rejects with AbortError: that is the
   *  duck, not a failed clip. 261231 (T879): the rejection can also land after
   *  the un-duck, when a new play() is already under way (a duck of 60-66 ms
   *  lost the line this way), so only the latest play() speaks for the clip. */
  function beginClip(el: HTMLAudioElement, fail: (why: LineLostWhy) => void): void {
    let latest = 0;
    const play = (): void => {
      const mine = ++latest;
      void el.play().catch((err: unknown) => {
        if (mine !== latest) return;
        if (current === el && ducked) {
          // Nothing is playing now: the un-duck has to start it again, even
          // one that comes before the duck's own pause.
          playHeld = true;
          return;
        }
        // A clip that cannot be decoded rejects here too, before its 'error'.
        fail((err as Error)?.name === 'NotAllowedError' ? 'refused' : 'decode');
      });
    };
    currentPlay = play;
    playHeld = ducked;
    if (!ducked) play();
  }

  function finishCurrent(el: HTMLAudioElement): void {
    if (current !== el) return;
    currentCleanup?.();
    currentCleanup = null;
    playNext();
  }

  /**
   * Route the clip through the pitch shifter — rate 1.224 (Sui) speaks +3.5
   * semitones higher at the pace it was synthesized. Returns the detach to run
   * with the element's other teardown, or null when the shift did not apply
   * (rate 1, or the worklet is not up), in which case the element plays
   * normally. See pitchBus.ts for why unshifted is the fallback and not the
   * old resample.
   */
  function applyPitch(el: HTMLAudioElement, rate: number): (() => void) | null {
    return pitchBus.attach(el, rate);
  }

  function isRiff(buf: ArrayBuffer): boolean {
    const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
    return head.length === 4 && head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46;
  }

  /** An error body (JSON, HTML, plain text) that came in place of the audio.
   *  0xFF is in no UTF-8 text and starts every mp3 frame, so a real mp3 is
   *  never taken for one, whatever comes before its first frame. */
  function isText(buf: ArrayBuffer): boolean {
    return !isRiff(buf) && new Uint8Array(buf).every((b) => b >= 0x09 && b !== 0xff);
  }

  function playBuffer(
    buf: ArrayBuffer,
    characterId: string,
    rate: number,
    text?: string,
    onDone: ((completed: boolean) => void) | null = null,
    onTrouble: ((what: LineTrouble) => void) | null = null,
  ): void {
    // Local TTS (260816) delivers WAV bytes instead of mp3. Sniff the RIFF
    // header: a WAV clip is typed honestly and carries its exact length in its
    // own header, so it needs no trailing-silence pad (the pad exists for mp3
    // decoder tail-cut, and appending mp3 frames to a WAV would be garbage).
    const isWav = isRiff(buf);
    // Trailing silence so the decoder plays the real final frame (see SILENCE_MP3).
    const url = URL.createObjectURL(
      isWav
        ? new Blob([buf], { type: 'audio/wav' })
        : new Blob([buf, SILENCE_MP3], { type: 'audio/mpeg' }),
    );
    const el = new Audio(url);
    if (currentInfo) currentInfo.exact = true;
    el.muted = outputMuted;
    // A clip enqueued while a provisional barge-in is open must not start at
    // full volume: the player may still be mid-sentence. beginClip also holds
    // it unstarted until the duck is decided.
    el.volume = ducked ? DUCK_VOLUME : 1;
    const detachPitch = applyPitch(el, rate);
    // Avatar lip sync (260804): sample this clip's level for the overlay.
    // After applyPitch on purpose — the tap reuses the shifter's source node.
    const detachTap = tapClipLevel(el, characterId);
    const ref = reference?.(el);
    ref?.audio([buf]);
    current = el;
    currentDone = onDone;
    currentCleanup = () => {
      ref?.stop();
      detachTap?.();
      detachPitch?.();
      URL.revokeObjectURL(url);
    };
    const giveUp = (why: LineLostWhy): void => {
      if (current === el) onTrouble?.(why);
      settleCurrent(el, false);
      finishCurrent(el);
    };
    const ended = (): void => {
      settleCurrent(el, !el.muted);
      finishCurrent(el);
    };
    el.addEventListener('ended', ended, { once: true });
    el.addEventListener('error', () => giveUp('decode'), { once: true });
    markAudibleOnPlay(el, characterId, text);
    onSpeakingChange(true, characterId, text);
    beginClip(el, giveUp);
  }

  /** Fire onAudible the first time this element actually produces sound. Once
   * only: a streamed clip that stalls waiting for chunks fires 'playing' again
   * on resume, and re-arming the grace there would make a choppy clip
   * progressively harder to interrupt. */
  function markAudibleOnPlay(el: HTMLAudioElement, characterId: string, text?: string): void {
    if (!onAudible) return;
    el.addEventListener(
      'playing',
      () => {
        if (current !== el) return;
        const heard = currentHeard;
        currentHeard = null;
        try {
          heard?.();
        } catch {
          /* a report must never break playback */
        }
        onAudible(characterId, text);
      },
      { once: true },
    );
  }

  function playStream(item: StreamItem): void {
    // 261103: a sniffing stream waits for its first chunk (or its end) to
    // choose the container: a RIFF header means one WAV clip (Fish Audio fell
    // back to the Fast voices before its first byte), which MediaSource
    // cannot play. Held with the same droppable placeholder as the collect
    // path below; MediaSource could not start before the first chunk anyway.
    if (item.sniff && item.chunks.length === 0 && !item.ended && !item.failed) {
      const resume = (): void => {
        item.onChunk = null;
        item.onEnd = null;
        if (item.dropped) return;
        item.sniff = false;
        playStream(item);
      };
      item.onChunk = (c) => {
        item.chunks.push(c);
        resume();
      };
      item.onEnd = resume;
      current = new Audio();
      currentPlay = null;
      playHeld = false;
      currentDone = item.onDone;
      currentCleanup = () => {
        item.dropped = true;
        item.onChunk = null;
        item.onEnd = null;
      };
      onSpeakingChange(true, item.characterId, item.text);
      return;
    }
    if (item.chunks.length > 0 && isRiff(item.chunks[0])) item.blob = true;
    // Collect-then-play: the degraded path (no MSE for mpeg), and also every
    // `blob` reservation — a clip fetched whole holds its slot here and plays
    // from one Blob when it lands, which is what MSE-free playback already did.
    if (!canStreamMpeg() || item.blob) {
      const playCollected = (): void => {
        if (item.dropped) return; // cleared while waiting
        const total = item.chunks.reduce((n, c) => n + c.byteLength, 0);
        if (item.chunks.every(isText)) {
          currentDone = null;
          if (!item.failed) item.onTrouble?.(total === 0 ? 'empty' : 'decode');
          item.onDone?.(false);
          playNext();
          return;
        }
        const all = new Uint8Array(total);
        let off = 0;
        for (const c of item.chunks) {
          all.set(new Uint8Array(c), off);
          off += c.byteLength;
        }
        // A failed one plays out what arrived; that is not the whole line, and
        // it is reported where it failed (as on the stream path below).
        const { onDone, onTrouble } = item;
        if (item.failed) playBuffer(all.buffer, item.characterId, item.rate, item.text, onDone && (() => onDone(false)));
        else playBuffer(all.buffer, item.characterId, item.rate, item.text, onDone, onTrouble);
      };
      if (item.ended || item.failed) playCollected();
      else {
        // Hold the playhead with a droppable placeholder so clear()/stop()
        // reach this waiting slot and later enqueues don't double-start.
        item.onEnd = playCollected;
        current = new Audio();
        currentPlay = null; // nothing to pause or resume until the bytes land
        playHeld = false;
        currentDone = item.onDone;
        currentCleanup = () => {
          item.dropped = true;
          item.onEnd = null;
        };
        onSpeakingChange(true, item.characterId, item.text);
      }
      return;
    }

    const ms = new MediaSource();
    const url = URL.createObjectURL(ms);
    const el = new Audio(url);
    currentDone = item.onDone;
    el.muted = outputMuted;
    // A clip enqueued while a provisional barge-in is open must not start at
    // full volume: the player may still be mid-sentence.
    el.volume = ducked ? DUCK_VOLUME : 1;
    const detachPitch = applyPitch(el, item.rate);
    // Avatar lip sync (260804): sample this clip's level for the overlay.
    // After applyPitch on purpose — the tap reuses the shifter's source node.
    const detachTap = tapClipLevel(el, item.characterId);
    current = el;
    let sb: SourceBuffer | null = null;
    const backlog: ArrayBuffer[] = [...item.chunks];
    const ref = reference?.(el);
    /** The clip so far, for `ref`; null once handed over. */
    let arrived: ArrayBuffer[] | null = ref ? [...item.chunks] : null;
    const giveRef = (): void => {
      if (arrived?.length) ref?.audio(arrived);
      arrived = null;
    };
    if (item.ended || item.failed) giveRef();
    item.chunks = [];
    let srcEnded = false;
    let silencePadded = false;
    /** Any bytes of the line itself (not the closing silence) were appended... */
    let anyBytes = false;
    /** ...and they were not all text (see isText). */
    let anyAudio = false;
    /** All of it was handed over before the element had read any. */
    let late = false;

    /** Leave this clip and go on. A failed synthesis is reported where it
     *  failed, whatever scrap of it was here, so it is not named again. */
    const giveUp = (why: LineLostWhy): void => {
      if (current === el && !item.failed) item.onTrouble?.(why);
      settleCurrent(el, false);
      finishCurrent(el);
      // The queue no longer knows this clip: it must not sound over the next
      // one, where neither an interruption nor hanging up could reach it.
      el.pause();
    };
    const undecodable = (): void => giveUp('decode');
    const ended = (): void => {
      // A failed stream plays out what arrived; that is not the whole line.
      settleCurrent(el, !el.muted && !item.failed);
      finishCurrent(el);
    };

    const maybeFinalize = (): void => {
      if (srcEnded || !sb || sb.updating) return;
      if ((item.ended || item.failed) && backlog.length === 0 && ms.readyState === 'open') {
        // Nothing of the line ever came, so no 'ended' event will: move on.
        // An error body in its place would "play" as the closing silence alone.
        if (!anyAudio) {
          giveUp(anyBytes ? 'decode' : 'empty');
          return;
        }
        // On a clean end, append a few trailing silent frames BEFORE closing the
        // stream so the decoder emits the true final frame instead of dropping it
        // (the clipped-last-word symptom). One pass; skipped on a failed stream.
        if (item.ended && !item.failed && !silencePadded) {
          silencePadded = true;
          backlog.push(SILENCE_MP3.slice(0));
          pump();
          return;
        }
        srcEnded = true;
        // 261231 (T879): an element with nothing read yet is only LATE here,
        // not empty. A line whose audio is all here when its turn comes (the
        // call's opener, synthesized during the pickup beat, or a line that
        // waited behind another) is appended and closed in a few ms, often
        // before the element has read its first bytes. This used to drop it:
        // no caption, no sign of speech, silent with a shifted pitch, and
        // otherwise heard over the next line with nothing able to stop it.
        late = el.readyState === 0;
        try {
          ms.endOfStream();
        } catch {
          undecodable();
        }
      }
    };

    const pump = (): void => {
      if (!sb || sb.updating || srcEnded) return;
      const next = backlog.shift();
      if (next) {
        try {
          sb.appendBuffer(next);
          if (!silencePadded && next.byteLength > 0) {
            anyBytes = true;
            anyAudio ||= !isText(next);
          }
        } catch {
          undecodable();
        }
        return;
      }
      maybeFinalize();
    };

    ms.addEventListener(
      'sourceopen',
      () => {
        if (current !== el) return; // cleared/stopped while opening
        try {
          sb = ms.addSourceBuffer('audio/mpeg');
        } catch {
          undecodable();
          return;
        }
        sb.addEventListener('updateend', pump);
        sb.addEventListener('error', undecodable, { once: true });
        pump();
      },
      { once: true },
    );

    item.onChunk = (c) => {
      backlog.push(c);
      arrived?.push(c);
      pump();
    };
    item.onEnd = () => {
      giveRef();
      pump();
    };

    currentCleanup = () => {
      giveRef(); // cut before all of it was here
      ref?.stop();
      item.onChunk = null;
      item.onEnd = null;
      item.dropped = true;
      detachTap?.();
      detachPitch?.();
      URL.revokeObjectURL(url);
    };
    el.addEventListener('ended', ended, { once: true });
    el.addEventListener('error', undecodable, { once: true });
    el.addEventListener('playing', () => {
      if (current === el && late) item.onTrouble?.('late_ready');
    }, { once: true });
    markAudibleOnPlay(el, item.characterId, item.text);
    onSpeakingChange(true, item.characterId, item.text);
    beginClip(el, giveUp);
  }

  function playNext(): void {
    if (stopped) {
      current = null;
      busy = false;
      onSpeakingChange(false, null);
      return;
    }
    const item = pending.shift();
    if (!item) {
      current = null;
      currentInfo = null;
      busy = false;
      onSpeakingChange(false, null);
      return;
    }
    busy = true;
    currentMeta = null;
    currentInfo = {
      characterId: item.characterId,
      text: item.text,
      unprompted: item.kind === 'stream' && item.unprompted,
      exact: false,
    };
    currentHeard = heardOf(item);
    if (item.kind === 'buffer') playBuffer(item.buf, item.characterId, item.rate, item.text);
    else if (item.dropped || (item.failed && item.chunks.length === 0)) {
      item.onDone?.(false);
      playNext();
    } else {
      const ready = audioReady(item);
      if (atPlayhead(item, item.stale?.(ready ? 'start' : 'slot') ?? false)) return;
      currentMeta = { characterId: item.characterId, turn: item.turn, unprompted: item.unprompted };
      // 261214b (QA7): a gated clip whose audio is not here yet waits for it
      // and is asked again then, so a line does not start on the player who
      // began talking while it was being synthesized.
      if (item.stale && !ready) awaitAudio(item);
      else playStream(item);
    }
  }

  /** 261228 (T843): `item` got audio. If it is still queued, its wait starts. */
  function noteReady(item: StreamItem): void {
    if (!item.onHeard || item.readyBehind || !audioReady(item) || !pending.includes(item)) return;
    const c = currentInfo;
    const behind = !c || c.characterId !== item.characterId ? 'other' : c.unprompted ? 'comment' : 'answer';
    item.readyBehind = { at: performance.now(), behind };
  }

  /** The report for `item`, which has just reached the playhead. */
  function heardOf(item: Item): (() => void) | null {
    if (item.kind !== 'stream' || !item.onHeard) return null;
    const { onHeard, readyBehind: r } = item;
    const wait: QueueWait = r ? { ms: performance.now() - r.at, behind: r.behind } : { ms: 0 };
    return () => onHeard(wait);
  }

  /** The clip has what it needs to start: its first chunk (a whole clip for
   *  `blob`), or it is over. */
  function audioReady(item: StreamItem): boolean {
    if (item.ended || item.failed) return true;
    return !item.blob && item.chunks.length > 0;
  }

  /**
   * Act on a stale check's verdict for `item`, which has just been taken off
   * the queue. True when it was dropped (and the queue moved on) or held at
   * the head of the queue; false when it may play.
   */
  function atPlayhead(item: StreamItem, verdict: boolean | number): boolean {
    if (verdict === true) {
      item.dropped = true;
      item.onDone?.(false);
      playNext();
      return true;
    }
    if (typeof verdict === 'number' && verdict > 0) {
      // 261214: hold it at the head of the queue and ask again. Nothing is
      // playing meanwhile; the slot stays busy so later clips keep order.
      pending.unshift(item);
      current = null;
      currentMeta = null;
      currentInfo = null;
      heldItem = item;
      onSpeakingChange(false, null);
      holdTimer = setTimeout(() => {
        holdTimer = null;
        if (!stopped && busy && current === null && pending[0] === item) playNext();
      }, Math.min(verdict, PLAYHEAD_HOLD_MAX_MS));
      return true;
    }
    return false;
  }

  /**
   * 261214b (backseat QA7): hold the playhead for a gated clip until its audio
   * is here, then ask its stale check again ('start') before it plays. The
   * slot is held the way a collect-then-play clip holds it (a droppable
   * placeholder, speaking reported as before), so clear() and stop() reach it.
   */
  function awaitAudio(item: StreamItem): void {
    const placeholder = new Audio();
    const go = (): void => {
      if (item.dropped || current !== placeholder) return;
      item.onChunk = null;
      item.onEnd = null;
      current = null;
      currentCleanup = null;
      currentDone = null;
      if (item.failed && item.chunks.length === 0) {
        item.onDone?.(false);
        playNext();
        return;
      }
      if (atPlayhead(item, item.stale?.('start') ?? false)) return;
      playStream(item);
    };
    item.onChunk = (c) => {
      item.chunks.push(c);
      if (audioReady(item)) go();
    };
    item.onEnd = go;
    current = placeholder;
    currentPlay = null;
    playHeld = false;
    currentDone = item.onDone;
    currentCleanup = () => {
      item.dropped = true;
      item.onChunk = null;
      item.onEnd = null;
    };
    onSpeakingChange(true, item.characterId, item.text);
  }

  function clearCutTimer(): void {
    if (cutTimer !== null) clearTimeout(cutTimer);
    cutTimer = null;
  }

  /**
   * 261214: `item` (a cut-in clip) is waiting behind the same speaker's clip
   * from an older turn. Once that clip has played CUT_IN_MIN_PLAYED_MS, fade
   * it out and move on, unless it is about to end anyway. Never while a
   * barge-in duck is open (the player may be talking; that path decides),
   * and never past another speaker's clip queued in between.
   * 261214b (QA7): never into an answer to the player (only an `unprompted`
   * clip); the line waits behind the answer and its stale check decides.
   */
  function cutInFor(item: StreamItem): void {
    clearCutTimer();
    const el = current;
    const meta = currentMeta;
    if (stopped || !el || !meta || item.dropped || pending[0] !== item) return;
    if (meta.characterId !== item.characterId || !meta.turn || !item.turn || meta.turn === item.turn) return;
    if (!meta.unprompted) return;
    if (ducked || item.failed) return;
    const playedMs = (el.currentTime || 0) * 1000;
    // Its audio must be here first: cutting her off into a synthesis wait
    // would leave a hole where neither line plays.
    const ready = item.blob ? item.ended : item.chunks.length > 0 || item.ended;
    const leftMs = Number.isFinite(el.duration) && el.duration > 0 ? (el.duration - el.currentTime) * 1000 : Infinity;
    if (leftMs < CUT_IN_MIN_LEFT_MS) return;
    if (!ready || playedMs < CUT_IN_MIN_PLAYED_MS || el.paused) {
      // Not started yet, or only just: look again once it has had its moment.
      cutTimer = setTimeout(() => cutInFor(item), Math.max(100, Math.min(500, CUT_IN_MIN_PLAYED_MS - playedMs)));
      return;
    }
    cutCurrent(el, CUT_IN_FADE_MS);
  }

  /** Fade out the clip at the playhead, unfinished, and go on to the next. */
  function cutCurrent(el: HTMLAudioElement, fadeMs: number): void {
    settleCurrent(null, false);
    const cleanup = currentCleanup;
    current = null;
    currentCleanup = null;
    currentPlay = null;
    playHeld = false;
    currentMeta = null;
    fadeThenTeardown(el, cleanup, fadeMs);
    playNext();
  }

  /**
   * Barge-in fade (260708): a hard el.pause() cut mid-word sounds like a glitch,
   * not like someone stopping talking. On clear() the interrupted clip instead
   * ramps volume to 0 over this window, then tears down — long enough to read
   * as a natural trail-off, short enough that the companion is effectively
   * silent the moment the player speaks. Queue state flips IMMEDIATELY (the
   * fading element is already detached), so a reply enqueued during the fade
   * starts on time and every other behavior (speaking state, half-duplex hold,
   * remote-end drain) sees the same instant-stop the hard cut gave.
   */
  const BARGE_FADE_MS = 140;
  const FADE_STEP_MS = 16;

  /**
   * Duck level and ramp (260804; 0 since 260806).
   *
   * Zero, on a live report. The previous 0.08 (-22 dB) was chosen so a wrong
   * duck read as the companion dropping her voice rather than a dropout, but
   * what the player heard on every REAL interrupt was her carrying on
   * "really quietly" for the whole confirmation window (~0.4-1.4 s) before
   * the commit cut her. The interrupt has to sound like she stopped, so the
   * duck is full silence; a duck that turns out to be a cough resumes through
   * the same 60 ms ramp, which is a brief dropout and the accepted cost.
   * Muting fully also collapses the mic echo completely, so the VAD tracks
   * the player's speech at least as well as before.
   *
   * The ramp is short because the whole point is speed: this is the part of the
   * barge-in the player actually perceives.
   */
  const DUCK_VOLUME = 0;
  const DUCK_RAMP_MS = 60;

  let duckRamp = 0;
  function rampVolume(el: HTMLAudioElement, to: number, then?: () => void): void {
    clearTimeout(duckRamp);
    const from = el.volume;
    if (from === to) {
      then?.();
      return;
    }
    const t0 = performance.now();
    const step = (): void => {
      if (current !== el) return;
      const k = Math.min(1, (performance.now() - t0) / DUCK_RAMP_MS);
      try {
        el.volume = from + (to - from) * k;
      } catch {
        return;
      }
      if (k < 1) duckRamp = window.setTimeout(step, FADE_STEP_MS);
      else then?.();
    };
    step();
  }

  function fadeThenTeardown(el: HTMLAudioElement, cleanup: (() => void) | null, ms: number): void {
    const teardown = (): void => {
      try {
        el.pause();
        el.src = '';
      } catch {
        /* already torn down */
      }
      cleanup?.();
    };
    // Deafened or already silent → nothing audible to fade.
    if (ms <= 0 || el.muted || el.volume <= 0 || el.paused) {
      teardown();
      return;
    }
    const v0 = el.volume;
    const t0 = performance.now();
    const step = (): void => {
      const k = (performance.now() - t0) / ms;
      if (k >= 1) {
        teardown();
        return;
      }
      try {
        el.volume = v0 * (1 - k);
      } catch {
        teardown();
        return;
      }
      setTimeout(step, FADE_STEP_MS);
    };
    step();
  }

  function haltPlayback(fadeMs = 0): void {
    clearCutTimer();
    if (holdTimer !== null) clearTimeout(holdTimer);
    holdTimer = null;
    currentMeta = null;
    currentInfo = null;
    for (const item of pending) {
      if (item.kind === 'stream') {
        item.dropped = true;
        item.onDone?.(false);
      }
    }
    pending.length = 0;
    // Cut off: whatever was playing did not finish.
    settleCurrent(null, false);
    if (current) {
      const el = current;
      const cleanup = currentCleanup;
      current = null;
      currentCleanup = null;
      currentPlay = null;
      playHeld = false;
      // cleanup (stream handler detach / URL revoke) runs AFTER the fade — a
      // MediaSource clip revoked mid-fade would cut instead of trailing off.
      fadeThenTeardown(el, cleanup, fadeMs);
    }
    busy = false;
    onSpeakingChange(false, null);
  }

  return {
    enqueue(buf, characterId, text, rate = 1) {
      if (stopped) return;
      pending.push({ kind: 'buffer', buf, characterId, text, rate });
      if (!busy) playNext();
    },
    enqueueStream(characterId, text, rate = 1, opts) {
      // Supersession (260806): a tagged clip from a NEWER turn retires the
      // same speaker's queued clips from an older one. Queued only — the clip
      // at the playhead finishes its sentence, which is the whole point of
      // cutting at the queue rather than at the audio. Their TTS fetches may
      // still be in flight; the dropped flag makes those land as no-ops.
      if (opts?.turn) {
        for (let i = pending.length - 1; i >= 0; i--) {
          const p = pending[i];
          if (p.kind === 'stream' && p.characterId === characterId && p.turn && p.turn !== opts.turn) {
            // 261214b (QA7): a line she says on her own never drops the rest
            // of an answer to the player; it queues behind it.
            if (opts.unprompted && !p.unprompted) continue;
            p.dropped = true;
            p.onDone?.(false);
            pending.splice(i, 1);
          }
        }
      }
      const item: StreamItem = {
        kind: 'stream',
        characterId,
        text,
        rate,
        turn: opts?.turn,
        blob: opts?.blob === true,
        sniff: opts?.sniff === true,
        chunks: [],
        ended: false,
        failed: false,
        dropped: false,
        onChunk: null,
        onEnd: null,
        onDone: once(opts?.onDone),
        stale: opts?.stale ?? null,
        cutIn: opts?.cutIn === true,
        unprompted: opts?.unprompted === true,
        onHeard: opts?.onHeard ?? null,
        onTrouble: opts?.onTrouble ?? null,
        readyBehind: null,
      };
      const handle: TtsStreamHandle = {
        push(chunk) {
          if (item.dropped || item.ended || item.failed) return;
          if (item.onChunk) item.onChunk(chunk);
          else item.chunks.push(chunk);
          noteReady(item);
        },
        end() {
          if (item.dropped || item.ended || item.failed) return;
          item.ended = true;
          noteReady(item);
          item.onEnd?.();
        },
        fail() {
          if (item.dropped || item.ended || item.failed) return;
          item.failed = true;
          item.onEnd?.();
        },
      };
      if (stopped) {
        item.dropped = true;
        item.onDone?.(false);
        return handle;
      }
      pending.push(item);
      if (holdTimer !== null && pending[0] !== heldItem) {
        // 261228 (T852): the clip held at the playhead was just retired above.
        // Only its timer would have moved the queue on, and only for that
        // clip, so she stayed silent until something cleared the queue. The
        // next clip starts now (one with a stale check is asked for itself).
        clearTimeout(holdTimer);
        holdTimer = null;
        playNext();
      } else if (!busy) playNext();
      else if (item.cutIn) {
        // 261214b (QA7): a line split into parts reserves a slot per part.
        // Look again at the FIRST waiting part: asking about this part
        // cleared the first part's pending check and gave up (it is not at
        // the head), so a multi-part line never cut in.
        const head = pending[0];
        if (head?.kind === 'stream' && head.cutIn) cutInFor(head);
      }
      return handle;
    },
    speaking() {
      return busy;
    },
    answerLeftMs(characterId) {
      let acc = 0;
      let left: number | null = null;
      const info = currentInfo;
      if (busy && info) {
        const el = current;
        const played = el ? (el.currentTime || 0) * 1000 : 0;
        const est = Math.max(0, estimateSpeechMs(info.text) - played);
        const known = el && Number.isFinite(el.duration) && el.duration > 0 ? Math.max(0, el.duration * 1000 - played) : null;
        // A streamed clip's duration grows as its chunks land, so it is only
        // trusted over the text estimate once the element holds the whole clip.
        acc += known === null ? est : info.exact ? known : Math.max(known, est);
        if (info.characterId === characterId && !info.unprompted) left = acc;
      }
      for (const item of pending) {
        if (item.kind === 'stream' && item.dropped) continue;
        acc += estimateSpeechMs(item.text);
        const unprompted = item.kind === 'stream' && item.unprompted;
        if (item.characterId === characterId && !unprompted) left = acc;
      }
      return left;
    },
    hasLines(characterId) {
      return (busy && currentInfo?.characterId === characterId) || pending.some((p) => p.characterId === characterId);
    },
    dropSpeaker(characterId) {
      if (stopped) return;
      const theirs = pending.filter((p) => p.characterId === characterId);
      if (theirs.length) pending.splice(0, pending.length, ...pending.filter((p) => p.characterId !== characterId));
      for (const p of theirs) {
        if (p.kind !== 'stream') continue;
        p.dropped = true;
        p.onDone?.(false);
      }
      if (current && currentInfo?.characterId === characterId) {
        clearCutTimer();
        cutCurrent(current, BARGE_FADE_MS);
      } else if (holdTimer !== null && heldItem?.characterId === characterId) {
        // Theirs was held at the playhead: only its timer would have moved
        // the queue on, and only for that clip.
        clearTimeout(holdTimer);
        holdTimer = null;
        playNext();
      }
    },
    clear() {
      if (stopped) return;
      // The barge is confirmed, so the duck is spent: whatever is enqueued next
      // is the reply to what the player just said and plays at full volume.
      ducked = false;
      clearTimeout(duckRamp);
      // Barge-in: the short fade reads as a human stopping mid-sentence
      // instead of an audio glitch (see fadeThenTeardown).
      haltPlayback(BARGE_FADE_MS);
    },
    duck(next) {
      if (stopped || next === ducked) return;
      ducked = next;
      const el = current;
      if (!el || !currentPlay) return; // nothing playing, or a slot still waiting for bytes
      if (next) {
        if (playHeld) return; // already waiting unstarted
        // Ramp down, then pause, so the clip resumes from the same word.
        rampVolume(el, DUCK_VOLUME, () => {
          if (!ducked || current !== el) return;
          try {
            el.pause();
          } catch {
            /* torn down */
          }
          playHeld = true;
        });
        return;
      }
      if (playHeld) {
        playHeld = false;
        el.volume = DUCK_VOLUME;
        currentPlay();
      }
      rampVolume(el, 1);
    },
    setOutputMuted(m) {
      outputMuted = m;
      if (current) current.muted = m;
    },
    stop() {
      stopped = true;
      clearTimeout(duckRamp);
      // End-of-call teardown stays a hard cut: nothing may keep playing after
      // the call object is gone (HMR / hang-up chime timing rely on this).
      haltPlayback(0);
    },
  };
}
