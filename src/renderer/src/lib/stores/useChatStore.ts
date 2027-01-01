/**
 * useChatStore — per-character in-app chat transcripts (Phase 18/19).
 *
 * Holds the message arrays the ChatScreen renders, an `awaiting` flag per
 * character that drives the typing indicator while a reply is in flight, and a
 * `loaded` flag so history is fetched at most once per character.
 *
 * The persisted transcript lives in main (chat:history / chat:send over
 * `window.sei`); this store is the renderer-side cache + optimistic-append
 * layer. `send()` appends the user message immediately (temp id), flips
 * `awaiting` on, awaits the companion reply, then appends it. Errors degrade to
 * an apologetic companion message so the UI never gets stuck "typing".
 */

import { providerFromRegionMessage } from '@shared/providerRegion';
import { byokQuotaLine } from '@shared/byokQuota';
import { MODEL_UNAVAILABLE_COPY } from '@shared/modelUnavailable';
import { OLLAMA_ANSWERED, ollamaGameLine } from '@shared/ollamaGame';
import { BACKSEAT_FAIL_COPY, isBackseatFailReason, type BackseatFailReason } from '@shared/backseatFailure';
import { OWN_KEY_COPY, OWN_KEY_NAMED_AFTER, ownKeyFailureOf, ownKeyLine, type OwnKeyReason } from '@shared/ownKeyFailure';
import { GREETING_ROW_PREFIX, greetingFailReason, greetingFixedOutside, greetingRowReason, nothingSaid } from '@shared/greetingFailure';
import { joinSentences } from '@shared/uiLanguage';
import { t, uiLanguage } from '../i18n';
import { currentResetLine } from '../useResetLine';
import { greetingLine } from '../greetingLine';
import { create } from 'zustand';
import { sei } from '../ipcClient';
import { useDataStore } from './useDataStore';
import { useUiStore } from './useUiStore';
import { useFirstMomentStore } from './useFirstMomentStore';
import { useChatgptStore } from './useChatgptStore';
import { useAuthStore } from './useAuthStore';
import { useBackseatStore, backseatCapture } from './useBackseatStore';
import {
  notifyCompanionText,
  notifyPlayerText,
  notifyTurnFailed,
  notifyTurnOver,
  isVoiceCallActive,
  requestRemoteEndCall,
  voiceCallPeers,
  notifyCallNotice,
} from '../voice/voiceBridge';
import { notifyChatUserSend, offerChatLine } from '../voice/chatBroadcast';
import { refOf, type ChatAttachmentUpload } from '@shared/chatAttachments';
import { CHAT_HISTORY_PAGE, chatRowHidden } from '@shared/ipc';
import type { CallLineOrder, ChatMessage, ChatPreview, ChatReplyRef, ChatSendResult } from '@shared/ipc';

interface ChatState {
  /** characterId → ordered message list (oldest first). */
  messages: Record<string, ChatMessage[]>;
  /** characterId → true while a reply is in flight (drives the typing dots). */
  awaiting: Record<string, boolean>;
  /** characterId → history already fetched (idempotent load guard). */
  loaded: Record<string, boolean>;
  /**
   * characterId → true while the persisted transcript is being fetched (drives
   * the wireframe skeleton). Distinct from `awaiting`: this covers ONLY the
   * history pull, not the first-meeting greeting turn (that is `awaiting`).
   */
  loading: Record<string, boolean>;
  /**
   * characterId → older transcript pages may exist on disk (infinite
   * scrollback, 260721). Inferred from page fill: a full CHAT_HISTORY_PAGE read
   * means there may be more above it, a short page means the top was reached.
   */
  hasOlder: Record<string, boolean>;
  /** characterId → an older-page fetch is in flight (re-entry guard). */
  loadingOlder: Record<string, boolean>;
  /**
   * characterId → last persisted chat line (Party redesign §2), fetched in one
   * bulk chat:previews pull for the roster. Read through
   * {@link chatPreviewFor}, which prefers the live transcript when loaded.
   */
  previews: Record<string, ChatPreview>;

  /**
   * Fetch the persisted transcript once. No-op if already loaded, except that
   * a first greeting that failed is tried again (T862): the player may have
   * fixed the key in between.
   */
  load: (characterId: string) => Promise<void>;
  /**
   * T862: ask for the first greeting again, from the button under its failure
   * line. `onReturn`: the player came back to the window instead, so only for
   * failures that are fixed outside Sei, and not twice in a few seconds.
   */
  retryGreeting: (characterId: string, opts?: { onReturn?: boolean }) => Promise<void>;
  /**
   * Prepend the page of transcript rows above the oldest loaded one (called by
   * ChatScreen when the user scrolls to the top). No-op while a page is already
   * in flight or when the top of the history was reached.
   */
  loadOlder: (characterId: string) => Promise<void>;
  /** Bulk-fetch roster last-line previews (idempotent per call; cheap). */
  loadPreviews: () => Promise<void>;
  /**
   * Optimistically append the user message, await the companion reply, append
   * it, and return the full ChatSendResult so the screen can act on `.launch`.
   */
  send: (
    characterId: string,
    text: string,
    replyTo?: ChatReplyRef,
    /** Multi-companion voice (260706): names of other companions on the call. */
    voicePeers?: string[],
    /** 261112: this voice line cut the companion off mid-line (see bargeCut.ts).
     *  `typed` (261124): the player typed it in the chat composer. On a call
     *  the line is still a call row but stays visible (ChatMessage.typed);
     *  her reply is spoken and hidden. While this companion is watching the
     *  player's screen (Backseat) the line goes to that loop instead. */
    opts?: {
      interrupted?: { line: string };
      /** T871: who is asked first about a group-call line. */
      order?: CallLineOrder;
      typed?: boolean;
      /** T862: a microphone line of a call (analytics only: first_moment_action `input`). */
      spoken?: boolean;
      attachments?: ChatAttachmentUpload[];
    },
  ) => Promise<ChatSendResult | null>;
  /**
   * 260705: drop the local cache for a character so the next load() refetches.
   * Renderer-side only (no IPC) — called after Reset memory, whose memory-dir
   * wipe deletes the persisted transcript in main; without this eviction the
   * loaded-once guard would keep showing the wiped conversation from cache.
   */
  evictLocal: (characterId: string) => void;
  /**
   * Drop EVERY cached transcript, preview and in-flight reveal. Called on
   * app:scope-changed: the bundled defaults (Sui, Lyra, ...) share their
   * UUIDs across profiles, so without this the next account opened the
   * previous account's conversation straight from memory. Results of any
   * load / send / push begun before the reset are discarded on arrival.
   */
  resetForScope: () => void;
}

/**
 * Per-character send sequence (chat #9). Each send() bumps its character's
 * counter and captures the value; only the latest send may mutate the store on
 * resolve/reject, so an interrupted (superseded) turn never appends a stale
 * reply or clears `awaiting` out from under the follow-up. Module-level (not
 * reactive) — it's a guard, not rendered state.
 */
const sendSeq: Record<string, number> = {};

