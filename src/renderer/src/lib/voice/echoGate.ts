/**
 * Echo gate (260807) — is this mic "utterance" actually the SPEAKERS?
 *
 * On a call played out loud the microphone hears three voices: the player, the
 * companion's own TTS, and whatever the shared screen is playing. Chromium's
 * echo canceller subtracts only the second — it references Electron's own
 * output (the same self-referenced AEC Discord and Zoom run), and it degrades
 * exactly when it matters most: max speaker volume clips the echo, and AEC
 * models a linear path. Nothing anywhere subtracts the third — another app's
 * audio has no reference signal in Chromium, and the big call apps' answer to
 * it is "wear headphones".
 *
 * Measured 260807, two Instagram sessions on speakers at max volume: reel
 * dialogue was transcribed and dispatched as the player's own words (the
 * companion was told `the player said: "Get ready with us, but Stas is picking
 * my outfit..."` and every wrong conclusion she drew — "is that you on
 * camera?" — was correct reasoning over counterfeit input), and her own leaked
 * TTS kept confirming the word-gated barge-in, cutting her off mid-line.
 *
 * Backseat can go beyond the call apps because it already CAPTURES the system
 * audio they cannot see (the mac SCK tap / Windows loopback that feeds the
 * gain jolt and the screen transcript). This module is the pure half of the
 * fix; the wiring lives in useVoiceStore (mic side) and captureController
 * (reference side). Two independent tests, combined by the caller:
 *
 *   TEXT      the utterance's words against what the reference was saying —
 *             the companion's audible line (known exactly, zero lag) and the
 *             screen transcript ring (high precision, but Whisper chews 3 s
 *             chunks, so at utterance end the overlapping screen text often
 *             is not transcribed yet).
 *   ENVELOPE  the utterance's loudness contour against the screen audio's,
 *             cross-correlated over the speaker-path lag. Real-time (no STT
 *             lag), and the only witness when the reel is music Whisper
 *             won't transcribe — but it cannot separate double-talk, which
 *             is why it never condemns an utterance whose WORDS differ from
 *             the reference's.
 *
 * The asymmetry that shapes every threshold: wrongly dropping the player's
 * real speech is worse than missing an echo (a missed echo is the status
 * quo). Text matches condemn; the envelope alone condemns only when it is
 * strong AND there is no transcript to contradict it; everything in between
 * is 'ambiguous', which the caller resolves by waiting one bounded screen-STT
 * flush and letting the text answer.
 */

export interface EnvSample {
  /** Wall-clock ms (Date.now basis on both sides — same renderer, same clock). */
  t: number;
  /** dBFS of one short RMS window, floored at ENV_FLOOR_DB. */
  db: number;
}

export interface MicEchoInfo {
  text: string;
  /** Wall-clock bounds of the mic utterance's audio. */
  t0: number;
  t1: number;
  /** 261227 (T837): wall-clock end of the last voiced frame. t1 is the moment
   *  the turn was closed, a silence run later. Absent on a barge's own pass. */
  speechEnd?: number;
  /** 261227 (T837): how far her voice stood over the room in the mic while she
   *  last spoke, dB (analytics only). */
  leakDb?: number;
  /** The mic's own loudness contour over [t0, t1]. */
  envelope: EnvSample[];
  /** 'barge' = the ~400ms stage-two fragment; 'utterance' = a finished line.
   * Barge decisions favor the player harder (see the callers). */
  purpose: 'utterance' | 'barge';
}

/** Envelope resolution. The mic side samples 4 sub-windows per 128 ms frame;
 *  the tap side lands near this naturally (GAIN_WINDOW_SAMPLES = ~32 ms). */
export const ENV_STEP_MS = 32;
export const ENV_FLOOR_DB = -70;

/** Reference "was actually making sound" bar, and how much of the utterance
 *  window must be over it before an echo verdict is even possible. Quiet
 *  reference → nothing to echo → clean, no correlation needed. */
export const REF_ACTIVE_DB = -50;
const REF_ACTIVE_MIN = 0.3;

/** Speaker-path lag search: mic hears the speakers LATER than the tap captures
 *  them (output buffering + air), but both streams are timestamped at arrival
 *  in the same renderer, so a little negative slack covers jitter. */
