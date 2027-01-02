/**
 * gameLaunch — the ONE cross-launch gate for every game entry point (260721).
 *
 * Launching a game while ANOTHER game is active for the same companion must
 * always go through the same confirm popup ("X is still running. End it and
 * start Y?"), whether the launch comes from the games picker tile or from a
 * surface's own Launch/Start button. This module owns:
 *
 *   - activeGameFor()      which game (chess / Minecraft) is live for a
 *                          character, mirroring the IconRail activity-badge
 *                          definition;
 *   - endActiveGame()      each game's normal end path (chess writes its
 *                          unfinished history row via the store's end());
 *   - openGame()           the picker's open-a-surface routing (navigate to
 *                          chat + mount the right panel), clearing the other
 *                          surface's stale open-intent so the aside swaps;
 *   - requestGameLaunch()  the gate: runs the launch directly when nothing
 *                          else is active, otherwise parks the launch thunk
 *                          and opens the cross-launch confirm modal
 *                          (CrossLaunchConfirmModal calls back into
 *                          confirmCrossLaunch / cancelCrossLaunch).
 *
 * The pending launch is a module-level thunk (not modal payload) so the
 * useUiStore Modal union stays plain data.
 */

import { useUiStore } from './stores/useUiStore';
import { useDataStore } from './stores/useDataStore';
import { useChessStore } from './stores/useChessStore';
import { useConnect4Store } from './stores/useConnect4Store';
import { useBattleshipStore } from './stores/useBattleshipStore';
import { useDrawStore } from './stores/useDrawStore';
import { useBackseatStore } from './stores/useBackseatStore';
import { useMcDashboardStore } from './stores/useMcDashboardStore';
import { useWizardStore } from './stores/useWizardStore';
import { attemptSummon } from './summonFlow';
import { sei } from './ipcClient';
import { t } from './i18n';
import { GAME_CATALOG } from '@shared/games';
import { isBackseatGameId } from '@shared/backseatGames';
import type { GameId } from '@shared/gameIpc';

/** The launchable games (the picker's coming-soon tiles are never active).
 *  Game adapters (M0, 260908): + the two bot-backed games. */
export type LaunchGameId = 'chess' | 'minecraft' | 'draw' | 'backseat' | 'stardew' | 'dontstarve' | 'CONNECT4' | 'BATTLESHIP';

/** The bot-backed ("summon") games: one utilityProcess bot per character. */
export const BOT_GAME_IDS: readonly GameId[] = ['minecraft', 'stardew', 'dontstarve'];

export function isBotGame(id: string | null | undefined): id is GameId {
  return typeof id === 'string' && (BOT_GAME_IDS as readonly string[]).includes(id);
}

/** Our own games, played inside Sei: each has its surface in openGame. */
const OWN_GAME_IDS: readonly string[] = ['chess', 'draw', 'CONNECT4', 'BATTLESHIP'] satisfies LaunchGameId[];

/** Proper name of a bot-backed game for confirm copy and labels. */
export function botGameName(game: GameId): string {
  // Minecraft keeps its own i18n key; the others take the catalog name (a
  // proper noun, not translated).
  if (game === 'minecraft') return t('Minecraft');
  return GAME_CATALOG.find((g) => g.id === game)?.name ?? game;
}

export interface ActiveGameInfo {
  id: LaunchGameId;
  /** User-facing name for the confirm copy ("Chess", "Minecraft"). */
  name: string;
}

/**
 * Which game is currently ACTIVE for this character, if any. Matches the
 * IconRail badge semantics: a not-ended chess game (preparing or active) or a
 * live/connecting Minecraft summon. Open panels without a session (chess
 * launch card) do not count.
 */
export function activeGameFor(characterId: string): ActiveGameInfo | null {
  const chess = useChessStore.getState().games[characterId];
  if (chess && chess.status !== 'ended') return { id: 'chess', name: t('Chess') };
  const draw = useDrawStore.getState().games[characterId];
  // A game sitting on the setup screen is not yet active; the gallery is over.
  if (draw && draw.phase !== 'gallery' && draw.phase !== 'setup') {
    return { id: 'draw', name: t('Draw!') };
  }
  const connect4 = useConnect4Store.getState().games[characterId];
  if (connect4 && connect4.status !== 'ended') return { id: 'CONNECT4', name: t('Four in a Row') };
  const bn = useBattleshipStore.getState().games[characterId];
  if (bn && bn.status !== 'ended') return { id: 'BATTLESHIP', name: t('Fleet Battle') };
  // A screen share is not launched from the picker any more (260803: it is a
  // call control), but it still counts as active here, because the gate's real
  // job is the one exclusion that is physical: a companion cannot be watching
  // your screen and standing in your Minecraft world at the same time.
  if (useBackseatStore.getState().active[characterId]) {
    return { id: 'backseat', name: t('Screen share') };
  }
  const summon = useDataStore.getState().summons[characterId];
  if (summon?.kind === 'online' || summon?.kind === 'connecting') {
    // Game adapters (M0): a live/connecting bot session in WHICHEVER game
    // (BotStatus.game; absent = an older main = Minecraft).
    const game: GameId = summon.game ?? 'minecraft';
    return { id: game, name: botGameName(game) };
  }
  return null;
}

