/**
 * Minecraft game module (M0, 260908): a thin wrapper over what main already
 * had — lanWatcher (world detection), effectiveMcUsername (naming) and the
 * cached LAN port + MOTD (join target). No behavior change; this is the
 * registry shape the supervisor and the world:* channels dispatch on.
 */
import { effectiveMcUsername, type Character } from '../../../shared/characterSchema';
import type { LanState } from '../../../shared/ipc';
import type { WorldState, MinecraftJoinTarget } from '../../../shared/gameIpc';
import { watchLan, type LanWait } from '../../lanWatcher';
import type { GameModule, GameJoinContext } from '../index';

const tag = (lan: LanState): WorldState => ({ game: 'minecraft', ...lan });

export interface MinecraftGameModule extends GameModule {
  /** A typed message's world check (lanWatcher.ts checkForChat). Null before the watcher starts. */
  checkForChat(): Promise<LanWait | null>;
}

export function createMinecraftGameModule(): MinecraftGameModule {
  let latest: LanState = { kind: 'closed' };
  let handle: ReturnType<typeof watchLan> | null = null;
  return {
    id: 'minecraft',
    displayName: 'Minecraft',
    effectiveUsername: (character: Character) => effectiveMcUsername(character),
    // Compared case-insensitively to match MC's username handling: two bots
    // sharing a username get the second kicked with `name_taken`.
    collides: (a, b) => a.toLowerCase() === b.toLowerCase(),
    watcher: {
      start({ onUpdate }) {
        if (handle) return;
        handle = watchLan({
          onUpdate: (state) => {
            latest = state;
            onUpdate(tag(state));
          },
          staleMs: 3000,
        });
      },
      async checkNow() {
        // checkNow's emit path also refreshes `latest` (via onUpdate) when the
        // state changed; return the raw fresh read regardless.
        const fresh = await handle?.checkNow();
        if (fresh) latest = fresh;
        return tag(latest);
      },
      stop() {
        handle?.stop();
        handle = null;
      },
    },
    checkForChat: async () => (await handle?.checkForChat()) ?? null,
    getWorldState: () => tag(latest),
    getJoinTarget(ctx: GameJoinContext): MinecraftJoinTarget | null {
      if (latest.kind !== 'open') return null;
      return {
        port: latest.port,
        motd: latest.motd ?? null,
        // mc_username is no longer collected in the GUI (260605) — it stays in
        // the DB but may be empty; the bot derives player recognition from
        // preferred_name when it is absent.
        mc_username: (ctx.userConfig.mc_username ?? '').trim(),
        skinServerBaseUrl: ctx.skinServerBaseUrl,
      };
    },
    joinTargetMissingError: {
      error: 'LAN_NOT_OPEN',
      message: 'No LAN world detected. Open one to LAN in Minecraft.',
    },
    // 261227 lazy skins: the player really launched, so a character still on
    // its creation placeholder gets its real skin made now, in the background.
    // The launch does not wait: the skin server holds the game's request for
    // a skin that is still being made (skinServer.ts).
    onLaunch({ characterId }) {
      void import('../../skinGeneration')
        .then(({ ensureMinecraftSkin }) => ensureMinecraftSkin(characterId))
        .catch((err: unknown) => {
          console.warn(`[sei] minecraft launch skin step failed: ${(err as Error).message}`);
        });
    },
    // install: undefined in M0 — the skin-setup wizard stays where it is.
  };
}
