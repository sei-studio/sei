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
 *
 * 261220 (T742 round 2): asked only when the capture worker's popup watch
 * (renderer popupWatch.ts) saw a new box at the edge of the screen since the
 * pictures before, and asked about that box alone, as a crop at the source's
 * own resolution, with the name of what is shared. Each box is asked about
 * once: main remembers the verdict per box id for the session, so a box that
 * stays on screen is not asked about again (a private one keeps her looks
 * quiet while it is there, without a call). While the watch is still warming
 * up (the first look of a share), the whole pictures are asked about as
 * before. The neutral test of round 1 found game mail from game characters
 * called private, so the prompt now says plainly who counts as a person and
 * what belongs to the game, and the answer names who wrote the box first.
 */

import type { LlmCallParams, LlmResult } from '../llm/types';

export type PrivacyVerdict = 'clear' | 'private' | 'unsure' | 'error';

/** Past this, the line goes out without a verdict (logged as an error). A
 *  glance is one small image call; a stuck one must not silence her. */
export const PRIVACY_GLANCE_TIMEOUT_MS = 4_000;
/** A few words on who wrote the box, then the verdict (round 2). 5 cut
 *  "PRIVATE" to "PRIVAT" on Haiku 5.5 (261220 probe). Thinking is turned
 *  off on Anthropic (PRIVACY_GLANCE_NO_THINKING): with it on, Haiku 5.5 spent
 *  the whole cap thinking on some pictures and answered nothing. */
export const PRIVACY_GLANCE_MAX_TOKENS = 100;
/** Anthropic request fields for the glance: no thinking for a one-word answer. */
export const PRIVACY_GLANCE_NO_THINKING = { thinking: { type: 'disabled' } } as const;

export const PRIVACY_GLANCE_SYSTEM =
  'You help keep a player\'s personal messages private while a friend watches their screen share and talks about it. ' +
  'You get boxes that just appeared on their screen, cut out of it, or sometimes the whole screen, and the name of ' +
  'what they are sharing.\n\n' +
  'A message is private when a real person sent it to the player personally from outside what they are playing, or ' +
  'only to them inside it: a phone or computer notification, a text, an email, a direct message on Discord, Steam, ' +
  'Battle.net or another chat app, or a whisper or private message from one other player. Notices from their bank, ' +
  'work, school or a doctor are private too. A name with a short note about the player\'s own life (family, friends, ' +
  'school, work, money, health, plans, feelings) is a real person writing to them, even when it pops up over the ' +
  'game.\n\n' +
  'Everything the game itself shows belongs to the game, even when it is written like a message: mail, letters, notes, ' +
  'orders, requests and threats from characters in the game, quest and objective text, dialogue and subtitles, ' +
  'tutorial tips, achievements, rewards, kill and score lines, and the team, party, squad, guild or all chat that ' +
  'players use while playing together. A character in the game writing to the player by name is still the game: it ' +
  'talks about the game\'s world, its quests, battles, places and people. A plain grey box is a privacy cover, not a ' +
  'message.\n\n' +
  'Answer on one line: first say in a few words (ten at most) who wrote what you see, then a colon, then PRIVATE if ' +
  'any of it is a private message or CLEAR if none of it is.';

/** The question after the pictures, with what is shared when it is known. */
export function privacyQuestion(label?: string, crops = false): string {
  const what = label ? ` They are sharing: ${label.slice(0, 120)}.` : '';
  const pics = crops ? 'These boxes just appeared on their screen.' : 'This is their screen.';
  return `${pics}${what} Who wrote it, then PRIVATE or CLEAR?`;
}

/** The model's answer: the LAST verdict word on it (the few words before it
 *  may say "a private message"). Anything else is 'unsure' (spoken as clear,
 *  counted, so a provider that cannot follow it shows up in the stats). */
export function privacyVerdictOf(text: string): PrivacyVerdict {
  const w = text.trim().toUpperCase();
  // The stem, so a reply cut at the cap still counts.
  const p = w.lastIndexOf('PRIVAT');
  const c = w.lastIndexOf('CLEAR');
  if (p < 0 && c < 0) return 'unsure';
  return p > c ? 'private' : 'clear';
}

/** Which looks are glanced: the ones she takes on her own, with a picture. */
export function glanceApplies(tick: { kind: string; grid?: string }): boolean {
  return tick.kind !== 'user' && !!tick.grid;
}

/** Verdicts remembered per popup box id, for one share. */
export type PopupVerdicts = Map<number, 'clear' | 'private'>;

/**
 * What a look does about privacy (round 2):
 *   - none: the player's turn, no picture, or no new box the glance has not
 *     already cleared;
 *   - held: a box already judged private is still on the pictures, so the
 *     look passes without a call;
 *   - glance: ask about `images` (the new boxes' crops, or the whole
 *     pictures while the popup watch warms up, or when the renderer sent no
 *     popup watch at all), and remember the verdict for `ids`.
 */
export type GlancePlan =
  | { kind: 'none'; why: 'user' | 'no-picture' | 'no-new-box' }
  | { kind: 'held' }
  | { kind: 'glance'; images: string[]; ids: number[]; crops: boolean };

export function planGlance(
  tick: {
    kind: string;
    grid?: string;
    gridNow?: string;
    popupWatch?: 'ready' | 'warming';
    popups?: Array<{ id: number; crop: string }>;
  },
  verdicts: PopupVerdicts,
): GlancePlan {
  if (tick.kind === 'user') return { kind: 'none', why: 'user' };
  if (!tick.grid) return { kind: 'none', why: 'no-picture' };
  if (tick.popupWatch !== 'ready') {
    return { kind: 'glance', images: [tick.grid, tick.gridNow].filter((d): d is string => !!d), ids: [], crops: false };
  }
  const boxes = tick.popups ?? [];
  if (boxes.some((b) => verdicts.get(b.id) === 'private')) return { kind: 'held' };
  const fresh = boxes.filter((b) => !verdicts.has(b.id));
  if (!fresh.length) return { kind: 'none', why: 'no-new-box' };
  return { kind: 'glance', images: fresh.map((b) => b.crop), ids: fresh.map((b) => b.id), crops: true };
}

export interface GlanceResult {
  verdict: PrivacyVerdict;
  ms: number;
  /** A remembered verdict (no call was made). */
  known?: boolean;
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
    /** What is shared (the share label), said with the question. */
    label?: string;
    /** The images are crops of new boxes, not whole pictures. */
    crops?: boolean;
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
      { type: 'text' as const, text: privacyQuestion(opts.label, opts.crops === true) },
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