/** chat:message push unsubscribe, torn down on HMR dispose (module foot). A
 * stale hot-reloaded instance kept its listener AND its own (empty) dedup
 * state, so every in-game say() was re-announced to the voice bridge once per
 * reload — Marv spoke the same line five times (260706 field report). */
let offChatMessage: (() => void) | null = null;

/**
 * Per-character serial reveal queue for chat:message pushes, so a burst of
 * bubbles arrives one at a time at the simulated typing speed instead of all in
 * one tick. Module-level (a guard, not rendered state), keyed by characterId so
 * two companions never block each other.
 */
const pushQueue: Record<string, Promise<void>> = {};
/** Bubbles queued but not yet revealed, per character. Drives `awaiting`. */
const pushPending: Record<string, number> = {};
/**
 * sei#62: the send token of a typed (off-call) turn still waiting on main,
 * per character. A line main pushes DURING the turn (the "let me check" before
 * a web lookup) used to drop the typing indicator when it revealed, so the
 * lookup and the answer's model call ran behind a silent screen; players read
 * that as a stall and sent "???", which supersedes (aborts) the working turn.
 * While this is set, a revealed push keeps `awaiting` up.
 */
const turnHold: Record<string, number> = {};

/** 261231: how many sends of this character main has not answered yet. */
const sending: Record<string, number> = {};
const sentAt: Record<string, number> = {};
/**
 * Whether a turn she was sent is still being worked on. Lines of it may be out
 * already (a call hears each sentence as it is written). A message handed to a
 * game session does not count: main answers that at once.
 */
export const chatTurnRunning = (characterId: string): boolean => (sending[characterId] ?? 0) > 0;
/** When the newest of them was sent (Date.now()), or null while none is running. */
export const chatTurnSince = (characterId: string): number | null => (chatTurnRunning(characterId) ? sentAt[characterId] : null);

/**
 * Account scope generation. Bumped by resetForScope(); every async path
 * captures it when it starts and drops its writes if it changed meanwhile, so
 * a transcript fetched for the previous account cannot land in the new one.
 */
let scopeEpoch = 0;

/** True if a rejected chatSend was our deliberate interrupt (not a real error). */
function isChatAbort(err: unknown): boolean {
  return /CHAT_ABORTED/.test(String((err as { message?: string })?.message ?? err));
}

/**
 * 261017 (issue #46): a ChatGPT-plan answer a retry cannot change (usage
 * limit, signed out, plan use off, account not eligible, sign-in or request
 * rejected). Main also raises
 * the usage-limit dialog off the session status; the chat line just says it.
 */
export function isChatgptPlanError(err: unknown): boolean {
  return /CHATGPT_(USAGE_LIMIT|SIGNED_OUT|PLAN_DISABLED|NOT_ELIGIBLE|FORBIDDEN|AUTH_REJECTED|REQUEST_REJECTED)/.test(
    String((err as { message?: string })?.message ?? err),
  );
}

/**
 * T823: the own-key failure rows. Each is `<prefix><reason>-<time>`; ChatScreen
 * puts "Switch to Sei" under the newest one.
 */
export const OWN_KEY_ROW_PREFIX = 'local-err-ownkey-';
/** A model on their computer that is still loading (T891). */
const LOADING_ROW_PREFIX = 'local-err-ollamaload-';
/** Other standing reasons that are shown one at a time, without the button. */
const ALLOWANCE_ROW_PREFIX = 'local-err-allowance-';
const STANDING_ROW_PREFIXES = [OWN_KEY_ROW_PREFIX, 'local-err-backseat-', ALLOWANCE_ROW_PREFIX, LOADING_ROW_PREFIX, GREETING_ROW_PREFIX];

/** The reason in an own-key row's id, or null for any other row. */
export function ownKeyRowReason(id: string): string | null {
  if (!id.startsWith(OWN_KEY_ROW_PREFIX)) return null;
  return id.slice(OWN_KEY_ROW_PREFIX.length).replace(/-[^-]*$/, '');
}

/** A line that says the playtime on Sei is used up, under a message or instead of her first hello. */
export const isAllowanceRow = (id: string): boolean => id.startsWith(ALLOWANCE_ROW_PREFIX) || greetingRowReason(id) === 'allowance';

/** Her words arrived (or a newer failure): the greeting's line is over, and so is "still loading". */
function withoutWaitingRows(list: ChatMessage[] | undefined): ChatMessage[] {
  return (list ?? []).filter((m) => greetingRowReason(m.id) === null && !m.id.startsWith(LOADING_ROW_PREFIX));
}

/** Characters whose first greeting failed and is still owed → when it failed. */
const greetingOwed: Record<string, number> = {};
/** The greeting being made right now, per character: opens, the button and a return share it. */
const greetingRun: Record<string, Promise<void>> = {};
/** Opening the chat again asks again, but one open never asks twice. */
const REOPEN_GAP_MS = 1500;
const RETURN_GAP_MS = 5000;

/**
 * T823: every failed message has its reason right under it, and the reason
 * stands once: the line moves down to the newest message instead of being
 * added again. (It used to be added once per ten minutes, and the messages in
 * between got nothing.) Already the last thing shown, it stays: a screen look
 * that fails every few seconds adds no rows.
 */
function withStandingRow(list: ChatMessage[], row: ChatMessage): ChatMessage[] {
  const last = list.filter((m) => !chatRowHidden(m)).at(-1);
  if (last && last.text === row.text && last.id.startsWith('local-err-')) return list;
  return [...list.filter((m) => !STANDING_ROW_PREFIXES.some((p) => m.id.startsWith(p))), row];
}

/** Own-key failures in a row per character, for the ones named only when they persist. */
const ownKeyStreak: Record<string, { reason: OwnKeyReason; count: number }> = {};
/** On a call the retries ("Reconnecting…") are one utterance, so they get one more. */
const CALL_NAMED_AFTER = 4;

/**
 * Counts this failure and returns its reason once it is to be named (which is
 * the first time for one that does not clear by itself), else null.
 */
function namedOwnKeyReason(characterId: string, err: unknown): OwnKeyReason | null {
  const f = ownKeyFailureOf(err);
  if (!f) {
    delete ownKeyStreak[characterId];
    return null;
  }
  const prev = ownKeyStreak[characterId];
  const count = prev?.reason === f.reason ? prev.count + 1 : 1;
  ownKeyStreak[characterId] = { reason: f.reason, count };
  let after = OWN_KEY_NAMED_AFTER[f.reason];
  if (after > 2 && isVoiceCallActive(characterId)) after = CALL_NAMED_AFTER;
  return count >= after ? f.reason : null;
}

/** Out of Sei playtime: main raises the popup; the chat line says it too. */
const isAllowanceSpent = (err: unknown): boolean =>
  /CLOUD_CREDITS_DEPLETED/.test(String((err as { message?: string })?.message ?? err));

/** "You've used your allowance for now. Free play resets in 3 days (...)." */
export function allowanceSpentLine(): string {
  return joinSentences(uiLanguage(), t("You've used your allowance for now."), currentResetLine() ?? '');
}

function signedIn(): boolean {
  return useAuthStore.getState().state.kind === 'signed_in';
}

