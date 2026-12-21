/**
 * 261017 (issue #46): the app's ChatGPT-plan session singleton, wired to
 * Electron (safeStorage vault, system browser, loopback listener) and to the
 * renderer status push. Everything outside src/main/chatgptPlan imports from
 * here, never session.ts directly.
 */
import { BrowserWindow, shell } from 'electron';
import { startCallbackListener } from './loopback';
import { chatgptPausedProps, createChatgptSession, type ChatgptPauseEvent, type ChatgptSession } from './session';
import { electronVault, getChatgptHostId } from './store';
import type { ChatgptStatus } from '../../shared/chatgptPlan';

export type { AccessToken, ChatgptSession } from './session';

/** Renderer push channel for status changes. */
export const CHATGPT_STATUS_CHANNEL = 'chatgpt:status-changed';

let session: ChatgptSession | null = null;

export function chatgptSession(): ChatgptSession {
  if (!session) {
    session = createChatgptSession({
      vault: electronVault,
      hostId: getChatgptHostId,
      fetchImpl: (...args) => globalThis.fetch(...args),
      openExternal: (url) => shell.openExternal(url),
      startListener: (state) => startCallbackListener(state),
      log: (line) => console.log(line),
      onPause: (e) => void capturePaused(e),
    });
    session.onStatus((s: ChatgptStatus) => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send(CHATGPT_STATUS_CHANNEL, s);
      }
    });
  }
  return session;
}

/** Test seam: replace the singleton (null restores lazy creation). */
export function _setChatgptSessionForTests(s: ChatgptSession | null): void {
  session = s;
}

/**
 * `chatgpt_plan_paused` (261221, T753): plan use paused on a usage limit or
 * latched a block (sign-in rejected, request rejected, not eligible). Shape
 * only: kind, OpenAI's error code token, HTTP status, phase, and how many
 * plan replies this device sent today / this week (the local usage ledger;
 * OpenAI shares no limit numbers with Sei).
 */
async function capturePaused(e: ChatgptPauseEvent): Promise<void> {
  try {
    const props: Record<string, unknown> = { ...chatgptPausedProps(e) };
    try {
      const { readUsageSummary } = await import('../usage/llmUsageLedger');
      const u = await readUsageSummary();
      props.replies_today = u.days[u.days.length - 1]?.chatgptReplies ?? 0;
      props.replies_week = u.chatgptRepliesWeek;
    } catch {
      /* the counts are optional */
    }
    const { loadAnalytics } = await import('../lazyAnalytics');
    (await loadAnalytics()).capture('chatgpt_plan_paused', props);
  } catch {
    /* analytics only */
  }
}
