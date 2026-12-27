/**
 * Terraria GameModule (261113): the main-process side of the Terraria
 * adapter, registered from src/main/index.ts beside the other games.
 *
 * Owns tModLoader detection, the sideloaded SeiCompanion mod (copied into
 * the tModLoader save folder, never the Workshop), link.json (port + token),
 * starting tModLoader through Steam and the hello watcher. The bot runtime
 * (src/bot/adapter/terraria/runtime.js) gets `{port, token, label}` as its
 * join target and speaks the protocol itself.
 *
 * The companion body is a mod-owned NPC drawn with the player renderer, so
 * several companions can share a world (the mod caps them); `maxBodies` is
 * left unset.
 */
import type { Character } from '../../../shared/characterSchema';
import type { WorldState } from '../../../shared/gameIpc';
import { terrariaFound, type TerrariaActionFailure, type TerrariaActionResult, type TerrariaJoinTarget, type TerrariaSetupState, type TerrariaWorldState } from '../../../shared/terrariaIpc';
import type { StardewAppearance } from '../../../shared/stardewAppearance';
import type { GameInstall, GameJoinContext, GameModule } from '../index';
// T780 (launch speed): install.ts and launch.ts load on first use, not with
// main's import in front of the first window. Types only here.
import type { TerrariaInstallEnv } from './install';
import { createTerrariaWatcher } from './watcher';
import { hostSaveEnv, linkExists } from './savePath';
import { createDedupedSink, trackSetupStep, type SetupSink } from '../../setupTelemetry';
import { classifyFailReason } from '../../../shared/setupTelemetry';

/** Mirror of MAX_NAME_CHARS in src/bot/adapter/terraria/runtime.js. */
const MAX_NAME_CHARS = 20;

/**
 * The companion's in-game name. MIRROR of botUsernameFor in
 * src/bot/adapter/terraria/runtime.js, so the supervisor's collision guard
 * sees the name the mod will show.
 */