/**
 * The companion line shown when a chat turn fails for real. `named`: the
 * failure keeps happening, so say what it is (OWN_KEY_NAMED_AFTER).
 */
export function chatFailureLine(err: unknown, named = true): string {
  const own = ownKeyFailureOf(err);
  if (own?.reason === 'no_key') {
    return signedIn()
      ? t("i can't reply: Playtime is set to API key, but no key is saved yet. add one there, or switch back to Sei.")
      : t("i can't reply: no API key is saved yet. add one in Playtime, or sign in to use Sei.");
  }
  if (own?.reason === 'timeout') {
    return 'sorry, the model took too long to answer. try again, or pick a faster model in Playtime.';
  }
  // 261010: local Ollama setup problems, tagged in main/llm/ollama.ts.
  const msg = String((err as { message?: string })?.message ?? err);
  if (/OLLAMA_UNREACHABLE/.test(msg)) {
    return "i can't reach Ollama. make sure the Ollama app is running, then try again.";
  }
  if (/OLLAMA_MODEL_MISSING/.test(msg)) {
    return "Ollama doesn't have the model picked in Playtime. download it in Ollama or pick another model.";
  }
  // 261103 (T303): a BYOK provider refused the caller's region (tagged in
  // main/llm/index.ts withRegionRefusal). Its own plain line, no retry.
  const regionProvider = providerFromRegionMessage(msg);
  if (regionProvider) return `${regionProvider} does not support your region.`;
  // 261220 (T727): the player's own key is out of quota or credits (tagged
  // in main/llm/index.ts withProviderRefusals). Translated, names the provider.
  if (own?.reason === 'no_credit') return byokQuotaLine(t, own.kind);
  // 261221 (T759): the provider does not serve the picked model (a retired
  // Gemini id, an OpenAI model_not_found). Tagged in main/llm/index.ts.
  if (own?.reason === 'model') return t(MODEL_UNAVAILABLE_COPY);
  // T823: the other own-key failures main tags.
  if (own && named && own.reason in OWN_KEY_COPY) return ownKeyLine(t, own.reason as keyof typeof OWN_KEY_COPY, own.kind);
  if (isAllowanceSpent(err)) return allowanceSpentLine();
  // 261017 (issue #46): ChatGPT plan, tagged in bot/brain/llm/responsesWire.js.
  if (/CHATGPT_USAGE_LIMIT/.test(msg)) {
    return "i can't reply: your ChatGPT plan's usage limit is reached. check Manage usage in ChatGPT, or pick another AI option in Playtime.";
  }
  if (/CHATGPT_AUTH_REJECTED/.test(msg)) {
    return "i can't reply: ChatGPT needs you to sign in again. use Continue with ChatGPT in the popup or in Playtime.";
  }
  if (/CHATGPT_SIGNED_OUT|CHATGPT_PLAN_DISABLED/.test(msg)) {
    return "i can't reply: your ChatGPT sign-in needs attention. continue with ChatGPT in Playtime to fix it.";
  }
  if (/CHATGPT_NOT_ELIGIBLE/.test(msg)) {
    return "i can't reply: this ChatGPT account can't be used here (it needs Plus or Pro). try another account or AI option in Playtime.";
  }
  if (/CHATGPT_FORBIDDEN/.test(msg)) {
    return "i can't reply: ChatGPT plan use isn't available here right now, maybe because of your region or plan. pick another AI option in Playtime.";
  }
  if (/CHATGPT_REQUEST_REJECTED/.test(msg)) {
    return "i can't reply: ChatGPT didn't accept the request, so requests are paused. press Try again in the popup or in Playtime, or pick another AI option.";
  }
  return "sorry, i couldn't reply just now. try again in a moment?";
}

/** One of our own rows (a failure line), not her words: it cannot be replied to. */
export const isAppRow = (m: Pick<ChatMessage, 'id'>): boolean => m.id.startsWith('local-err-');

/**
 * The player's own lines carry a local id here and another one on disk. A line
 * typed on a call before this chat was ever opened is in both when it opens:
 * the saved one stays, each for one line only, so the same words said twice
 * are still there twice.
 */
function withoutSavedLines(rows: ChatMessage[], history: ChatMessage[]): ChatMessage[] {
  const saved = history.filter((m) => m.role === 'user');
  return rows.filter((m) => {
    if (m.role !== 'user' || !m.id.startsWith('local-')) return true;
    const at = saved.findIndex((h) => h.text === m.text && h.ts >= m.ts - 1000 && h.ts < m.ts + 60_000);
    if (at >= 0) saved.splice(at, 1);
    return at < 0;
  });
}

/** A failure row. `local-err-` ids are app copy: never read aloud (chatBroadcast) or persisted. */
function failureRow(idPart: string, text: string, now: number = Date.now()): ChatMessage {
  return { id: `local-err-${idPart}-${now}`, role: 'companion', text, ts: now };
}

/** The own-key reason behind a failed screen look, where Sei would answer instead. */
const BACKSEAT_OWN_KEY: Partial<Record<BackseatFailReason, OwnKeyReason>> = {
  no_api_key: 'no_key',
  auth: 'refused',
  model_missing: 'model',
  ollama_unreachable: 'ollama',
  ollama_model_missing: 'ollama',
};

/**
 * 261220 (T727, T730): main's screen sharing reports a failed look as a notice
 * (never persisted). On a live call it is the call's status line; in the
 * thread it is the standing row. null when the push is not a known notice.
 */
function noticeRow(characterId: string, notice: NonNullable<ChatMessage['notice']>): ChatMessage | null {
  if (notice.code === 'BYOK_QUOTA') {
    const line = byokQuotaLine(t, notice.provider);
    notifyCallNotice(characterId, line, { untilSpoken: true });
    return failureRow('ownkey-no_credit', line);
  }
  if (notice.code === 'GREETING_FAILED') {
    // T864: she could not answer the phone. On the call only: the chat asks
    // for its own greeting, and says so itself when that fails.
    const reason = greetingFailReason(notice.error);
    if (reason) notifyCallNotice(characterId, greetingLine(notice.error, reason, allowanceSpentLine), { untilSpoken: true });
    return null;
  }
  if (notice.code === 'OLLAMA_GAME') {
    if (notice.reason === OLLAMA_ANSWERED) return null;
    const line = ollamaGameLine(t, notice.reason, notice.seconds);
    notifyCallNotice(characterId, line, { untilSpoken: true });
    // Still loading is no failure of theirs: no "Switch to Sei" under it.
    return failureRow(notice.reason === 'loading' ? 'ollamaload' : `ownkey-ollama_${notice.reason}`, line);
  }
  if (notice.code !== 'BACKSEAT_FAILED' || !isBackseatFailReason(notice.reason)) return null;
  const line = t(BACKSEAT_FAIL_COPY[notice.reason]);
  // Until she next speaks: a look that failed can start working again.
  notifyCallNotice(characterId, line, { untilSpoken: true });
  const own = BACKSEAT_OWN_KEY[notice.reason];
  return failureRow(own ? `ownkey-${own}` : `backseat-${notice.reason}`, line);
}