const LAG_MIN_MS = -128;
const LAG_MAX_MS = 640;
/**
 * Below this window a correlation is noise, not evidence. Calibrated on
 * synthetic burst envelopes (scratch run, 260807): max-over-lags Pearson on
 * two INDEPENDENT talk-cadence contours reads spurious p90/p99 of 0.84/0.93
 * at 1 s, 0.64/0.82 at 2 s, 0.53/0.66 at 3 s — while a true lagged copy with
 * mic jitter+noise sits at 0.86+ regardless of length. The distributions only
 * separate from ~2.5 s up, so shorter utterances get `valid: false` and their
 * verdict comes from the transcript instead.
 */
const MIN_CORR_MS = 2_500;

/** Correlation tiers, against the calibration above. STRONG may condemn on
 *  its own (music, no transcript); ECHO needs the text to at least lean the
 *  same way; SUSPECT only opens the ambiguous path (costing one bounded
 *  screen-STT flush, never a drop). */
const CORR_STRONG = 0.85;
const CORR_ECHO = 0.75;
const CORR_SUSPECT = 0.5;

/** Text-overlap tiers: fraction of the MIC utterance's tokens found in the
 *  reference text. ECHO condemns immediately; CONFIRM is enough alongside a
 *  correlating envelope; FINAL decides the post-flush ambiguous case. */
export const OVERLAP_ECHO = 0.7;
const OVERLAP_CONFIRM = 0.4;
export const OVERLAP_FINAL = 0.55;
/** Companion self-voice bar — her line is known verbatim, so a fragment of it
 *  coming back through the mic overlaps almost completely. */
export const SELF_ECHO_OVERLAP = 0.65;

/** A text-only echo verdict needs at least this many mic tokens: one or two
 *  common words ("yeah", "okay") legitimately collide with anything. Callers
 *  relax this for barge fragments, which are short by construction. */
export const MIN_ECHO_TOKENS = 3;

/**
 * How long after the end of her playback her voice can still be in the mic
 * (261227, T837).
 *
 * A line used to be compared with everything she said up to 1.5 s before it,
 * so a player who answered quickly in her own words ("the hollow star", "the
 * blue one with the door") was thrown away as her echo, on headphones too.
 * What her echo cannot do is outlast her: the sound still on its way when the
 * queue reports the end is the output device's buffer plus the room, and a
 * clip's own trailing silence comes off that. So a finished line whose last
 * voiced frame is later than this was said by someone else.
 *
 * The END of the speech, not its start: a Bluetooth speaker's tail and a fast
 * answer both start right after she stops, but the tail is over in the
 * device's delay while three or more words take longer than that. It also
 * holds when the app stalls, because a late frame can only be stamped late
 * along with the end of her playback.
 *
 * On the bench the latest tail ended 448 ms after her playback, on a speaker
 * 400 ms late in a live room. One 600 ms late or more gets past this. Going to
 * 700 loses 8% of the answers it saves and still does not stop that one, so a
 * later speaker is measured instead: see echoTailMs.
 */
export const ECHO_TAIL_MS = 500;
/** Speakers this late need more than ECHO_TAIL_MS. Below it nothing changes. */
export const LATE_SPEAKER_MS = 400;
/** After the delay: the room, her last word, and how coarsely it is timed. */
const LATE_TAIL_MARGIN_MS = 450;

/**
 * How long her voice can still reach the mic after her playback ended, on
 * speakers measured `delayMs` late (speakerDelay.ts, 261227, T847; null = not
 * known). A real answer loses nothing by the longer wait: the player hears
 * her that much later too.
 */
export function echoTailMs(delayMs: number | null): number {
  return delayMs === null || delayMs < LATE_SPEAKER_MS ? ECHO_TAIL_MS : delayMs + LATE_TAIL_MARGIN_MS;
}
/**
 * A cut stops her at the pause a possible barge-in made, so the speech that
 * made it was already running then: its line starts before the pause. One that
 * starts later than this after it is new speech (the first has to end before
 * another line can begin). On the bench the two are far apart: 198 ms or more
 * before the pause, and 826 or more after it.
 */
export const CUT_SPEECH_SLACK_MS = 200;

/**
 * Can `line` (0 = still audible) be what the mic heard as `info`? Timing only;
 * the words decide after this. `tailMs`: echoTailMs.
 */