export function effectiveTerrariaName(c: Pick<Character, 'username' | 'name'>): string {
  const raw = typeof c.username === 'string' && c.username.trim() ? c.username.trim() : String(c.name || '');
  // eslint-disable-next-line no-control-regex
  const clean = raw.replace(/[\u0000-\u001f\u007f[\]<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_CHARS).trim();
  return clean || 'Sei';
}

export const TERRARIA_NOT_OPEN_MESSAGE =
  'GAME_WORLD_NOT_OPEN: No Terraria world is open with the Sei mod. Start tModLoader, open a world in single player or Host and Play, then press Launch again.';

export interface TerrariaModuleDeps {
  /** Default: install.ts defaultEnv, loaded on first use. */
  env?: TerrariaInstallEnv;
  fetch?: typeof fetch;
  openExternal(url: string): Promise<void>;
  intervalMs?: number;
  logger?: { info: (m: string) => void; warn: (m: string) => void };
  /** Test seam: the stored character look (default: stardew appearanceForSummon). */
  appearanceFor?: (characterId: string) => Promise<{ appearance: StardewAppearance; source: string }>;
  /** game_setup_step sink (shape only; analytics sends nothing from dev builds). */
  track?: SetupSink;
  /** Test seam: the pack root when the pack is on disk, else null (no download). */
  packStateRoot?: () => Promise<string | null>;
}

export interface TerrariaGameModule extends GameModule {
  getSetupState(): Promise<TerrariaSetupState>;
  runInstall(): Promise<TerrariaActionResult>;
  runLaunch(): Promise<TerrariaActionResult>;
  runRemove(): Promise<TerrariaActionResult>;
}

function defaultDeps(): TerrariaModuleDeps {
  return {
    openExternal: async (url) => {
      const { shell } = await import('electron');
      await shell.openExternal(url);
    },
    logger: { info: (m) => console.log(m), warn: (m) => console.warn(m) },
    track: trackSetupStep,
  };
}

function failCode(reason: TerrariaActionFailure): string {
  return `TERRARIA_${reason.toUpperCase()}`;
}

export function createTerrariaGameModule(overrides: Partial<TerrariaModuleDeps> = {}): TerrariaGameModule {
  const deps: TerrariaModuleDeps = { ...defaultDeps(), ...overrides };
  const logger = deps.logger ?? { info: () => {}, warn: () => {} };
  const track: SetupSink = (input) => {
    try {
      deps.track?.(input);
    } catch {
      /* telemetry never breaks setup */
    }
  };
  const trackOnce = createDedupedSink(track);
  /** Where the copy comes from, for the counters: Steam, the player's own, or not known. */
  let store: 'steam' | 'manual' | 'unknown' = 'unknown';
  let envCache: TerrariaInstallEnv | null = deps.env ?? null;
  async function env(): Promise<TerrariaInstallEnv> {
    return (envCache ??= await (await import('./install')).defaultEnv());
  }
  let token: string | null = null;
  let installed = true;
  let launchedAt: number | null = null;
  let worldSeen = false;
  let actionInFlight: Promise<TerrariaActionResult> | null = null;

  const getPort = async (): Promise<number | null> => {
    const { anyLink } = await import('./install');
    const link = await anyLink(await env()).catch(() => null);
    token = link?.token ?? null;
    installed = link != null;
    return link?.port ?? null;
  };

  const watcher = createTerrariaWatcher({
    getPort,
    fetch: deps.fetch,
    intervalMs: deps.intervalMs,
    logger,
    onChange: (next) => {
      if (next.kind === 'open' && !worldSeen) {
        worldSeen = true;
        track({ game: 'terraria', step: 'world_seen', outcome: 'ok', wait_ms: launchedAt != null ? Date.now() - launchedAt : null });
      }
    },
  });

  // 261227: nobody who never set Terraria up pays for a poll. It runs while
  // link.json exists: looked for once at app start, and again on every world
  // check, install and launch.
  let onWorld: ((s: WorldState) => void) | null = null;
  async function pollIfSetUp(): Promise<void> {
    if (!onWorld) return;
    const there = await linkExists(deps.env ?? (await hostSaveEnv())).catch(() => false);
    if (!onWorld) return;
    if (there) watcher.start({ onUpdate: onWorld });
    else watcher.stop();
  }

  const tagged = (): TerrariaWorldState => ({ game: 'terraria', ...watcher.latest() }) as TerrariaWorldState;

  async function setupState(): Promise<TerrariaSetupState> {
    const { detectTerraria, packModVersion } = await import('./install');
    const e = await env();
    const packVersion = await packModVersion({ ...e, getPackRoot: localPackRoot }).catch(() => null);
    const { saveDir: _saveDir, ...state } = await detectTerraria(e, { packVersion });
    const found = terrariaFound(state);
    store = state.steamLaunch ? 'steam' : state.saveDirFound ? 'manual' : 'unknown';
    trackOnce('find_game', `${state.tmlInstalled}|${state.terrariaInstalled}|${found}|${store}`, {
      game: 'terraria',
      step: 'find_game',
      outcome: found ? 'ok' : 'fail',
      store,
      ...(!found ? { error_code: 'GAME_NOT_INSTALLED', reason: 'not_found' as const } : {}),
    });
    return state;
  }

  /**
   * The pack root for detection only: never starts a download (the pack is
   * fetched by install / launch). In dev it is the repo root.
   */
  async function localPackRoot(): Promise<string> {
    const lookup = deps.packStateRoot ?? (async () => {
      const st = await (await import('../packs')).getPackState('terraria');
      return st.kind === 'ready' ? st.root : null;
    });
    const root = await lookup();
    if (!root) throw new Error('pack not on disk');
    return root;
  }

  function fail(reason: TerrariaActionFailure, message: string, state: TerrariaSetupState | null): Extract<TerrariaActionResult, { ok: false }> {
    return { ok: false, reason, message, state };
  }

  function tracked(step: 'mod_copy' | 'mod_remove' | 'launch', r: TerrariaActionResult): TerrariaActionResult {
    if (r.ok) track({ game: 'terraria', step, outcome: 'ok', store });
    else track({ game: 'terraria', step, outcome: 'fail', store, error_code: failCode(r.reason), reason: classifyFailReason(r.message) });
    return r;
  }

  function single(fn: () => Promise<TerrariaActionResult>): Promise<TerrariaActionResult> {
    if (actionInFlight) return actionInFlight;
    actionInFlight = fn().finally(() => {
      actionInFlight = null;
    });
    return actionInFlight;
  }

  function preflight(s: TerrariaSetupState): TerrariaActionResult | null {
    if (!terrariaFound(s)) {
      return fail('no_tml', 'GAME_NOT_INSTALLED: tModLoader was not found in your Steam library. Install tModLoader from Steam (it is free with Terraria), then try again. If you have it from somewhere else, start it once first.', s);
    }
    return null;
  }

  async function runInstall(): Promise<TerrariaActionResult> {
    return single(async () => {
      const s = await setupState();
      const pre = preflight(s);
      if (pre) return tracked('mod_copy', pre);
      track({ game: 'terraria', step: 'mod_copy', outcome: 'start', store });
      try {
        const { installTerrariaMod } = await import('./install');
        const r = await installTerrariaMod(await env());
        logger.info(`[sei/terraria] companion mod ${r.upgraded ? `${r.from ?? 'none'} -> ${r.to}` : `${r.to} already current`}`);
      } catch (err) {
        const msg = (err as Error)?.message ?? String(err);
        return tracked('mod_copy', fail(/GAME_PACK|download/i.test(msg) ? 'pack_missing' : 'failed', msg, s));
      }
      void pollIfSetUp();
      return tracked('mod_copy', { ok: true, state: await setupState() });
    });
  }

  async function runLaunch(): Promise<TerrariaActionResult> {
    return single(async () => {
      track({ game: 'terraria', step: 'launch', outcome: 'start', store });
      const s = await setupState();
      const pre = preflight(s);
      if (pre) return tracked('launch', pre);
      const { launchTerraria } = await import('./launch');
      const r = await launchTerraria({ env: await env(), openExternal: deps.openExternal, fetch: deps.fetch, logger });
      if (!r.launched && 'modOff' in r) {
        return tracked('launch', fail('mod_off', 'GAME_MOD_OFF: The Sei mod is switched off in tModLoader, so your companion could not join. Switch it on first.', await setupState()));
      }
      if (!r.launched && 'error' in r) {
        if (r.step === 'mod_copy') return tracked('launch', fail('failed', r.error, s));
        return tracked('launch', fail('failed', `tModLoader did not start: ${r.error}`, s));
      }
      if (r.launched) launchedAt = Date.now();
      const modNotUpdated = 'modNotUpdated' in r ? r.modNotUpdated : undefined;
      if (modNotUpdated) tracked('mod_copy', fail('failed', modNotUpdated, s));
      void pollIfSetUp();
      return tracked('launch', { ok: true, state: await setupState(), ...(modNotUpdated ? { modNotUpdated: true as const } : {}) });
    });
  }

  async function runRemove(): Promise<TerrariaActionResult> {
    return single(async () => {
      track({ game: 'terraria', step: 'mod_remove', outcome: 'start', store });
      const e = await env();
      const { terrariaAnswers } = await import('./launch');
      // A running tModLoader writes its mod list back when it closes, and Windows holds the file.
      if (await terrariaAnswers(e, deps.fetch ?? fetch)) {
        return tracked('mod_remove', fail('running', 'GAME_REMOVE_FAILED: tModLoader is running. Close tModLoader, then try again.', await setupState()));
      }
      try {
        await (await import('./install')).removeTerrariaMod(e);
      } catch (err) {
        return tracked('mod_remove', fail('failed', (err as Error)?.message ?? String(err), await setupState()));
      }
      logger.info('[sei/terraria] companion mod removed');
      await watcher.checkNow().catch(() => undefined); // tell the panel, then stop looking
      await pollIfSetUp();
      return tracked('mod_remove', { ok: true, state: await setupState() });
    });
  }

  const install: GameInstall = {
    detect: async () => {
      const s = await setupState();
      return { installed: s.modInstalled && s.modEnabled && s.linked, detail: s as unknown as Record<string, unknown> };
    },
    install: async () => {
      const r = await runInstall();
      if (!r.ok) throw new Error(r.message);
    },
    // Copying the mod in also lists it in enabled.json.
    enable: async () => {},
    launch: async () => {
      const r = await runLaunch();
      if (!r.ok) throw new Error(r.message);
    },
  };

  return {
    id: 'terraria',
    displayName: 'Terraria',
    effectiveUsername: (c) => effectiveTerrariaName(c),
    collides: (a, b) => a.toLowerCase() === b.toLowerCase(),
    watcher: {
      start({ onUpdate }) {
        onWorld = (s) => onUpdate(s);
        void pollIfSetUp();
      },
      async checkNow(): Promise<WorldState> {
        await pollIfSetUp();
        return watcher.checkNow();
      },
      stop() {
        onWorld = null;
        watcher.stop();
      },
    },
    getWorldState: () => tagged() as WorldState,
    getJoinTarget(_ctx: GameJoinContext): TerrariaJoinTarget | null {
      const s = watcher.latest();
      if (s.kind !== 'open' || !token || !installed) return null;
      return {
        port: s.port,
        token,
        label: s.label,
        uniqueId: s.uniqueId || null,
        // Single player has exactly one player; with more, the mod picks the host.
        ...(s.players.length === 1 ? { owner: s.players[0] } : {}),
      };
    },
    joinTargetMissingError: { error: 'GAME_WORLD_NOT_OPEN', message: TERRARIA_NOT_OPEN_MESSAGE },
    prepareJoin: async ({ characterId }) => {
      try {
        const lookup = deps.appearanceFor ?? (async (id: string) => (await import('../stardew/appearance')).appearanceForSummon(id));
        const resolved = await lookup(characterId);
        if (resolved.source === 'default') return { characterId };
        const { terrariaAppearanceFrom } = await import('./appearance');
        const appearance = terrariaAppearanceFrom(resolved.appearance);
        return { characterId, ...(Object.keys(appearance).length ? { appearance } : {}) };
      } catch (err) {
        logger.warn(`[sei/terraria] appearance lookup failed (default look): ${(err as Error).message}`);
        return { characterId };
      }
    },
    install,
    getSetupState: setupState,
    runInstall,
    runLaunch,
    runRemove,
  };
}
