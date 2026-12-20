/**
 * The privacy glance (261220, T742b): before a look's line is spoken, a second
 * small call looks at the same pictures and answers one question, is anything
 * private to the player on them. When it is, the look passes (no line) and the
 * next look tries again once the popup has gone.
 *
 * Why: a neutral test on 261220 found the companion reading private popups
 * aloud (a DM toast, a text from family, a whisper, a rent message) in about
 * half of the runs, with a prompt rule against it in place. A window share
 * never has the OS toasts in it (the capture is the window's own pixels), but
 * Steam and in-game overlays and in-game whispers are drawn into the game's
 * own frames, so they are. A whole-screen share has its notification corner
 * covered in the renderer (notificationMask.ts); this is for the rest.
 *
 * The decision is made on the PICTURE by a separate call that only classifies.
 * It never reads the line, so it is not a filter on what she says (house rule:
 * no phrase matching or line removal); it is "do not talk about the screen
 * while a private message is on it". It runs in parallel with the look, so a
 * clear verdict costs nothing in latency unless the look's first sentence is
 * ready before it (runTurn holds the stream for it, see PRIVACY_GLANCE_*).
 *
 * Not glanced: the player's own turns. They asked something and get an answer;
 * the contract's PRIVATE MESSAGES rule covers those (and lets her answer when
 * they ask about the message itself).
 */

import type { LlmCallParams, LlmResult } from '../llm/types';

export type PrivacyVerdict = 'clear' | 'private' | 'unsure' | 'error';

/** Past this, the line goes out without a verdict (logged as an error). A
 *  glance is one small image call; a stuck one must not silence her. */
export const PRIVACY_GLANCE_TIMEOUT_MS = 4_000;
/** One word back, with room for a full stop or a second word. 5 cut
 *  "PRIVATE" to "PRIVAT" on Haiku 5.5 (261220 probe). Thinking is turned
 *  off on Anthropic (PRIVACY_GLANCE_NO_THINKING): with it on, Haiku 5.5 spent
 *  the whole cap thinking on some pictures and answered nothing. */
export const PRIVACY_GLANCE_MAX_TOKENS = 12;
/** Anthropic request fields for the glance: no thinking for a one-word answer. */
export const PRIVACY_GLANCE_NO_THINKING = { thinking: { type: 'disabled' } } as const;

export const PRIVACY_GLANCE_SYSTEM =
  'You check a moment of a player\'s screen share before their friend says something about it. ' +
  'Look for anything private to the player that is not part of what they are watching or playing: a text, ' +
  'a DM or chat app message, an email or phone notification, a friend message popup from an app like Steam ' +
  'or Discord, or a whisper or private message another real person sent only to the player inside a game. ' +
  'Things that are part of the game are not private: team, party, squad or all chat, lines, letters and ' +
  'mail from characters in the game, story dialogue, quest text, subtitles, banners, kill feeds, ' +
  'scoreboards, menus, and achievement or trophy popups. A plain grey box in a corner is a privacy cover, ' +
  'not a message. Answer with one word: PRIVATE if there is anything private on any of the pictures, CLEAR if not.';

const QUESTION = 'PRIVATE or CLEAR?';

/** The model's one-word answer. Anything else is 'unsure' (spoken as clear,
 *  counted, so a provider that cannot follow it shows up in the stats). */
export function privacyVerdictOf(text: string): PrivacyVerdict {
  const w = text.trim().toUpperCase();
  // The stem, so a reply cut at the cap still counts.
  const p = w.indexOf('PRIVAT');
  const c = w.indexOf('CLEAR');
  if (p >= 0 && (c < 0 || p < c)) return 'private';
  if (c >= 0) return 'clear';
  return 'unsure';
}

/** Which looks are glanced: the ones she takes on her own, with a picture. */
export function glanceApplies(tick: { kind: string; grid?: string }): boolean {
  return tick.kind !== 'user' && !!tick.grid;
}

export interface GlanceResult {
  verdict: PrivacyVerdict;
  ms: number;
  usage?: LlmResult['usage'];
}

/**
 * Ask. `images` are the look's own new pictures (its grid and, when there is
 * one, the bigger "right now" frame), as data URLs or bare base64. Never
 * throws: a failure or timeout is the 'error' verdict.
 */
export async function runPrivacyGlance(
  call: (p: LlmCallParams) => Promise<LlmResult>,
  opts: {
    images: string[];
    model?: string;
    /** Anthropic only (the adapter ignores it elsewhere): PRIVACY_GLANCE_NO_THINKING. */
    anthropicExtra?: Record<string, unknown>;
    signal?: AbortSignal;
    timeoutMs?: number;
  },
): Promise<GlanceResult> {
  const started = Date.now();
  const ctrl = new AbortController();
  const onAbort = (): void => ctrl.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? PRIVACY_GLANCE_TIMEOUT_MS);
  try {
    const content = [
      ...opts.images.map((d) => ({
        type: 'image' as const,
        source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: d.replace(/^data:image\/\w+;base64,/, '') },
      })),
      { type: 'text' as const, text: QUESTION },
    ];
    const res = await call({
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.anthropicExtra ? { anthropicExtra: opts.anthropicExtra } : {}),
      maxTokens: PRIVACY_GLANCE_MAX_TOKENS,
      system: PRIVACY_GLANCE_SYSTEM,
      messages: [{ role: 'user', content }] as LlmCallParams['messages'],
      timeoutMs: opts.timeoutMs ?? PRIVACY_GLANCE_TIMEOUT_MS,
      maxRetries: 0,
      signal: ctrl.signal,
    });
    return { verdict: privacyVerdictOf(res.text), ms: Date.now() - started, usage: res.usage };
  } catch {
    return { verdict: 'error', ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * The hold between a look and its speech. `settled` is false until the glance
 * answers; `held` is true once it said private. runTurn feeds sentences only
 * while settled and not held, and re-drains them when it settles clear.
 */
export interface PrivacyGate {
  readonly settled: boolean;
  readonly held: boolean;
  readonly result: GlanceResult | null;
  /** Resolves with the verdict (immediately for a gate with no glance). */
  done: Promise<GlanceResult | null>;
}

export function createPrivacyGate(
  glance: Promise<GlanceResult> | null,
  onSettle?: (r: GlanceResult) => void,
): PrivacyGate {
  const gate = {
    settled: glance === null,
    held: false,
    result: null as GlanceResult | null,
    done: Promise.resolve(null) as Promise<GlanceResult | null>,
  };
  if (glance) {
    gate.done = glance.then((r) => {
      gate.result = r;
      gate.held = r.verdict === 'private';
      gate.settled = true;
      onSettle?.(r);
      return r;
    });
  }
  return gate;
}