export function echoLineInReach(
  line: { t0: number; t1: number },
  info: Pick<MicEchoInfo, 't0' | 't1'>,
  tailMs: number = ECHO_TAIL_MS,
): boolean {
  // Generous slack: the mic hears her a beat late, and an utterance's bounds
  // are approximate. A second more than her tail, so late speakers get it too.
  return line.t0 <= info.t1 + 500 && (!line.t1 || line.t1 >= info.t0 - (tailMs + 1_000));
}

/**
 * The speech went on too long after `line` stopped to be her voice.
 *
 * Finished lines only. The same rule on a barge's confirming pass (she has
 * been paused since the duck) saved nearly every answer that starts in the
 * last tenths of her clip, but in the simulated rooms her own words then cut
 * her off half as often again (scripts/echo-bench, 261227).
 *
 * Not the speech that cut `line` either: that may be her own echo, misread
 * once. Paused mid-word she is still loud, so with a slow speaker or a noisy
 * room the rest of her sentence ran up to 768 ms past the pause and was sent
 * as the player's (24 of 984 silent trials with noise, 4 without this rule).
 * It costs answers that talk over her in her own words; those stay hers, as
 * they were before the rule.
 */
export function outlastsHerVoice(
  line: { t1: number; cut: boolean },
  info: Pick<MicEchoInfo, 't0' | 'speechEnd' | 'purpose'>,
  tailMs: number = ECHO_TAIL_MS,
): boolean {
  if (info.purpose !== 'utterance' || info.speechEnd === undefined || !line.t1) return false;
  if (line.cut && info.t0 <= line.t1 + CUT_SPEECH_SLACK_MS) return false;
  return info.speechEnd >= line.t1 + tailMs;
}

export function dbOf(rms: number): number {
  return rms > 0 ? Math.max(ENV_FLOOR_DB, 20 * Math.log10(rms)) : ENV_FLOOR_DB;
}

/** Append a sample and prune everything older than keepMs. Mutates `ring`. */
export function pushEnv(ring: EnvSample[], t: number, db: number, keepMs: number): void {
  ring.push({ t, db });
  while (ring.length && t - ring[0].t > keepMs) ring.shift();
}

// CJK ideographs + kana (U+2E80–U+9FFF) and hangul syllables (U+AC00–U+D7AF).
const CJK_RE = /[⺀-鿿가-힯]/;

/**
 * Tokens for overlap matching: lowercase Latin/digit runs, and — because CJK
 * has no spaces to split on — every CJK character on its own, so a fragment
 * of a sentence still overlaps its source. Bracketed/parenthesized engine
 * annotations ("[BLANK_AUDIO]", "(music)") are stripped like hasSpokenWord
 * does.
 */