/**
 * End a game through its normal end path, so side effects (chess's
 * unfinished-game history row, the bot stop) all still happen.
 */
export async function endActiveGame(characterId: string, id: LaunchGameId): Promise<void> {
  if (id === 'chess') {
    await useChessStore.getState().end(characterId);
    return;
  }
  if (id === 'draw') {
    await useDrawStore.getState().end(characterId);
    return;
  }
  if (id === 'CONNECT4') {
    await useConnect4Store.getState().end(characterId);
    return;
  }
  if (id === 'BATTLESHIP') {
    await useBattleshipStore.getState().end(characterId);
    return;
  }
  if (id === 'backseat') {
    await useBackseatStore.getState().end(characterId);
    return;
  }
  // Any bot-backed game (Minecraft, Stardew, Don't Starve): same
  // instant-disconnect path the chat panel uses.
  useDataStore.getState().setStatus({ kind: 'idle', characterId });
  useMcDashboardStore.getState().setLaunch(characterId, false);
  try {
    await sei.stop(characterId);
  } catch {
    /* already stopped */
  }
}

/**
 * First-open Minecraft skin setup (260725). Game setup happens when a game is
 * FIRST opened, not during onboarding (the post-onboarding activity picker +
 * skin-setup page were removed). The first time this account opens the
 * Minecraft surface having never run skin setup, open the setup wizard over
 * the launch panel — the welcome step carries "Set up later", so it informs
 * rather than blocks, and it stays re-runnable from Settings. Gated by the
 * same profile-scoped wizardPromptShown flag the old first-summon nudge used,
 * so it shows at most once per account (users already nudged before this
 * change are not re-prompted).
 */
async function maybeOfferSkinSetup(): Promise<void> {
  try {
    const { shown } = await sei.wizardPromptShown('get');
    if (shown) return;
    const wiz = await sei.getWizardState();
    if (wiz.hasRunOnce) return;
    await sei.wizardPromptShown('set');
    useWizardStore.getState().openWizard(false);
  } catch {
    // Best-effort — never let setup bookkeeping block opening the game.
  }
}

/**
 * Drop every board-game panel that holds no live game (a launch card, or a
 * finished game's result screen), except `keep`'s. ChatScreen shows chess,
 * Four in a Row and Fleet Battle ahead of the other surfaces, so a stale one
 * left open hides whatever the player just picked. A live game is never
 * touched: the cross-launch confirm ends it first.
 */
export function dropIdleBoardPanels(characterId: string, keep?: LaunchGameId): void {
  if (keep !== 'chess') {
    const chess = useChessStore.getState();
    const g = chess.games[characterId];
    if (!g || g.status === 'ended') void chess.end(characterId);
  }
  if (keep !== 'CONNECT4') {
    const c4 = useConnect4Store.getState();
    const g = c4.games[characterId];
    if ((g || c4.panelIntent[characterId]) && (!g || g.status === 'ended')) void c4.end(characterId);
  }
  if (keep !== 'BATTLESHIP') {
    const bs = useBattleshipStore.getState();
    const g = bs.games[characterId];
    if ((g || bs.panelIntent[characterId]) && (!g || g.status === 'ended')) void bs.end(characterId);
  }
}

/**
 * Open a game's surface in the chat game area (the picker tile action).
 * Clears the OTHER surfaces' open-intent first so the single aside swaps to
 * the requested game instead of staying on a stale panel (chess has top
 * precedence in ChatScreen's ordering). Never clears a LIVE session — the
 * cross-launch confirm has already ended it by the time this runs.
 */
/** What the surface that opens next is to start by itself. */
let startNext: { characterId: string; gameId: LaunchGameId } | null = null;

/** Asked once by the surface of a game of ours when it opens: is it to start without another click? */
export function takeStart(characterId: string, gameId: LaunchGameId): boolean {
  const yes = startNext?.characterId === characterId && startNext.gameId === gameId;
  if (yes) startNext = null;
  return yes;
}

