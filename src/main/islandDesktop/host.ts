/** Connects the island on the desktop (desktop.ts) to the running app. Loaded only by a build that has the island (index.ts, VITE_SEI_ISLAND=1). */
import { app, dialog, Notification, powerMonitor, screen } from 'electron';
import { IpcChannel } from '../../shared/ipc';
import { restFor, type IslandDesktopTown } from '../../shared/islandDesktop';
import { normalizeUiLanguage, type UiLanguage } from '../../shared/uiLanguage';
import { anyBackseat } from '../backseat/backseatService';
import { anyBATTLESHIP } from '../battleship/battleshipService';
import { anyChess } from '../chess/chessService';
import { loadConfig } from '../configStore';
import { anyCONNECT4 } from '../connect4/connect4Service';
import { anyDraw } from '../draw/drawService';
import { loadAnalytics } from '../lazyAnalytics';
import { paths } from '../paths';
import { isScopeSwitchPending, onScopeSwitchStart, whenScopeSettled } from '../profile/scopeBarrier';
import { seilinkSupport } from '../seilink/gate';
import { seilinkHostEvents, seilinkRoomUp } from '../seilink/host/seilinkHost';
import { onIslandGone } from '../seilink/loginLaunchRuntime';
import { currentDisplays, roomDisplayForSpawn } from '../seilink/roomDisplay';
import { townOn, townOnDesk } from '../town/town';
import { installDownloadedUpdate, isUpdateOffered, onUpdateOffered } from '../updater';
import { activeCallIds } from '../voice/callState';
import { setIslandDesktop } from './current';
import { IslandDesktop } from './desktop';
import { setIslandKeepsSei } from './keeps';
import { DesktopSession } from './session';
import { readDesktopSettings, writeDesktopSettings } from './settings';
import { hideTray, showTray } from './tray';
import { NOTICE_TEXT, RESTART_TEXT } from './words';

/** A monitor that is plugged in says so several times. */
const SETTLE_MS = 1500;

export interface IslandDesktopDeps {
  town(): Promise<Omit<IslandDesktopTown, 'season'> | null>;
  /** A game with a companion runs, in a program of its own. */
  inGame(): boolean;
  send(channel: string, payload: unknown): void;
  openSei(): void;
}

const language = async (): Promise<UiLanguage> => normalizeUiLanguage((await loadConfig().catch(() => null))?.ui_language);

/** Held so that it is not collected before a click. */
let notice: Notification | null = null;

/** Brings the island back when it was on. Settles when that is decided. */
export async function wireIslandDesktop(deps: IslandDesktopDeps): Promise<IslandDesktop> {
  let trayOn = false;
  /** Any game, in Sei or in a program of its own: the island rests, and a restart asks first. */
  const playing = (): boolean => deps.inGame() || anyChess() || anyDraw() || anyCONNECT4() || anyBATTLESHIP();
  /** From the menu, where nothing shows what a restart would end: asks when something runs. */
  const restart = async (): Promise<void> => {
    if (playing() || anyBackseat() || activeCallIds().length > 0) {
      const t = RESTART_TEXT[await language()];
      const { response } = await dialog.showMessageBox({ type: 'question', message: t.title, detail: t.body, buttons: [t.yes, t.no], defaultId: 0, cancelId: 1, noLink: true });
      if (response !== 0) return;
    }
    await installDownloadedUpdate();
  };
  const drawTray = async (): Promise<void> => {
    const l = await language();
    if (trayOn) showTray(l, isUpdateOffered(), { off: () => void d.set({ on: false, via: 'tray' }), open: deps.openSei, update: () => void restart(), quit: () => app.quit() });
  };
  const d = new IslandDesktop({
    supported: () => seilinkSupport().supported,
    home: async () => !isScopeSwitchPending() && townOn(await loadConfig()),
    switching: isScopeSwitchPending,
    watch: townOnDesk,
    town: deps.town,
    rest: () => restFor({ backseat: anyBackseat(), game: playing() }),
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
      void drawTray();
    },
    gone: onIslandGone,
    notice: () => {
      if (!Notification.isSupported()) return false;
      void language().then((l) => {
        notice = new Notification(NOTICE_TEXT[l]);
        notice.on('click', deps.openSei);
        notice.show();
      });
      return true;
    },
    report: (event, props) =>
      void loadAnalytics()
        .then((a) => a.capture(event, props))
        .catch(() => {}),
  });
  setIslandDesktop(d);
  onUpdateOffered(() => void drawTray());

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
