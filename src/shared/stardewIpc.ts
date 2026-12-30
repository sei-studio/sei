/**
 * Stardew Valley: the cross-process contract (game-adapters M1, 260908).
 *
 * Mirrors native/stardew-mod/PROTOCOL.md for everything main validates (the
 * hello endpoint the watcher polls, the join target the supervisor ships to
 * the bot, the dashboard snapshot the renderer draws) plus the install /
 * launch IPC between the renderer and src/main/games/stardew. The bot's
 * adapter (plain JS) reads the same wire shapes by hand; keep the two in step.
 */
import { z } from 'zod';
import type { StardewAppearance } from './stardewAppearance';

/* ── Mod defaults ─────────────────────────────────────────────────────── */

/** The port the mod's config.json defaults to (the installer keeps it). */
export const STARDEW_DEFAULT_PORT = 27431;
/**
 * The host every client dials. `localhost`, not 127.0.0.1: on Windows the
 * mod's HttpListener can bind `localhost` without a URL ACL and nothing
 * else, and http.sys matches the Host header, so the IP form would 400.
 */
export const STARDEW_LOOPBACK_HOST = 'localhost';
/** SMAPI release the installer fetches. Pinned; bump with a live re-test. */
export const SMAPI_VERSION = '4.5.2';
export const SMAPI_INSTALLER_ASSET = `SMAPI-${SMAPI_VERSION}-installer.zip`;
export const SMAPI_INSTALLER_ORIGIN_URL = `https://github.com/Pathoschild/SMAPI/releases/download/${SMAPI_VERSION}/${SMAPI_INSTALLER_ASSET}`;
/** SHA-256 of that zip (GitHub's own digest of the release asset). Bump with SMAPI_VERSION. */
export const SMAPI_INSTALLER_SHA256 = 'dd01ddca7b566bfe0d3b3d2d03833496abc56c53da976241f2ab443f5484acc4';
/**
 * Oldest SMAPI that loads the helper mod (its manifest.json
 * MinimumApiVersion; a test pins the two together). An older SMAPI skips the
 * helper, so the setup offers the update instead of waiting for a farm.
 */
export const SMAPI_MIN_VERSION = '4.5.0';
/** Approximate installer zip size for the "about NN MB" copy (4.5.2 measures 42 MB). */
export const SMAPI_INSTALLER_SIZE_HINT_BYTES = 42 * 1024 * 1024;
/**
 * Oldest game the helper mod loads in (its manifest.json MinimumGameVersion;
 * a test pins the two together). Below it SMAPI refuses the mod, so the
 * setup step says to update the game instead of waiting for a farm.
 */
export const STARDEW_MIN_GAME_VERSION = '1.6.14';
/** Folder name of the mod inside <game>/Mods/. */
export const STARDEW_MOD_FOLDER = 'SeiCompanion';
/** Where the built mod lives inside a game pack root (and the repo root in dev). */
export const STARDEW_MOD_PACK_PATH = ['assets', 'stardew-mod', STARDEW_MOD_FOLDER] as const;
export const STARDEW_MOD_UNIQUE_ID = 'Sei.SeiCompanion';
export const STARDEW_PROTOCOL_VERSION = 1;

/* ── /hello (watcher) ─────────────────────────────────────────────────── */

export const StardewHelloSaveSchema = z.object({
  loaded: z.boolean(),
  farmName: z.string().optional(),
  uniqueId: z.string().optional(),
  day: z.number().int().optional(),
  season: z.string().optional(),
  year: z.number().int().optional(),
  time: z.number().int().optional(),
  isHost: z.boolean().optional(),
  companions: z.array(z.string()).optional(),
});

export const StardewHelloSchema = z.object({
  mod: z.string(),
  version: z.string(),
  protocol: z.number().int(),
  game: z.string().optional(),
  smapi: z.string().optional(),
  port: z.number().int().optional(),
  save: StardewHelloSaveSchema,
});
export type StardewHello = z.infer<typeof StardewHelloSchema>;

