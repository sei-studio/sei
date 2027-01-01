/** Connects the island on the desktop (desktop.ts) to the running app. Loaded only by a build that has the island (index.ts, VITE_SEI_ISLAND=1). */
import { app, powerMonitor, screen } from 'electron';
import { IpcChannel } from '../../shared/ipc';
import { restFor, type IslandDesktopTown } from '../../shared/islandDesktop';
import { normalizeUiLanguage } from '../../shared/uiLanguage';
import { anyBackseat } from '../backseat/backseatService';
import { anyChess } from '../chess/chessService';
import { loadConfig } from '../configStore';
import { anyDraw } from '../draw/drawService';
import { loadAnalytics } from '../lazyAnalytics';
import { paths } from '../paths';
import { isScopeSwitchPending, onScopeSwitchStart, whenScopeSettled } from '../profile/scopeBarrier';
import { seilinkSupport } from '../seilink/gate';
import { seilinkHostEvents, seilinkRoomUp } from '../seilink/host/seilinkHost';
import { onIslandGone } from '../seilink/loginLaunchRuntime';
import { currentDisplays, roomDisplayForSpawn } from '../seilink/roomDisplay';
import { townOn, townOnDesk } from '../town/town';
import { setIslandDesktop } from './current';
import { IslandDesktop } from './desktop';
import { setIslandKeepsSei } from './keeps';
import { DesktopSession } from './session';
import { readDesktopSettings, writeDesktopSettings } from './settings';
import { hideTray, showTray } from './tray';

/** A monitor that is plugged in says so several times. */
const SETTLE_MS = 1500;

export interface IslandDesktopDeps {
  town(): Promise<Omit<IslandDesktopTown, 'season'> | null>;
  /** A game with a companion runs, in a program of its own. */
  inGame(): boolean;
  send(channel: string, payload: unknown): void;
  openSei(): void;
}

/** Brings the island back when it was on. Settles when that is decided. */
export async function wireIslandDesktop(deps: IslandDesktopDeps): Promise<IslandDesktop> {
  let trayOn = false;
  const d = new IslandDesktop({
    supported: () => seilinkSupport().supported,
    home: async () => !isScopeSwitchPending() && townOn(await loadConfig()),
    watch: townOnDesk,
    town: deps.town,
    rest: () => restFor({ backseat: anyBackseat(), game: deps.inGame() || anyChess() || anyDraw() }),
    power: () => ({ battery: powerMonitor.isOnBatteryPower(), idleSeconds: powerMonitor.getSystemIdleTime() }),
    displays: currentDisplays,
    room: () => {
      if (!seilinkRoomUp()) return null;
      const all = currentDisplays();
      return roomDisplayForSpawn({ restored: false, report: false }).display ?? (all.find((x) => x.primary) ?? all[0])?.id ?? null;
    },
    read: () => readDesktopSettings(paths.userData()),
    write: (s) => writeDesktopSettings(paths.userData(), s),
    session: (display, ev) => new DesktopSession(display, ev),
    changed: (s) => deps.send(IpcChannel.islandDesktop.changed, s),
    tray: (on) => {
      trayOn = on;
      setIslandKeepsSei(on);
      if (!on) return hideTray();
      void loadConfig()
        .catch(() => null)
        .then((cfg) => {
          if (trayOn) showTray(normalizeUiLanguage(cfg?.ui_language), { off: () => void d.set({ on: false, via: 'tray' }), open: deps.openSei, quit: () => app.quit() });
        });
    },
    gone: onIslandGone,
    report: (event, props) =>
      void loadAnalytics()
        .then((a) => a.capture(event, props))
        .catch(() => {}),
  });
  setIslandDesktop(d);

  let later: NodeJS.Timeout | null = null;
  const soon = (ms = SETTLE_MS) => (): void => {
    if (later) clearTimeout(later);
    later = setTimeout(() => void d.sync(), ms);
  };
  screen.on('display-added', soon());
  screen.on('display-removed', soon());
  screen.on('display-metrics-changed', soon());
  seilinkHostEvents.on('status', soon(100));
  powerMonitor.on('suspend', () => d.suspend());
  powerMonitor.on('resume', () => d.resume('resume'));
  powerMonitor.on('unlock-screen', () => d.resume('unlock-screen'));
  onScopeSwitchStart(() => {
    void d.scopeEnds();
    void whenScopeSettled().then(() => d.sync());
  });

  await whenScopeSettled();
  await d.sync();
  return d;
}