/** Small pause between multi-message replies so they arrive one at a time. Used
 *  only when "Realistic typing" is OFF (otherwise the gap is length-scaled). */
const REPLY_GAP_MS = 650;
const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * "Realistic typing" pacing (Appearance & feel toggle,
 * UserConfig.realistic_typing, hydrated into useUiStore at boot). Two effects:
 *   - task 2: a "reading" pause before the typing indicator appears, scaled to
 *     the length of the USER's message at a fast-reader speed, and
 *   - task 1: the typing indicator then stays up before each reply bubble for a
 *     stretch proportional to that bubble's length at a fast-typist speed.
 * chars/sec ≈ wpm * 5 / 60 — ~200 wpm typing (a very fast typist), ~300 wpm
 * reading (faster than the ~240 wpm average, on purpose). Clamps keep the delays
 * snappy and bounded no matter how long the message is; the proportional range
 * covers ~5-83 chars (typing) / ~5-60 chars (reading) before hitting the cap,
 * which is where most chat bubbles live. The in-game bot mirrors these constants
 * in src/bot/brain/orchestrator.js so chat and Minecraft feel the same.
 */
const TYPING_CPS = 16.67;
const READING_CPS = 25;
function typingDelayMs(text: string): number {
  const len = text.length;
  if (!len) return 0;
  return Math.min(5000, Math.max(500, Math.round((len / TYPING_CPS) * 1000)));
}
function readingDelayMs(text: string): number {
  const len = text.length;
  if (!len) return 0;
  return Math.min(2500, Math.max(300, Math.round((len / READING_CPS) * 1000)));
}

/**
 * Safety net for a message ROUTED into a live game session (task 4): the reply
 * arrives asynchronously over the chat:message push, so we keep the typing
 * indicator up — but clear it after this long if nothing lands, so the composer
 * never gets stuck (e.g. the bot didn't produce a spoken reply that turn).
 */
const ROUTED_AWAIT_TIMEOUT_MS = 45000;

/** Append `msg` to a character's list immutably. */
function appendMessage(
  map: Record<string, ChatMessage[]>,
  characterId: string,
  msg: ChatMessage,
): Record<string, ChatMessage[]> {
  return { ...map, [characterId]: [...(map[characterId] ?? []), msg] };
}