/* ── Mod config.json (written by the installer, read by the watcher) ───── */

export const StardewModConfigSchema = z.object({
  Port: z.number().int().min(1).max(65535).default(STARDEW_DEFAULT_PORT),
  Token: z.string().default(''),
  AnnounceInChat: z.boolean().default(true),
  ObserveHz: z.number().int().min(0).max(10).default(2),
  StartingGold: z.number().int().min(0).default(500),
  DisconnectGraceSeconds: z.number().int().min(0).default(10),
  /** Developer frames (`newFarm`), for the live test harness only; the app never sets it. */
  DevCommands: z.boolean().default(false),
  /**
   * 260921: draw the companion as a customized farmer. False restores the
   * shared placeholder sprite (the escape hatch if the farmer draw misbehaves
   * on some setup). Named here so a re-install keeps a player's choice; the
   * app has no UI for it.
   */
  FarmerLook: z.boolean().default(true),
});
export type StardewModConfig = z.infer<typeof StardewModConfigSchema>;

/* ── World state member (src/shared/gameIpc.ts WorldState) ────────────── */

export type StardewWorldState =
  | {
      kind: 'open';
      farmName: string;
      uniqueId: string;
      day: number;
      season: string;
      year: number;
      port: number;
      lastSeenAt: number;
      /** Human label for the pill ("Sunny Farm, spring 3"). */
      label: string;
    }
  | { kind: 'closed' }
  | { kind: 'not_installed' }
  | { kind: 'game_running_no_save'; port: number }
  /** Kept for the generic consumers written against GenericWorldState. */
  | { kind: 'unavailable' };

/* ── Join target (main → bot init payload) ────────────────────────────── */

export interface StardewJoinTarget {
  port: number;
  token: string;
  /** Farm name; the supervisor lifts it into `worldLabel`. */
  label: string | null;
  uniqueId: string | null;
  /**
   * How this character looks as a farmer (260921, src/shared/
   * stardewAppearance.ts), merged in by the module's prepareJoin. The bot
   * forwards it verbatim in the `spawn` frame. Optional end to end: an old
   * mod ignores the field and an old app never sends it, and the body then
   * keeps the mod's neutral default look.
   */
  appearance?: StardewAppearance;
}

/* ── Dashboard snapshot (bot → main → renderer, gamedash:snapshot) ────── */

export interface StardewDashItem {
  name: string;
  count: number;
  kind: string;
  slot: number;
}

export interface StardewDashboardSnapshot {
  game: 'stardew';
  characterId: string;
  ts: number;
  location: string;
  x: number;
  y: number;
  stamina: number;
  maxStamina: number;
  health: number;
  maxHealth: number;
  gold: number;
  held: string | null;
  items: StardewDashItem[];
  activity: string;
  actionName: string | null;
  day: number;
  season: string;
  year: number;
  time: number;
  timeText: string;
  weather: string;
  paused: boolean;
  sleeping: boolean;
  /** Index signature so the snapshot is a GenericGameDashboardSnapshot too (the store's map type). */
  [key: string]: unknown;
}

export function isStardewDashboardSnapshot(s: unknown): s is StardewDashboardSnapshot {
  return !!s && typeof s === 'object' && (s as { game?: unknown }).game === 'stardew' && Array.isArray((s as { items?: unknown }).items);
}

/* ── Install state + progress (renderer ↔ main) ───────────────────────── */

export type StardewGameFolderType = 'valid' | 'legacy' | 'invalid' | 'none';

