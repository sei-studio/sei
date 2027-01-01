/**
 * Renderer caches that belong to ONE account (260926).
 *
 * Main re-points every per-profile store on app:scope-changed (sign-in,
 * sign-out, account switch), but the renderer keeps what it already read in
 * memory. The bundled defaults (Sui, Lyra, ...) have the same UUID in every
 * profile, so a cache keyed by character id showed the next account the
 * previous account's data: most seriously the chat transcript, straight from
 * useChatStore without a disk read. App.tsx calls this FIRST in its
 * scope-changed handler, before it reloads config and characters.
 *
 * Cleared here: chat transcripts + previews + in-flight reveals, imported
 * avatar manifests, unsent feedback drafts, unsaved profile edits, the dev console's bot log (bot
 * lines quote the conversation), the recently-deleted id set, a pending
 * guided first moment, and the Home "up next" cards. Stores that already
 * re-seed on scope or auth change (characters, library state, credits, cloud
 * ids) are not repeated here.
 *
 * Live surfaces (260926): endLiveSurfaces() drops the renderer's half of every
 * per-account session (the voice call, screen capture, the chess and Draw!
 * mirrors) and leaves any screen that belongs to one. Main ends the sessions
 * themselves, writes their rows into the outgoing account, and then pushes
 * app:scope-ending, which runs this at once (handleScopeEnding);
 * resetAccountScopedState runs it again only when scope-ending never came.
 */
import { useChatStore } from './stores/useChatStore';
import { useAvatarStore } from './stores/useAvatarStore';
import { useDataStore } from './stores/useDataStore';
import { useFirstMomentStore } from './stores/useFirstMomentStore';
import { useHomeNextStepStore } from './stores/useHomeNextStepStore';
import { useChatgptStore } from './stores/useChatgptStore';
import { useSeilinkStore } from './stores/useSeilinkStore';
import { useUsageStore } from './stores/useUsageStore';
import { clearAllFeedbackDrafts } from './feedbackDraft';
import { clearAllEditDrafts } from './profileEditDrafts';
import { useVoiceStore } from './stores/useVoiceStore';
import { useBackseatStore } from './stores/useBackseatStore';
import { useChessStore } from './stores/useChessStore';
import { useDrawStore } from './stores/useDrawStore';
import { useConnect4Store } from './stores/useConnect4Store';
import { useBattleshipStore } from './stores/useBattleshipStore';
import { useUiStore, type View } from './stores/useUiStore';
import { isIslandOn, useIslandStore } from './stores/useIslandStore';

/** Screens that show one character's live or private surface. */
const ACCOUNT_SURFACE_VIEWS: ReadonlySet<View['kind']> = new Set<View['kind']>([
  'chat',
  'voice-call',
  'draw',
  'character',
  'unique-reveal',
  // T845: the player's own figure and name.
  'look',
  // T904: whom to play with.
  'arcade',
  'portal',
  'quests',
]);

/**
 * End the renderer's half of every live per-account surface (260926) and
 * return to Home from any screen that belongs to one. Never calls main to
 * end anything: main already did, before it told us.
 */