export function normalizeTokens(text: string): string[] {
  const cleaned = text.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').toLowerCase();
  const tokens: string[] = [];
  for (const run of cleaned.matchAll(/[\p{L}\p{N}']+/gu)) {
    const w = run[0].replace(/'/g, '');
    if (!w) continue;
    if (!CJK_RE.test(w)) {
      tokens.push(w);
      continue;
    }
    let latin = '';
    for (const ch of w) {
      if (CJK_RE.test(ch)) {
        if (latin) {
          tokens.push(latin);
          latin = '';
        }
        tokens.push(ch);
      } else {
        latin += ch;
      }
    }
    if (latin) tokens.push(latin);
  }
  return tokens;
}

/** Fraction of the mic text's tokens present in the reference text. 0 when
 *  either side has nothing to say. */
export function textOverlap(micText: string, refText: string): number {
  const mic = normalizeTokens(micText);
  if (!mic.length) return 0;
  const ref = new Set(normalizeTokens(refText));
  if (!ref.size) return 0;
  let hit = 0;
  for (const t of mic) if (ref.has(t)) hit += 1;
  return hit / mic.length;
}

/**
 * 261030: the screen transcript with the companion's own words taken out.
 *
 * On Windows the share's audio is the desktop loopback, which records the
 * whole system mix, so her TTS is transcribed into the screen ring alongside
 * the game. The mic check already compared the utterance against her lines
 * verbatim and found it was NOT her (SELF_ECHO_OVERLAP); counting those same
 * words again as "the screen said it" condemned exactly the player who talks
 * back over her with a word of her line ("wait", "no", "the castle?"), and
 * the barge was retracted so she carried on. Removing every token that her
 * audible lines contain leaves the evidence that is really the game's. A game
 * line that shares a word with hers loses that word too, which only ever
 * tips the verdict toward the player: the asymmetry this gate is built on.
 */
export function stripOwnWords(refText: string, ownTexts: readonly string[]): string {
  if (!ownTexts.length || !refText) return refText;
  const own = new Set<string>();
  for (const t of ownTexts) for (const tok of normalizeTokens(t)) own.add(tok);
  if (!own.size) return refText;
  return normalizeTokens(refText)
    .filter((tok) => !own.has(tok))
    .join(' ');
}

/** Nearest-sample lookup onto a uniform grid; gaps read as the floor. Assumes
 *  `samples` is chronological (both producers push in arrival order). */
function sampleGrid(samples: EnvSample[], startT: number, n: number): number[] {
  const out = new Array<number>(n);
  let j = 0;
  for (let i = 0; i < n; i += 1) {
    const t = startT + (i + 0.5) * ENV_STEP_MS;
    while (j + 1 < samples.length && Math.abs(samples[j + 1].t - t) <= Math.abs(samples[j].t - t)) {
      j += 1;
    }
    const s = samples[j];
    out[i] = s && Math.abs(s.t - t) <= ENV_STEP_MS * 1.5 ? s.db : ENV_FLOOR_DB;
  }
  return out;
}

function pearson(a: number[], b: number[]): number {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i += 1) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i += 1) {
    const da = a[i] - ma;
    const db = b[i] - mb;
    sab += da * db;
    saa += da * da;
    sbb += db * db;
  }
  // A flat contour (all floor, or one steady level) correlates with nothing.
  if (saa < 1e-6 || sbb < 1e-6) return 0;
  return sab / Math.sqrt(saa * sbb);
}

export interface EnvCorrelation {
  /** Best Pearson r across the lag search (0 when not computable). */
  r: number;
  lagMs: number;
  /** Fraction of the reference window over REF_ACTIVE_DB. */
  refActive: number;
  /** Whether the window was long enough (and the reference dense enough) for
   *  r to mean anything. Invalid + active reference = ambiguous, not clean. */
  valid: boolean;
}

/**
 * Cross-correlate the mic's loudness contour against the reference's over the
 * speaker-path lag range. dB domain with mean removal, so it compares SHAPE
 * (speech cadence, cuts, beats) rather than absolute level — the speakers are
 * loud at the mic and quiet in the tap numbers, and that must not matter.
 */
export function envelopeCorrelation(
  mic: EnvSample[],
  ref: EnvSample[],
  t0: number,
  t1: number,
): EnvCorrelation {
  const inWindow = ref.filter((s) => s.t >= t0 - 200 && s.t <= t1 + 200);
  const refActive = inWindow.length
    ? inWindow.filter((s) => s.db > REF_ACTIVE_DB).length / inWindow.length
    : 0;
  const n = Math.floor((t1 - t0) / ENV_STEP_MS);
  const minSamples = MIN_CORR_MS / ENV_STEP_MS;
  const valid = t1 - t0 >= MIN_CORR_MS && inWindow.length >= minSamples / 2 && mic.length >= minSamples / 2;
  if (!valid) return { r: 0, lagMs: 0, refActive, valid };
  const micG = sampleGrid(mic, t0, n);
  let best = 0;
  let bestLag = 0;
  for (let lag = LAG_MIN_MS; lag <= LAG_MAX_MS; lag += ENV_STEP_MS) {
    const r = pearson(micG, sampleGrid(ref, t0 - lag, n));
    if (r > best) {
      best = r;
      bestLag = lag;
    }
  }
  return { r: best, lagMs: bestLag, refActive, valid };
}

export type EchoVerdict = 'echo' | 'clean' | 'ambiguous';

/**
 * First-pass verdict on a mic utterance against the screen reference, with
 * whatever transcript has been chewed so far. 'ambiguous' means: the envelope
 * (or the reference's activity, when the window is too short to correlate)
 * points at the speakers but the words cannot confirm it yet — wait one
 * bounded screen-STT flush and ask finalScreenEcho.
 */
export function classifyScreenEcho(args: {
  corr: EnvCorrelation;
  overlap: number;
  micTokens: number;
  minTokens: number;
  refHasText: boolean;
}): EchoVerdict {
  const { corr, overlap, micTokens, minTokens, refHasText } = args;
  if (micTokens >= minTokens && overlap >= OVERLAP_ECHO) return 'echo';
  if (corr.refActive < REF_ACTIVE_MIN) return 'clean';
  if (corr.valid && corr.r >= CORR_ECHO && overlap >= OVERLAP_CONFIRM) return 'echo';
  // Music, sound effects: the envelope is the only witness there will ever be
  // (Whisper has nothing to transcribe), so a strong track condemns alone.
  if (corr.valid && corr.r >= CORR_STRONG && !refHasText) return 'echo';
  if (!corr.valid || corr.r >= CORR_SUSPECT) return 'ambiguous';
  // The reference was loud but the mic's contour doesn't track it: that is a
  // player talking over the screen (double-talk), and it stays theirs.
  return 'clean';
}

/** The post-flush decision for an 'ambiguous' utterance: the transcript tail
 *  has been pulled, so the words get the last word. */
export function finalScreenEcho(args: {
  corr: EnvCorrelation;
  overlap: number;
  micTokens: number;
  refHasText: boolean;
}): boolean {
  const { corr, overlap, micTokens, refHasText } = args;
  if (micTokens >= 2 && overlap >= OVERLAP_FINAL) return true;
  return corr.valid && corr.r >= CORR_STRONG && !refHasText;
}

/**
 * 260925 backseat act: how long before this utterance any companion's voice
 * last stopped, in ms. 0 when a companion line overlapped the utterance (or is
 * still audible), null when no companion line started before it ended. A
 * control-offer "yes" heard this close to companion audio may BE that audio (a
 * sibling's "sure!", her own leaked line), so main re-asks instead of acting.
 * `lines` are the audible-line windows (t1 = 0 while still audible).
 */
export function companionAudioGapMs(
  lines: ReadonlyArray<{ t0: number; t1: number }>,
  uttT0: number,
  uttT1: number,
): number | null {
  let gap: number | null = null;
  for (const l of lines) {
    if (l.t0 > uttT1) continue; // started after the utterance: irrelevant
    const end = l.t1 || Infinity;
    if (end >= uttT0) return 0;
    const g = uttT0 - end;
    if (gap === null || g < gap) gap = g;
  }
  return gap;
}

/** How far before the utterance's start share speech still counts (260925 act). */
export const SHARE_VOICE_LEAD_MS = 300;
/** A share-audio level at or above this means something was audible (dBFS of a ~32 ms window). */
export const SHARE_VOICE_DB = -50;

/**
 * 260925 backseat act: did the SHARED WINDOW's audio carry speech during a
 * mic utterance, or in the SHARE_VOICE_LEAD_MS before it? A one-word "yes" to
 * a control offer is too short for the echo gate's word overlap, and a game
 * character, a streamer or a friend on another call saying it through the
 * speakers reads exactly like the player. Speech = the screen transcript has
 * a real word in a segment overlapping that window (bracketed tags such as
 * "[Music]" do not count) AND the share audio was audible in it; the second
 * half keeps a word from earlier in the same 3 s Whisper chunk from counting
 * when the window itself was quiet.
 *
 * Audible share audio that has NOT been transcribed through the end of the
 * utterance (`judgedThrough` < uttT1: no model, a timed-out flush, a wedged
 * worker) cannot be ruled out, so it counts as speech too (true): the caller
 * re-asks rather than trusting a yes it could not check. `speechEnd` (261228):
 * where their voice stopped, before the silence that closed the utterance;
 * share audio judged that far is enough, since the word was said by then.
 * Null only when there
 * is no share audio at all in the window. `probe` is the capture handle's
 * echoProbe-shaped read of [t0 - lead, t1].
 */
export function shareVoiceDuring(
  probe: { envelope: EnvSample[]; transcript: string; judgedThrough: number },
  uttT0: number,
  uttT1: number,
  speechEnd: number = uttT1,
): boolean | null {
  const from = uttT0 - SHARE_VOICE_LEAD_MS;
  const inWindow = probe.envelope.filter((s) => s.t >= from && s.t <= uttT1);
  if (!inWindow.length) return null;
  const audible = inWindow.some((s) => s.db >= SHARE_VOICE_DB);
  if (audible && probe.judgedThrough < Math.min(speechEnd, uttT1)) return true;
  const words = probe.transcript
    .replace(/\[[^\]]*\]|\([^)]*\)|[♪♫]/g, ' ')
    .trim();
  return audible && /\p{L}/u.test(words);
}

