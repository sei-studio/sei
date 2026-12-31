/**
 * Connects the island and the account (account.ts) to the running app. Loaded only by a build that has the island (index.ts,
 * VITE_SEI_ISLAND=1); everything else asks through `islandAccount()`, which is null when there is none.
 */
import { app, nativeImage } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { withFileLock } from '../../bot/brain/storage/fileLock.js';
import { IpcChannel } from '../../shared/ipc';
import { normalizeUiLanguage } from '../../shared/uiLanguage';
import { getClient, getAuthedClient } from '../auth/supabaseClient';
import { loadConfig, updateConfig } from '../configStore';
import { loadAnalytics } from '../lazyAnalytics';
import { getActiveScope, paths, profileRootFor } from '../paths';
import { isScopeSwitchPending, onScopeSwitchStart, scopeNow, trackScopedWrite, whenScopeSettled } from '../profile/scopeBarrier';
import { growJoin } from '../town/grow';
import { readGrowthFile } from '../town/growStore';
import { applyUserProfilePicture, removeUserProfilePicture } from '../userProfile';
import { compareVersions } from '../velopackFastApply';
import { stable } from '../../shared/islandAccount';
import { IslandAccount, type AccountWorld, type CardSettings } from './account';
import { supabaseCloud } from './cloud';
import { setIslandAccount } from './current';
import { copyAside, removeAll } from './files';

/** The longest side of the picture in the account, and what it may weigh there. */
const PICTURE_SIDE = 640;
const PICTURE_BYTES = 200_000;

/** Drawn again, so nothing of the file but its pixels goes along. */
export function shrinkPicture(bytes: Buffer): { mime: string; data: Buffer } | null {
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  const side = Math.max(width, height);
  const small = side > PICTURE_SIDE ? image.resize(width >= height ? { width: PICTURE_SIDE } : { height: PICTURE_SIDE }) : image;
  const png = small.toPNG();
  if (png.length <= PICTURE_BYTES) return { mime: 'image/png', data: png };
  for (const quality of [88, 70, 50]) {
    const data = small.toJPEG(quality);
    if (data.length <= PICTURE_BYTES) return { mime: 'image/jpeg', data };
  }
  return null;
}

async function card(): Promise<CardSettings> {
  const cfg = await loadConfig();
  const picture = cfg.profile_picture ? await readFile(paths.portraitPath('_user')).catch(() => null) : null;
  return { name: (cfg.preferred_name ?? '').trim(), look: cfg.island_look ?? null, picture };
}

/** The town folder of one profile: how its island has grown (town/growStore.ts), and what the town noted (town/townStore.ts). */
export function townOf(root: string): ReturnType<AccountWorld['town']> {
  const dir = path.join(root, 'town'), file = path.join(dir, 'growth.json');
  return {
    read: async () => {
      const { growth, problem } = await readGrowthFile(file, Date.now(), -new Date().getTimezoneOffset());
      if (problem === 'newer' || problem === 'unreadable') throw Object.assign(new Error('growth.json cannot be read'), { code: 'UNREADABLE' });
      return growth;
    },
    // A broken file that was put aside is only deleted with the account.
    remove: (what) =>
      withFileLock(file, () =>
        removeAll(['growth', 'growth.bak', ...(what === 'all' ? ['growth.broken', 'growth.bak.broken', 'town', 'town.broken'] : [])].map((name) => path.join(dir, `${name}.json`))),
      ) as Promise<boolean>,
    aside: () =>
      withFileLock(file, async () => {
        const files = ['growth', 'growth.bak'].map((name) => path.join(dir, `${name}.json`));
        return (await copyAside(files)) && removeAll(files);
      }) as Promise<boolean>,
  };
}

export function accountWorld(send: (channel: string, payload: unknown) => void): AccountWorld {
  return {
    scope: getActiveScope,
    turn: scopeNow,
    switching: isScopeSwitchPending,
    dir: (scope) => path.join(profileRootFor(scope), 'island'),
    session: async () => {
      const { data } = await getClient().auth.getSession();
      const s = data.session;
      return s ? { userId: s.user.id, since: Date.parse(s.user.created_at) || 0, cloud: supabaseCloud(getAuthedClient(s.access_token), s.user.id) } : null;
    },
    growth: growJoin,
    town: (scope) => townOf(profileRootFor(scope)),
    card,
    // An account that is being left waits for it: the config and the picture belong together, in the same folder.
    setCard: (was, to) => trackScopedWrite((async () => {
      const at = scopeNow();
      let ok = false;
      await updateConfig((cfg) => {
        ok = scopeNow() === at && (cfg.preferred_name ?? '').trim() === was.name && stable(cfg.island_look ?? null) === stable(was.look);
        return ok ? { ...cfg, ...(to.name !== undefined ? { preferred_name: to.name } : {}), ...(to.look ? { island_look: to.look } : {}) } : cfg;
      });
      if (!ok || scopeNow() !== at) return false;
      if (to.picture) await applyUserProfilePicture(to.picture);
      else if (to.picture === null) await removeUserProfilePicture();
      return true;
    })()),
    shrink: shrinkPicture,
    lang: async () => normalizeUiLanguage((await loadConfig()).ui_language),
    atLeast: (v) => compareVersions(app.getVersion(), v) >= 0,
    changed: (c) => send(IpcChannel.islandAccount.changed, c),
    report: (event, props) =>
      void loadAnalytics()
        .then((a) => a.capture(event, props))
        .catch(() => {}),
    now: Date.now,
    random: Math.random,
  };
}

export function wireIslandAccount(deps: { send(channel: string, payload: unknown): void }): void {
  const a = new IslandAccount(accountWorld(deps.send));
  onScopeSwitchStart(() => a.switched(whenScopeSettled()));
  setIslandAccount(a);
}