export interface StardewInstallState {
  /** The game folder that contains Stardew Valley.dll, or null. */
  gamePath: string | null;
  /** Every folder that was looked in (the not-installed copy lists them). */
  candidates: string[];
  smapiInstalled: boolean;
  smapiVersion: string | null;
  /** T873: false when smapiVersion is below SMAPI_MIN_VERSION (null = no SMAPI, or unreadable). */
  smapiVersionOk?: boolean | null;
  modInstalled: boolean;
  modVersion: string | null;
  /** The mod's config.json, when the mod is installed and the file parses. */
  modConfig: { port: number; hasToken: boolean } | null;
  /** 'steam' | 'gog' | 'xbox' | 'unknown', from the path shape. */
  store: 'steam' | 'gog' | 'xbox' | 'unknown';
  /** 261104: the game folder is the one the player picked with Choose folder. */
  manual?: boolean;
  /** 261104: the game's version from Stardew Valley.dll, or null when unreadable. */
  gameVersion?: string | null;
  /** 261104: false when gameVersion is below STARDEW_MIN_GAME_VERSION (null = unknown). */
  versionOk?: boolean | null;
  /** 261104: SMAPI's files are there but its launcher is gone (an antivirus quarantine). */
  smapiRemoved?: boolean;
  platform: 'darwin' | 'win32' | 'linux';
  /** Everything the launch panel needs is in place. */
  ready: boolean;
}

export type StardewInstallProgressEvent =
  | { stage: 'queued' }
  | { stage: 'detecting' }
  | { stage: 'smapi-downloading'; pct: number; bytes?: number; total?: number }
  | { stage: 'smapi-installing' }
  | { stage: 'mod-placing' }
  | { stage: 'config-writing' }
  | { stage: 'done'; state: StardewInstallState }
  | { stage: 'failed'; error: StardewInstallErrorClass; message: string };

/**
 * The classes a Stardew install fails with. 261104: SMAPI's failure is split
 * by cause so the copy names the fix; SMAPI_INSTALL_FAILED is what is left.
 */
export type StardewInstallErrorClass =
  | 'GAME_NOT_INSTALLED'
  | 'GAME_INSTALL_FAILED'
  | 'SMAPI_INSTALL_FAILED'
  | 'SMAPI_NETWORK_FAILED'
  | 'SMAPI_PERMISSION_DENIED'
  | 'SMAPI_GAME_RUNNING'
  | 'SMAPI_ANTIVIRUS_SUSPECTED'
  | 'STARDEW_GAME_TOO_OLD'
  | 'STARDEW_DISK_FULL'
  | 'SMAPI_UPDATE_BLOCKED';

/** The Choose folder answer (261104). */
export type StardewChooseFolderResult =
  | { ok: true; state: StardewInstallState }
  | { ok: false; reason: 'cancelled' | 'not_game' | 'legacy' };

/** Is Stardew Valley running (261104)? null = the probe could not tell. */
export interface StardewGameRunning {
  running: boolean | null;
  /** The running process is SMAPI's (null when not running or unknown). */
  smapi: boolean | null;
}

export interface StardewLaunchResult {
  launched: boolean;
  /** How the game was started ('smapi-exe' Windows, 'launcher' macOS/Linux, 'none'). */
  via: 'smapi-exe' | 'launcher' | 'none';
  message?: string;
}

export const StardewIpcChannel = {
  /** Invoke: () → StardewInstallState (fresh detection). */
  installState: 'stardew:install-state',
  /** Invoke: () → StardewInstallState after the install job settles (rejects on failure with the ErrorClass message). */
  install: 'stardew:install',
  /** Invoke: () → StardewLaunchResult. */
  launch: 'stardew:launch',
  /** Invoke: () → StardewChooseFolderResult (folder picker, validated, saved). */
  chooseFolder: 'stardew:choose-folder',
  /** Invoke: () → StardewGameRunning (is the game process up, and through SMAPI?). */
  gameRunning: 'stardew:game-running',
  /** Push (main → renderer): StardewInstallProgressEvent while an install runs. */
  installProgress: 'stardew:install-progress',
} as const;

/** The Steam launch option that keeps achievements on Windows (shown with a copy button). */
export function steamLaunchOption(gamePath: string): string {
  const exe = gamePath.replace(/\//g, '\\').replace(/\\+$/, '') + '\\StardewModdingAPI.exe';
  return `"${exe}" %command%`;
}