export const useChatStore = create<ChatState>((set, get) => {
  /** A `set` that no-ops once the account scope has changed since `epoch`. */
  const setIn =
    (epoch: number) =>
    (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)): void => {
      if (epoch === scopeEpoch) set(partial);
    };
  // Subscribe once to main → renderer chat pushes: the live game bot replying to
  // a routed message (task 4), chess/watch table talk, and "joined/left your
  // world" system lines (task 1). Append deduped by id.
  //
  // 260724 — PACED. Every surface that speaks over this push (the chess service
  // and the in-game bot) emits its bubbles in a tight loop with no delay, so a
  // five-line reply used to land in the store within one tick and render as a
  // wall of text: "Realistic typing" only ever applied to send()'s own reveal
  // loop and the greeting loop, both of which this path bypasses entirely.
  // Bubbles now queue per character and reveal at the SAME simulated typing
  // speed send() uses (typingDelayMs / REPLY_GAP_MS), with `awaiting` held up
  // across the burst so the typing indicator sits between them.
  //
  // Holding `awaiting` also fixes the chess reveal gate for free: useAiMoveReveal
  // polls it, so its 2s quiet window now starts after the LAST bubble instead of
  // the first.
  try {
    /**
     * Reveal one queued push. Returns false when it was a duplicate id (the
     * blocking send() path may already have appended the same row).
     */
    const revealPushed = (characterId: string, message: ChatMessage): boolean => {
      let appended = false;
      set((s) => {
        const list = s.messages[characterId] ?? [];
        if (list.some((m) => m.id === message.id)) return {} as Partial<ChatState>;
        appended = true;
        // A play row can be held back until the game's board has shown the end
        // (Fleet Battle). It belongs above what the player typed since then,
        // where the history has it.
        let at = list.length;
        if (message.event?.kind === 'play') while (at > 0 && list[at - 1].role === 'user' && list[at - 1].ts > message.ts) at--;
        return {
          messages: {
            ...s.messages,
            [characterId]: message.role === 'companion' ? [...withoutWaitingRows(list), message] : [...list.slice(0, at), message, ...list.slice(at)],
          },
          // Stay "typing" while more of this burst is still queued behind us,
          // or while the turn that pushed it is still running (sei#62).
          awaiting: { ...s.awaiting, [characterId]: (pushPending[characterId] ?? 0) > 0 || turnHold[characterId] !== undefined },
        };
      });
      return appended;
    };

    offChatMessage = sei.onChatMessage?.(({ characterId, message, speech }) => {
      // 261220 (T727, T730): why a screen look failed.
      if (message.notice) {
        // T891: she answered in the game, so her model is loaded.
        if (message.notice.code === 'OLLAMA_GAME' && message.notice.reason === OLLAMA_ANSWERED) {
          set((s) => ({
            messages: { ...s.messages, [characterId]: (s.messages[characterId] ?? []).filter((m) => !m.id.startsWith(LOADING_ROW_PREFIX)) },
          }));
          return;
        }
        const row = noticeRow(characterId, message.notice);
        if (row) {
          set((s) => ({
            messages: { ...s.messages, [characterId]: withStandingRow(s.messages[characterId] ?? [], row) },
            awaiting: { ...s.awaiting, [characterId]: (pushPending[characterId] ?? 0) > 0 || turnHold[characterId] !== undefined },
          }));
        }
        return;
      }
      // System rows ("joined your world", play/call records) are UI facts, not
      // someone typing: they land at once and never sit behind the queue. Only
      // a play row lets her lines that came before it be typed first, so the
      // screen has the order of the history.
      const epoch = scopeEpoch;
      if (message.role !== 'companion') {
        if (message.event?.kind === 'play' && (pushPending[characterId] ?? 0) > 0) {
          pushQueue[characterId] = pushQueue[characterId].then(() => {
            if (epoch === scopeEpoch) revealPushed(characterId, message);
          });
        } else revealPushed(characterId, message);
        return;
      }
      const first = (pushPending[characterId] ?? 0) === 0;
      pushPending[characterId] = (pushPending[characterId] ?? 0) + 1;
      set((s) => ({ awaiting: { ...s.awaiting, [characterId]: true } }));
      pushQueue[characterId] = (pushQueue[characterId] ?? Promise.resolve())
        .then(async () => {
          // On a live call the bubbles are hidden and TTS does the pacing, so
          // any delay here would just stall the voice — mirrors send()'s inCall
          // branch. Otherwise: realistic typing scales the wait to the line's
          // length, and the plain mode keeps a fixed inter-bubble gap.
          const inCall = isVoiceCallActive(characterId);
          const realism = useUiStore.getState().realisticTyping;
          const waitMs = inCall ? 0 : realism ? typingDelayMs(message.text) : first ? 0 : REPLY_GAP_MS;
          if (waitMs > 0) await delay(waitMs);
          // Queued under the previous account: drop it (its counters were reset).
          if (epoch !== scopeEpoch) return;
          pushPending[characterId] = Math.max(0, (pushPending[characterId] ?? 1) - 1);
          // Voice calls (260705): a companion line that arrived over the push
          // (an in-game bot routing say() to the call) is spoken aloud, at the
          // moment it reveals so speech and bubbles stay in step.
          // ONLY call lines speak (260725): main stamps `voice` at GENERATION
          // time, so it is the authority on whether this line was said on a
          // call. Gating speech on the current call state instead let a line
          // generated outside any call (a chess game-over reaction after
          // hang-up) land late and play as a ghost clip into a NEW call the
          // player had just dialed. An unstamped line is a text bubble, never
          // audio; a stamped line still only plays while its character is on
          // the call (the voice store's participants check).
          // `speech` (260729) places the line inside its own reply for TTS
          // conditioning. Main supplies it on a streamed voice reply's
          // per-sentence pushes — the ONLY path a live call takes, so this is
          // where a call's prosody context comes from; the reveal loop in
          // send() below is the blocking path's equivalent. Absent (an in-world
          // say() routed up, a system row) means a standalone line, which is
          // what an empty context already says.
          if (revealPushed(characterId, message)) {
            if (message.voice === true) notifyCompanionText(characterId, message.text, speech ?? {});
            // T630: "Read replies aloud" speaks a new text-chat line as it
            // reveals (the broadcast skips call lines itself).
            else offerChatLine(characterId, message, { prev: speech?.prev, more: speech?.more });
          }
        })
        .catch(() => {
          if (epoch !== scopeEpoch) return;
          pushPending[characterId] = Math.max(0, (pushPending[characterId] ?? 1) - 1);
          set((s) => ({ awaiting: { ...s.awaiting, [characterId]: false } }));
        });
    }) ?? null;
  } catch {
    /* preload without onChatMessage — routed replies just won't stream live */
  }

  /**
   * Ask main for the first-meeting greeting and reveal it, or say why there is
   * none. Main decides whether there is one to make (never twice), so asking
   * again is safe. One at a time per character.
   */
  const greet = (characterId: string): Promise<void> => {
    const running = greetingRun[characterId];
    if (running) return running;
    const run = greetOnce(characterId).finally(() => {
      if (greetingRun[characterId] === run) delete greetingRun[characterId];
    });
    greetingRun[characterId] = run;
    return run;
  };

  const greetOnce = async (characterId: string): Promise<void> => {
    if (!sei.chatOpened) return;
    const epoch = scopeEpoch;
    const put = setIn(epoch);
    const sent = sendSeq[characterId];
    // The player wrote meanwhile (or the account changed): that turn owns the
    // typing indicator, and a greeting that did not come is no news.
    const overtaken = (): boolean => epoch !== scopeEpoch || sendSeq[characterId] !== sent;
    const typing = (on: boolean) => (s: ChatState): Partial<ChatState> =>
      overtaken() ? {} : { awaiting: { ...s.awaiting, [characterId]: on } };
    // Show the typing indicator while we wait.
    put(typing(true));
    // undefined unless this is the armed first-moment companion.
    const firstMoment = useFirstMomentStore.getState();
    let fmOpts: Awaited<ReturnType<typeof firstMoment.greetingOptions>>;
    try {
      fmOpts = await firstMoment.greetingOptions(characterId);
    } catch {
      // Planning failed: greet the ordinary way, and settle the moment so
      // it cannot sit in 'greeting' for the rest of the session.
      fmOpts = undefined;
      useFirstMomentStore.getState().greetingResult(characterId, false, 'options_failed');
    }
    try {
      const greeting = fmOpts ? await sei.chatOpened(characterId, fmOpts) : await sei.chatOpened(characterId);
      // On a call with her, "nothing" only means the call has the floor: the
      // greeting stays owed and its line stays up until she speaks.
      const waits = greeting.length === 0 && greetingOwed[characterId] !== undefined && isVoiceCallActive(characterId);
      if (epoch === scopeEpoch && !waits) delete greetingOwed[characterId];
      // Reveal a multi-message greeting one bubble at a time, each with its
      // OWN typing delay — same theater send() uses — instead of dumping the
      // whole greeting at once (a two-part hello must arrive as two texts,
      // one after the other). Realistic-typing OFF → fixed inter-bubble gap.
      const realism = useUiStore.getState().realisticTyping;
      const seen = new Set((get().messages[characterId] ?? []).map((m) => m.id));
      const fresh = greeting.filter((m) => !seen.has(m.id));
      for (let i = 0; i < fresh.length; i++) {
        const waitMs = realism ? typingDelayMs(fresh[i].text) : i > 0 ? REPLY_GAP_MS : 0;
        if (waitMs > 0) {
          put(typing(true));
          await delay(waitMs);
        }
        put((s) => ({
          messages: { ...s.messages, [characterId]: [...withoutWaitingRows(s.messages[characterId]), fresh[i]] },
          ...typing(i < fresh.length - 1)(s),
        }));
        // T630: a greeting is a new reply, generated just now (history was
        // empty). Read aloud like one; loaded history never is.
        offerChatLine(characterId, fresh[i], {
          prev: i > 0 ? fresh[i - 1].text : undefined,
          more: i < fresh.length - 1,
        });
      }
      if (fresh.length === 0 && !overtaken()) {
        put((s) => ({
          ...(waits ? {} : { messages: { ...s.messages, [characterId]: withoutWaitingRows(s.messages[characterId]) } }),
          ...typing(false)(s),
        }));
      }
      // The card shows only after the whole greeting has been revealed. An
      // empty greeting (main found the companion ineligible) falls back.
      // Counted on what main returned, not on `fresh`: a line main already
      // pushed over chat:message is still part of the greeting.
      if (fmOpts) {
        const ok = greeting.length > 0;
        useFirstMomentStore.getState().greetingResult(characterId, ok, ok ? undefined : waits ? 'greeting_failed' : 'no_greeting');
      }
    } catch (err) {
      if (overtaken()) return;
      if (fmOpts) useFirstMomentStore.getState().greetingResult(characterId, false, 'greeting_failed');
      // T862: say what is wrong. The greeting stays owed: the button, opening
      // the chat again, or coming back from fixing it asks once more.
      greetingOwed[characterId] = Date.now();
      const reason = greetingFailReason(err);
      const row = reason ? failureRow(`greeting-${reason}`, greetingLine(err, reason, allowanceSpentLine)) : null;
      put((s) => ({
        ...(row ? { messages: { ...s.messages, [characterId]: withStandingRow(s.messages[characterId] ?? [], row) } } : {}),
        ...typing(false)(s),
      }));
    }
  };

  return {
  messages: {},
  awaiting: {},
  loaded: {},
  loading: {},
  hasOlder: {},
  loadingOlder: {},
  previews: {},

  loadPreviews: async () => {
    const put = setIn(scopeEpoch);
    try {
      const previews = await sei.chatPreviews?.();
      if (previews) put({ previews });
    } catch {
      /* roster falls back to transcript-derived lines only */
    }
  },

  load: async (characterId) => {
    const put = setIn(scopeEpoch);
    if (get().loaded[characterId]) {
      const failedAt = greetingOwed[characterId];
      if (failedAt !== undefined && !get().loading[characterId]) {
        if (Date.now() - failedAt >= REOPEN_GAP_MS) await greet(characterId);
        return;
      }
      // The guided first moment rides the greeting of the FIRST load. A chat
      // already loaded this app session (and not mid-fetch, where the first
      // load still owns it) will not greet again, so settle an armed moment as
      // a silent fallback instead of leaving it pending all session.
      const fm = useFirstMomentStore.getState();
      if (!get().loading[characterId] && fm.characterId === characterId && fm.status === 'armed') {
        fm.greetingResult(characterId, false, 'already_loaded');
      }
      return;
    }
    // Mark loaded up front so a re-entry while the fetch is in flight doesn't
    // double-fire; on failure we reset it so a later open can retry. `loading`
    // flips on synchronously alongside it — it drives the wireframe skeleton and
    // is cleared the moment the history lands (before the greeting turn, which
    // the typing indicator covers via `awaiting`).
    put((s) => ({
      loaded: { ...s.loaded, [characterId]: true },
      loading: { ...s.loading, [characterId]: true },
    }));
    try {
      const history = await sei.chatHistory(characterId);
      // Merge, don't replace: a chat:message push (e.g. the "You and X called
      // for …" call-record row written on hang-up) can land in the store DURING
      // this async read. Overwriting messages[id] with the disk snapshot used to
      // clobber it — so a just-ended call left no visible trace in the GUI.
      // Keep any already-stored rows the disk history doesn't yet include.
      put((s) => {
        const existing = s.messages[characterId] ?? [];
        const seenIds = new Set(history.map((m) => m.id));
        const extras = withoutSavedLines(existing.filter((m) => !seenIds.has(m.id)), history);
        return {
          messages: { ...s.messages, [characterId]: extras.length ? [...history, ...extras] : history },
          loading: { ...s.loading, [characterId]: false },
          // A full page means the disk may hold older rows above it.
          hasOlder: { ...s.hasOlder, [characterId]: history.length >= CHAT_HISTORY_PAGE },
        };
      });
      // First-meeting greeting: on an empty transcript, tell main the chat was
      // opened. Main decides eligibility (unique companion, never chatted) and
      // returns any greeting replies to append — the renderer never decides
      // policy, so calling on every empty open is fine (main no-ops otherwise).
      const firstMoment = useFirstMomentStore.getState();
      if (!nothingSaid(history)) {
        // The guided first moment (260926) rides the first-meeting greeting,
        // which needs an empty transcript. Anything already here means no
        // greeting, so no card: settle it as a silent fallback.
        firstMoment.greetingResult(characterId, false, 'history');
      }
      if (nothingSaid(history)) {
        await greet(characterId);
      }
    } catch {
      put((s) => ({
        loaded: { ...s.loaded, [characterId]: false },
        loading: { ...s.loading, [characterId]: false },
      }));
    }
  },

  retryGreeting: async (characterId, opts) => {
    if (opts?.onReturn) {
      const failedAt = greetingOwed[characterId];
      const last = (get().messages[characterId] ?? []).at(-1);
      const reason = last ? greetingRowReason(last.id) : null;
      if (failedAt === undefined || Date.now() - failedAt < RETURN_GAP_MS || !reason || !greetingFixedOutside(reason)) return;
    }
    await greet(characterId);
  },

  loadOlder: async (characterId) => {
    const put = setIn(scopeEpoch);
    const s = get();
    if (!s.hasOlder[characterId] || s.loadingOlder[characterId]) return;
    // Cursor: the oldest loaded row. It came from a disk read (load/loadOlder),
    // so its id exists in the JSONL; optimistic local- rows only ever append.
    const oldest = (s.messages[characterId] ?? [])[0];
    if (!oldest || !sei.chatHistoryBefore) return;
    put((st) => ({ loadingOlder: { ...st.loadingOlder, [characterId]: true } }));
    try {
      const page = await sei.chatHistoryBefore(characterId, oldest.id);
      put((st) => {
        const cur = st.messages[characterId] ?? [];
        const seen = new Set(cur.map((m) => m.id));
        const fresh = page.filter((m) => !seen.has(m.id));
        return {
          messages: fresh.length
            ? { ...st.messages, [characterId]: [...fresh, ...cur] }
            : st.messages,
          // A short page means the top of the transcript was reached.
          hasOlder: { ...st.hasOlder, [characterId]: page.length >= CHAT_HISTORY_PAGE },
          loadingOlder: { ...st.loadingOlder, [characterId]: false },
        };
      });
    } catch {
      // Keep hasOlder as-is so a later scroll can retry.
      put((st) => ({ loadingOlder: { ...st.loadingOlder, [characterId]: false } }));
    }
  },

  send: async (characterId, text, replyTo, voicePeers, opts) => {
    const epoch = scopeEpoch;
    const put = setIn(epoch);
    // #9 — claim this character's latest-send slot. A follow-up send bumps this,
    // interrupts the in-flight LLM call (main aborts it), and takes over state.
    const token = (sendSeq[characterId] ?? 0) + 1;
    sendSeq[characterId] = token;
    const isCurrent = (): boolean => epoch === scopeEpoch && sendSeq[characterId] === token;

    // The guided first moment: a player who types instead of clicking has
    // answered it. Retire the card (counted as 'typed'); typed before the card
    // was up, the moment is settled so it never lands under their message.
    const fm = useFirstMomentStore.getState();
    if (fm.characterId === characterId) {
      const input = opts?.spoken ? 'spoken' : 'typed';
      if (fm.status === 'ready') fm.act('typed', input);
      else if (fm.status === 'armed' || fm.status === 'greeting') fm.greetingResult(characterId, false, 'typed_first', input);
    }
    // T862: the player spoke first, so no greeting is owed any more.
    delete greetingOwed[characterId];

    // T630: whatever was being read aloud is stale once she answers.
    notifyChatUserSend(characterId);
    const attachments = opts?.attachments?.length ? opts.attachments : undefined;
    const inCallEarly = isVoiceCallActive(characterId);
    // A message TYPED to a companion who is on the live call still has to reach
    // the voice director: it mirrors the text to the other companions and
    // captures the reply so their reactions chain, same as a mic utterance.
    // The director's own sends pass voicePeers, so this only fires for surfaces
    // that bypass it. Must run BEFORE chatSend below — streamed reply lines
    // start arriving while the send is still in flight.
    if (inCallEarly && !(voicePeers && voicePeers.length)) notifyPlayerText(characterId, text, opts?.typed === true);
    // A typed mid-call send reaches here WITHOUT voicePeers (the composer knows
    // nothing about the call); the reply must still be framed as a group turn —
    // the other companions on the call — or the model answers with solo-call
    // framing. Director sends pass their own voicePeers, which win.
    const effectivePeers =
      voicePeers && voicePeers.length ? voicePeers : inCallEarly ? voiceCallPeers(characterId) : [];
    const typed = opts?.typed === true;
    // 261124 Backseat: a line TYPED to the companion who is watching the
    // player's screen goes to the Backseat loop, like a spoken one does
    // (useVoiceStore routes the mic utterance there). Sent through chat it was
    // answered by a turn that could not see the screen while the Backseat loop
    // kept talking beside it. Main persists the row under this bubble's id
    // (BackseatTick.lineId), so its push dedupes. A quoted reply keeps the
    // chat path (a tick carries no quote), and so does a line the capture
    // could not send (below).
    const backseat =
      typed && !replyTo && inCallEarly && useBackseatStore.getState().sharingFor === characterId
        ? backseatCapture()
        : null;
    const userMsg: ChatMessage = {
      id: backseat ? crypto.randomUUID() : `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      role: 'user',
      text,
      ts: Date.now(),
      ...(replyTo ? { replyTo } : {}),
      // Mirror main's persisted flags: a spoken call line's bubble is hidden,
      // a typed one stays (ChatMessage.typed). Only this, the player's own
      // row, is ever stamped `typed`: her reply is spoken and stays hidden.
      ...(inCallEarly ? { voice: true } : {}),
      ...(inCallEarly && typed ? { typed: true } : {}),
      // T630: the bubble shows thumbnails / file chips at once (no payload).
      ...(attachments ? { attachments: attachments.map(refOf) } : {}),
    };
    // "Realistic typing" (Appearance & feel): when ON, hold the typing indicator
    // back until the companion has "read" your message (task 2), then keep it up
    // for a length-scaled stretch before each reply bubble (task 1). When OFF,
    // the indicator shows instantly and follow-up bubbles use the fixed gap.
    // Voice calls (260705): during a call the reply is heard, not read — the
    // typing theater (reading pause, per-bubble typing delay) would just delay
    // the audio, so pacing is disabled for the call's character.
    const inCall = inCallEarly;
    const realism = !inCall && useUiStore.getState().realisticTyping;
    put((s) => ({
      messages: appendMessage(s.messages, characterId, userMsg),
      // On a call the reply is spoken and hidden (even to a typed line), so a
      // typing indicator would point at bubbles that never appear — keep it off.
      awaiting: { ...s.awaiting, [characterId]: !realism && !inCall },
    }));
    if (backseat) {
      const sent = await backseat.sendUserTick(text, undefined, userMsg.id).catch(() => false);
      // The answer arrives over the chat:message push, like any Backseat line.
      if (sent) return { replies: [], routed: true };
      if (!isCurrent()) return null;
      // Not sent (the share just ended, or no frame yet): the chat turn below
      // answers instead. Main persists its own copy of the line there.
    }
    // sei#62: hold the typing indicator over lines main pushes mid-turn (see
    // turnHold). Released the moment main answers, before the reveal below.
    if (!inCall) turnHold[characterId] = token;
    sending[characterId] = (sending[characterId] ?? 0) + 1;
    sentAt[characterId] = Date.now();
    const releaseHold = (): void => {
      sending[characterId] = Math.max(0, (sending[characterId] ?? 1) - 1);
      if (turnHold[characterId] === token) delete turnHold[characterId];
    };
    // Kick the reply off NOW so model generation overlaps the reading pause.
    const replyPromise = sei.chatSend({
      characterId,
      text,
      replyTo,
      ...(effectivePeers.length ? { voicePeers: effectivePeers } : {}),
      ...(opts?.interrupted ? { interrupted: opts.interrupted } : {}),
      ...(opts?.order ? { order: opts.order } : {}),
      ...(typed ? { typed: true } : {}),
      ...(attachments ? { attachments } : {}),
    });
    void replyPromise.then(releaseHold, releaseHold);
    try {
      if (realism) {
        // Task 2 — "reading" pause before the companion starts typing, scaled to
        // how long YOUR message takes to read (fast-reader speed).
        await delay(readingDelayMs(text));
        // Superseded during the pause — the follow-up owns state now. Swallow the
        // in-flight reply's (possibly aborted) rejection so it isn't unhandled.
        if (!isCurrent()) {
          void replyPromise.catch(() => {});
          return null;
        }
        put((s) => ({ awaiting: { ...s.awaiting, [characterId]: true } }));
      }
      const result = await replyPromise;
      // A newer send superseded us mid-flight — it owns the reply + awaiting now.
      if (!isCurrent()) return result;
      delete ownKeyStreak[characterId];
      // 261207 (T643a): refused on cloud, the persona is flagged. Main stored
      // nothing and pushed the popup; take back the optimistic bubble.
      if (result.blocked) {
        put((s) => ({
          messages: { ...s.messages, [characterId]: (s.messages[characterId] ?? []).filter((m) => m.id !== userMsg.id) },
          awaiting: { ...s.awaiting, [characterId]: false },
        }));
        return result;
      }
      // Task 4 — routed into a live game session: the reply comes back async over
      // the chat:message push, so keep the typing indicator up and let the push
      // handler append + clear it. Safety-clear after a timeout if nothing lands.
      if (result.routed) {
        // Main stamped last_chatted when it routed the message; refresh the
        // character so Home presence flips off "New" without a reload.
        void useDataStore.getState().refreshCharacter(characterId);
        window.setTimeout(() => {
          if (isCurrent()) {
            put((s) => ({ awaiting: { ...s.awaiting, [characterId]: false } }));
          }
        }, ROUTED_AWAIT_TIMEOUT_MS);
        return result;
      }
      // Reveal a multi-message reply one bubble at a time (task 8): keep the
      // typing indicator up before each bubble, then append it, so a split reply
      // reads as sent-as-typed rather than a wall of text landing at once.
      // Realism ON → the pre-bubble wait is proportional to that bubble's length
      // (task 1, fast-typist speed); OFF → the first bubble is instant and
      // follow-ups use the fixed gap. `awaiting` stays true between chunks.
      // Voice streaming (260706): main already streamed each sentence live over
      // the chat:message push (appended + spoken by onChatMessage as it arrived),
      // so DON'T reveal or speak result.replies again — that would double every
      // line. The reveal loop below is only for the classic blocking path.
      const replies = result.streamed ? [] : result.replies;
      for (let i = 0; i < replies.length; i++) {
        const waitMs = inCall ? 0 : realism ? typingDelayMs(replies[i].text) : i > 0 ? REPLY_GAP_MS : 0;
        if (waitMs > 0) {
          put((s) => ({ awaiting: { ...s.awaiting, [characterId]: true } }));
          await delay(waitMs);
          if (!isCurrent()) return result;
        }
        put((s) => ({
          messages: { ...s.messages, [characterId]: [...withoutWaitingRows(s.messages[characterId]), replies[i]] },
          awaiting: { ...s.awaiting, [characterId]: !inCall && i < replies.length - 1 },
        }));
        // Voice calls (260705): speak each reply bubble as it lands. The TTS
        // queue serializes clips, so multi-bubble replies stay in order.
        // Gated on main's generation-time voice stamp (260725), same contract
        // as the push path above: a reply generated off-call must not play
        // just because a call opened while it was in flight.
        // Place the line inside its own reply: `prev` is the sibling just
        // spoken, `more` says another follows. Conditioning never crosses a
        // reply boundary (main/voice/tts.ts ttsContextFor).
        const lineCtx = {
          prev: i > 0 ? replies[i - 1].text : undefined,
          more: i < replies.length - 1,
        };
        if (replies[i].voice === true) notifyCompanionText(characterId, replies[i].text, lineCtx);
        // T630: "Read replies aloud" (off by default) speaks a text reply as
        // its bubble lands; the broadcast drops it unless that chat is open.
        else offerChatLine(characterId, replies[i], lineCtx);
      }
      // sei#62: every line of this turn was pushed early (or there was none):
      // nothing above cleared the indicator the hold kept up.
      if (!replies.length && !inCall) {
        put((s) => ({ awaiting: { ...s.awaiting, [characterId]: (pushPending[characterId] ?? 0) > 0 } }));
      }
      // Voice calls (260705): the companion called end_call() this turn. Its
      // goodbye replies are already queued for TTS above; the voice store ends
      // the call once they finish playing.
      if (result.endCall) requestRemoteEndCall(characterId, sentAt[characterId]);
      // #6 — main stamped last_chatted on this successful reply; refresh the
      // character so the Home grid + IconRail re-sort by last interaction.
      void useDataStore.getState().refreshCharacter(characterId);
      return result;
    } catch (err) {
      // Superseded turn: a newer send is now driving; leave its state alone.
      if (!isCurrent()) return null;
      // Deliberate interrupt (main aborted this turn): don't show the "sorry"
      // fallback; the follow-up send keeps `awaiting` true for its own reply.
      if (isChatAbort(err)) {
        put((s) => ({ awaiting: { ...s.awaiting, [characterId]: false } }));
        return null;
      }
      // 260725: on a live voice call the director owns a failed turn — it
      // retries the same utterance while the call shows "Reconnecting…", so
      // the apology bubble below (which is never spoken) would only clutter
      // the transcript. Local no-key failures stay on the chat surface: a
      // retry cannot conjure a missing API key. Neither do model timeouts
      // (260926): the local deadline is 120s, so a retry is two more silent
      // minutes on the same model.
      // T823: nor does anything a retry cannot change about the player's own
      // key, or about spent playtime: the reason becomes the call's status
      // line and the standing row in the thread.
      const named = namedOwnKeyReason(characterId, err);
      const spent = isAllowanceSpent(err);
      if (named || spent) {
        const line = chatFailureLine(err);
        // Until she next speaks: then the call works again.
        notifyCallNotice(characterId, line, { untilSpoken: true });
        const row = failureRow(named ? `ownkey-${named}` : 'allowance', line);
        put((s) => ({
          messages: { ...s.messages, [characterId]: withStandingRow(s.messages[characterId] ?? [], row) },
          awaiting: { ...s.awaiting, [characterId]: false },
        }));
        return null;
      }
      if (ownKeyFailureOf(err)?.reason !== 'timeout' && !isChatgptPlanError(err) && notifyTurnFailed(characterId)) {
        put((s) => ({ awaiting: { ...s.awaiting, [characterId]: false } }));
        return null;
      }
      // Real failure — never strand the typing indicator: surface an apologetic
      // companion line and clear `awaiting` so the composer stays usable.
      // 260703: the local-mode/no-key failure gets specific, actionable copy —
      // this state is deliberate (local mode never silently uses the cloud) and
      // the fix is in Settings, so "try again in a moment" would be a lie.
      // A latched ChatGPT rejection: retyping cannot lift it, so bring back
      // the dialog that can (re-sign-in, or Try again).
      const latched = /CHATGPT_(AUTH_REJECTED|REQUEST_REJECTED)/.exec(String((err as { message?: string })?.message ?? err));
      if (latched) useChatgptStore.getState().openBlockDialog(`CHATGPT_${latched[1]}`);
      const fallback: ChatMessage = {
        id: `local-err-${Date.now()}`,
        role: 'companion',
        text: chatFailureLine(err, false),
        ts: Date.now(),
      };
      // 270101 (T912): typed on a call, where the thread may not be on screen.
      if (opts?.typed && isVoiceCallActive(characterId)) notifyCallNotice(characterId, fallback.text, { untilSpoken: true });
      put((s) => ({
        messages: { ...s.messages, [characterId]: [...withoutWaitingRows(s.messages[characterId]), fallback] },
        awaiting: { ...s.awaiting, [characterId]: false },
      }));
      return null;
    } finally {
      if (isCurrent()) notifyTurnOver(characterId);
    }
  },

  evictLocal: (characterId) => {
    delete greetingOwed[characterId];
    set((s) => ({
      messages: { ...s.messages, [characterId]: [] },
      awaiting: { ...s.awaiting, [characterId]: false },
      loaded: { ...s.loaded, [characterId]: false },
      hasOlder: { ...s.hasOlder, [characterId]: false },
      loadingOlder: { ...s.loadingOlder, [characterId]: false },
    }));
  },

  resetForScope: () => {
    scopeEpoch += 1;
    for (const k of Object.keys(sendSeq)) delete sendSeq[k];
    for (const k of Object.keys(pushQueue)) delete pushQueue[k];
    for (const k of Object.keys(pushPending)) delete pushPending[k];
    for (const k of Object.keys(turnHold)) delete turnHold[k];
    for (const k of Object.keys(sending)) delete sending[k];
    for (const k of Object.keys(ownKeyStreak)) delete ownKeyStreak[k];
    for (const k of Object.keys(greetingOwed)) delete greetingOwed[k];
    for (const k of Object.keys(greetingRun)) delete greetingRun[k];
    set({
      messages: {},
      awaiting: {},
      loaded: {},
      loading: {},
      hasOlder: {},
      loadingOlder: {},
      previews: {},
    });
  },
  };
});

// Dev-only (Vite HMR): drop the stale instance's chat:message listener before
// the re-executed module registers the fresh one. Production never runs this.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    offChatMessage?.();
    offChatMessage = null;
  });
}

/**
 * Roster last-line for a character: the tail of the live transcript when any
 * messages are in memory, else the bulk-fetched preview. Skips `voice` rows
 * (in-call caption lines hidden from the chat view) and legacy event-less
 * `system` rows, so the preview never surfaces a message the opened transcript
 * does not show. System rows WITH an event ("You and X called/played for Y")
 * DO surface (260709) — a finished call or play session is the latest
 * activity, and hiding it left the card stuck on an older chat line.
 */
export function chatPreviewFor(s: ChatState, characterId: string): ChatPreview | null {
  const list = s.messages[characterId];
  if (list && list.length > 0) {
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (chatRowHidden(m) || greetingRowReason(m.id) !== null) continue;
      if (m.role === 'system' && m.event === undefined) continue;
      // T630: an attachment-only message previews as its first file's name.
      const text = !m.text.trim() && m.attachments?.length ? m.attachments[0].name : m.text;
      return { role: m.role, text, ts: m.ts };
    }
    return null;
  }
  // The bulk preview (main-side readLast) already skips voice rows and legacy
  // event-less system rows, so no further filter is needed here.
  return s.previews[characterId] ?? null;
}