export function endLiveSurfaces(): void {
  // 261119: first, so the profile editors the Home navigation below unmounts
  // neither save on the way out nor keep their drafts (lib/profileEditDrafts).
  clearAllEditDrafts();
  // Capture first, the call second: the same order as the hang-up button.
  try { useBackseatStore.getState().resetForScope(); } catch { /* keep going */ }
  try {
    const voice = useVoiceStore.getState();
    // endCall is the single call teardown (mic, TTS queue, timers, overlay).
    // Its hang-up reports reach main after main closed these calls itself,
    // and main drops them (voice/callState consumeClosedByMain).
    if (voice.participants.length > 0 || voice.status !== 'idle') voice.endCall('scope_reset');
  } catch { /* keep going */ }
  try { useChessStore.getState().resetForScope(); } catch { /* keep going */ }
  try { useDrawStore.getState().resetForScope(); } catch { /* keep going */ }
  try { useConnect4Store.getState().resetForScope(); } catch { /* keep going */ }
  try { useBattleshipStore.getState().resetForScope(); } catch { /* keep going */ }
  try {
    const ui = useUiStore.getState();
    ui.setGameFullscreen(false);
    // T845: a quick chat or picker in the town names the old account's people.
    useIslandStore.getState().resetForScope();
    // navigate() also closes any open modal. Elsewhere, only a modal about
    // one of the old account's characters (games picker, share-screen, ...)
    // goes; an auth or terms modal the sign-in itself raised stays.
    if (ACCOUNT_SURFACE_VIEWS.has(ui.view.kind)) ui.navigate({ kind: 'home' });
    else if (ui.modal && 'characterId' in ui.modal) ui.closeModal();
  } catch { /* keep going */ }
}

/** Set by app:scope-ending, cleared by the scope-changed reset that follows. */
let liveSurfacesEnded = false;

/** Screens the boot, sign-in and first-run flows own; never closed from here. */
const PRE_APP_VIEWS: ReadonlySet<View['kind']> = new Set<View['kind']>([
  'loading',
  'onboard',
  'skin-setup',
  'sui-prefs',
  'sui-meet',
]);

/**
 * T845: on the island every open screen is a panel, and an account switch
 * closes it, Settings and Playtime included. Runs at scope-changed and not at
 * scope-ending: the sign-in dialog that caused the switch may live in that
 * screen and still be finishing. The classic home keeps the screen, as before.
 */
function closeIslandPanel(): void {
  if (!isIslandOn()) return;
  const ui = useUiStore.getState();
  if (PRE_APP_VIEWS.has(ui.view.kind)) return;
  const { modal } = ui;
  ui.setHomeTab('home');
  if (ui.view.kind !== 'home') ui.navigate({ kind: 'home' });
  // navigate() drops the modal slot; one the sign-in itself raised stays.
  if (modal && !('characterId' in modal)) ui.openModal(modal);
  useIslandStore.getState().resetForScope();
}

/** The app:scope-ending handler: main has ended its sessions; drop ours. */
export function handleScopeEnding(): void {
  liveSurfacesEnded = true;
  endLiveSurfaces();
}

export function resetAccountScopedState(): void {
  // The live surfaces went down at app:scope-ending, which main always sends
  // before app:scope-changed. Main refuses session starts from its first
  // step until it has sent scope-changed, then allows them in the new
  // account; a start the player makes in that gap is answered after this
  // handler would run, so ending the surfaces a second time here would drop
  // the new account's session from the UI and leave it running in main. The
  // second pass is kept only for a switch whose scope-ending never arrived.
  if (!liveSurfacesEnded) endLiveSurfaces();
  liveSurfacesEnded = false;
  closeIslandPanel();
  useChatStore.getState().resetForScope();
  useAvatarStore.getState().reset();
  useDataStore.getState().clearLogs();
  // Ids the previous account deleted: they hide cloud placeholders by id, and
  // a default deleted by one account must not vanish for the next.
  useDataStore.setState({ recentlyDeletedIds: new Set<string>() });
  clearAllFeedbackDrafts();
  // 261119: unsaved profile edits (persona drafts) name the old account's companions.
  clearAllEditDrafts();
  // A pending guided first moment belongs to the account that armed it.
  useFirstMomentStore.getState().reset();
  // 261013 (T119): the Home "up next" cards are read from this account's memory.
  useHomeNextStepStore.getState().reset();
  // 261017 (issue #46): the ChatGPT-plan accounts file lives in the profile.
  useChatgptStore.getState().reset();
  // 261105 (T337): an open move-in sheet, room editor or first-link intro names a companion of the old account.
  useSeilinkStore.setState({ flow: null, intro: null, moveBusy: false });
  // 261110: Playtime's usage summary is read from this profile's ledger.
  useUsageStore.getState().reset();
}