/** `start`: it is clear who plays what, so one of our own games begins at once. One that still runs is only shown. */
export function openGame(characterId: string, gameId: LaunchGameId, start = false): void {
  startNext = start && OWN_GAME_IDS.includes(gameId) && activeGameFor(characterId)?.id !== gameId ? { characterId, gameId } : null;
  // A screen share has no surface to open here. Nothing routes to it any more
  // either: its entry point is the call controls' share button, not a tile.
  if (gameId === 'backseat') return;

  // Draw! is a full-page route of its own rather than a panel in the chat
  // game area, so it navigates instead of mounting an aside. Any stale board
  // panel intent is dropped first so returning to chat later is clean.
  if (gameId === 'draw') {
    dropIdleBoardPanels(characterId);
    useMcDashboardStore.getState().setLaunch(characterId, false);
    useUiStore.getState().navigate({ kind: 'draw', characterId });
    return;
  }

  useUiStore.getState().navigate({ kind: 'chat', characterId });
  const chess = useChessStore.getState();
  const connect4 = useConnect4Store.getState();
  const bn = useBattleshipStore.getState();
  const dash = useMcDashboardStore.getState();

  // Drop a gameless board panel (launch card) or a finished game's result
  // screen of every OTHER board game; an ACTIVE game never reaches here
  // un-ended.
  dropIdleBoardPanels(characterId, gameId);
  if (!isBotGame(gameId)) dash.setLaunch(characterId, false);

  if (gameId === 'chess') {
    chess.openPanel(characterId);
  } else if (gameId === 'CONNECT4') {
    connect4.openPanel(characterId);
  } else if (gameId === 'BATTLESHIP') {
    bn.openPanel(characterId);
  } else if (isBotGame(gameId)) {
    if (useDataStore.getState().summons[characterId]?.kind !== 'online') {
      // A bot-backed game with a live bot needs no flag: the dashboard is
      // always open while the bot is online (no hide/minimize). Offline,
      // open THIS game's launch panel (GAME_SURFACES[gameId].LaunchPanel).
      dash.setLaunch(characterId, gameId);
    }
    // First Minecraft open for a never-set-up account → skin-setup wizard
    // over the launch panel (async, best-effort). Minecraft only.
    if (gameId === 'minecraft') void maybeOfferSkinSetup();
  }
}

/** The launch parked while the cross-launch confirm is up. */
let pendingLaunch: (() => void) | null = null;

/**
 * Gate a game launch on the cross-launch confirm. Runs `launch` directly when
 * no OTHER game is active for this character (re-launching the same game is
 * always direct); otherwise parks it and opens the confirm modal.
 */
export function requestGameLaunch(
  characterId: string,
  to: ActiveGameInfo,
  launch: () => void,
): void {
  const active = activeGameFor(characterId);
  if (!active || active.id === to.id) {
    launch();
    return;
  }
  pendingLaunch = launch;
  useUiStore.getState().openModal({
    kind: 'cross-launch',
    characterId,
    fromId: active.id,
    fromName: active.name,
    toName: to.name,
  });
}

/**
 * Start Backseat for a companion with no game named (261226: shared by the
 * first-moment card and the Suggest-a-game hint). Same gate as every game,
 * then the share-screen picker the chat header's Backseat button opens, which
 * owns the Screen Recording step and starts the call.
 */
export function launchBackseat(characterId: string): void {
  requestGameLaunch(characterId, { id: 'backseat', name: t('Screen share') }, () =>
    useUiStore.getState().openModal({ kind: 'share-screen', characterId }),
  );
}

/**
 * Start a game of the picker (lib/games.ts) with a companion: the one way for
 * every place that shows games. Each goes through the shared launch gate. With
 * another game active for this companion it shows the cross-launch confirm
 * first; otherwise openGame mounts the picked surface in the chat's game area
 * (chess card / Minecraft launch panel, or the live dashboard when the bot is
 * already online). Backseat games (Roblox, 260929) are not a surface of their
 * own but a way into the screen share, through the one-time intro and the
 * optional "which game" step (BackseatGameModal), and gated like a share.
 * `query`: a Roblox experience to search for in that step (261109).
 * `start`: see openGame. Returns false for a game without a launch path here.
 */
export function playGame(characterId: string, g: { id: string; name: string }, query?: string, start = false): boolean {
  const ui = useUiStore.getState();
  if (isBackseatGameId(g.id)) {
    const gameId = g.id;
    ui.closeModal();
    requestGameLaunch(characterId, { id: 'backseat', name: t(g.name) }, () =>
      ui.openModal({ kind: 'backseat-game', characterId, gameId, ...(query ? { query } : {}) }),
    );
    return true;
  }
  if (!isBotGame(g.id) && !OWN_GAME_IDS.includes(g.id)) return false;
  const id = g.id as LaunchGameId;
  ui.closeModal();
  requestGameLaunch(characterId, { id, name: g.name }, () => openGame(characterId, id, start));
  return true;
}

/** Confirm: end the previous game via its normal path, then run the launch. */
export async function confirmCrossLaunch(
  characterId: string,
  fromId: LaunchGameId,
): Promise<void> {
  const launch = pendingLaunch;
  pendingLaunch = null;
  await endActiveGame(characterId, fromId);
  useUiStore.getState().closeModal();
  launch?.();
}

/** Cancel: drop the parked launch and close the confirm. */
export function cancelCrossLaunch(): void {
  pendingLaunch = null;
  useUiStore.getState().closeModal();
}
