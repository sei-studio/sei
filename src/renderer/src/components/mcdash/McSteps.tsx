/**
 * useMcSetupSteps — the Minecraft setup steps as DATA (260909), for the
 * one-step-at-a-time window on the launch panel (SetupStepper). It used to
 * be a numbered list (McSteps) drawn on the panel itself, which put three
 * steps of copy and buttons between the title and Launch; the window shows
 * one step, and the panel's big button reads "Set up" until the one-time
 * part is done.
 *
 *   1. Minecraft Java is installed (the same install scan the skin wizard
 *      runs). Not found: a Get Minecraft link + Check again, and (T813)
 *      "I use another launcher". Saying so, or an open world (which proves
 *      Java runs here), counts the step as done, drops step 2 (Sei cannot
 *      set up a launcher it did not find) and lets the panel offer Launch.
 *   2. A Sei-ready Minecraft: Fabric for a version Sei can join, as a
 *      separate "Sei" profile in the launcher, plus the companion-skin mod.
 *      One button runs the existing wizard. The step is offered until an
 *      install is ready (shared/mcSetup.ts) or the player presses "Do not
 *      show again" (UserConfig.mc_setup_dismissed); a ready install shows
 *      as done even after a dismissal.
 *   3. A world open to LAN, with the in-game steps and the waiting line.
 *      With a Sei-ready install it also offers Start Minecraft (260929),
 *      which opens the launcher on the Sei profile.
 *
 * `complete` is the ONE-TIME part (1 and 2, or 2 dismissed): it is what
 * flips the panel's button from "Set up" to "Launch" and reveals the
 * "How do I set up launch?" link. Step 3 is per session, and the summon
 * flow's own setup modal covers a Launch pressed with no world open.
 *
 * Why a standing step and not the modal alone: the wizard was offered once
 * at onboarding and once on the first Minecraft open, and a player who
 * clicked past it had no path back except Settings. The step is also where
 * the VERSION requirement lives: before this, a player whose launcher was
 * on a snapshot found out from a summon error, after opening a world.
 */
import React, { useEffect } from 'react';
import { supportedVersions } from 'minecraft-protocol/src/version.js';
import type { McOtherLauncher } from '@shared/ipc';
import { mcScanFound } from '@shared/setupTelemetry';
import { useT } from '../../lib/i18n';
import { MC_NEWEST_JOINABLE } from '../../lib/mcVersions';
import { sei } from '../../lib/ipcClient';
import { useDataStore } from '../../lib/stores/useDataStore';
import { useWizardStore } from '../../lib/stores/useWizardStore';
import { SearchingLine, type SetupStep, type StepSkin } from '../games/SetupStepper';
import { trackSetupStep } from '../../lib/setupTelemetry';
import { useMcSetupStore, selectReadyVersion, selectStartVersion } from './useMcSetupStore';
import { useFirewallHint, useStartMinecraft } from './useStartMinecraft';

const POLL_MS = 10_000;
const GET_MINECRAFT_URL = 'https://www.minecraft.net/download';

/**
 * Newest Minecraft Java version Sei can join (260929: the sorted joinable
 * list's end, shared with every other "up to" line, not the table's last
 * entry, whose order is not a contract).
 */
const LATEST_SUPPORTED: string = MC_NEWEST_JOINABLE;

const LAN_STEPS: readonly string[] = [
  'Launch Minecraft and open your singleplayer world.',
  'Press ESC, then choose Open to LAN.',
  'Click Start LAN World.',
];

/** The nothing-found step's way out for a launcher Sei does not know (T813). */
const OTHER_LAUNCHER_LINE =
  'Playing Java Edition in another launcher? That works too. Open your world there and choose Open to LAN.';

/** Third-party launcher names, as their makers write them (not translated). */
export const OTHER_LAUNCHER_NAMES: Record<McOtherLauncher, string> = {
  prism: 'Prism Launcher',
  multimc: 'MultiMC',
  modrinth: 'Modrinth App',
  atlauncher: 'ATLauncher',
};

/** "Prism Launcher" / "Prism Launcher, ATLauncher": each launcher once, scan order. */
export function otherLauncherList(launchers: readonly McOtherLauncher[]): string {
  return [...new Set(launchers)].map((l) => OTHER_LAUNCHER_NAMES[l]).join(', ');
}

/** Open the official launcher (no profile); when it is not there, the download page. */
async function openOfficialLauncher(): Promise<void> {
  try {
    const r = typeof sei.openMinecraftLauncher === 'function' ? await sei.openMinecraftLauncher() : null;
    if (r?.ok) return;
  } catch {
    /* fall through to the download page */
  }
  void sei.openExternal(GET_MINECRAFT_URL);
}

export interface McSetup {
  steps: SetupStep[];
  /** The one-time part is done (or dismissed): the panel may offer Launch. */
  complete: boolean;
  /** Every step, the open world included. */
  allDone: boolean;
  /** The first scan has answered; before that the panel shows a disabled Launch. */
  known: boolean;
}

export function useMcSetupSteps(skin: StepSkin): McSetup {
  const t = useT();
  const installs = useMcSetupStore((s) => s.installs);
  const extras = useMcSetupStore((s) => s.extras);
  const dismissed = useMcSetupStore((s) => s.dismissed);
  const otherLauncher = useMcSetupStore((s) => s.otherLauncher);
  const setOtherLauncher = useMcSetupStore((s) => s.setOtherLauncher);
  const scan = useMcSetupStore((s) => s.scan);
  const hydrate = useMcSetupStore((s) => s.hydrate);
  const dismiss = useMcSetupStore((s) => s.dismiss);
  const openWizard = useWizardStore((s) => s.openWizard);
  const wizardOpen = useWizardStore((s) => s.open);
  const lan = useDataStore((s) => s.lan);
  const worldOpen = lan.kind === 'open';
  const { Button } = skin;
  const launcher = useStartMinecraft();
  const firewallHint = useFirewallHint();

  const readyVersion = selectReadyVersion(installs, supportedVersions);
  // A ready CurseForge pack starts from its own app, not from this button.
  const startVersion = selectStartVersion(installs, supportedVersions);
  const found = installs == null ? null : installs.length > 0;
  // 261104: why the scan found no usable Java install, best first.
  const scanFound = installs == null ? null : mcScanFound(installs, extras);
  // Java lives in a launcher Sei cannot set up: the companion still joins a
  // LAN world from it, so the panel may offer Launch.
  const javaElsewhere = scanFound === 'other_launcher';
  // T813: the scan found no Java, but a world is open or the player says they
  // play from a launcher Sei does not know. Joining does not need the scan.
  const javaUnseen = found === false && !javaElsewhere && (worldOpen || otherLauncher);
  const otherNames = extras ? otherLauncherList(extras.others.map((o) => o.launcher)) : '';
  const installDone = readyVersion != null;
  // Hidden once dismissed, unless it has since become true (a cheap positive).
  const showInstallStep = !javaUnseen && (installDone || dismissed !== true);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  // Scan on mount, on a slow poll while the setup is not done, and whenever
  // the wizard closes (a finished run flips the step without a click).
  useEffect(() => {
    if (wizardOpen) return;
    void scan();
    if (installDone) return;
    const id = setInterval(() => void scan(), POLL_MS);
    return () => clearInterval(id);
  }, [scan, installDone, wizardOpen]);

  const onOtherLauncher = (): void => {
    trackSetupStep({ game: 'minecraft', step: 'other_launcher', outcome: 'ok' });
    void setOtherLauncher();
  };

  const steps: SetupStep[] = [
    {
      id: 'game',
      title: t('Minecraft Java Edition'),
      // Java in another launcher stays not done so the window opens on this
      // note (what Sei can and cannot do there); `complete` still offers Launch.
      done: found === true || javaUnseen,
      body:
        found === null ? (
          <span>{t('Looking for Minecraft on this computer...')}</span>
        ) : found ? (
          <span>{t('Minecraft Java Edition is installed.')}</span>
        ) : javaElsewhere ? (
          <span>
            {t("Minecraft Java found in {launcher}. Sei can't add its setup there, but your companion can still join: open a world there on a version up to {latest} and choose Open to LAN.", { launcher: otherNames, latest: LATEST_SUPPORTED })}
          </span>
        ) : javaUnseen && worldOpen ? (
          <span>{t('Your world is open to LAN.')}</span>
        ) : javaUnseen ? (
          <>
            <span>{t(OTHER_LAUNCHER_LINE)}</span>
            <div className={skin.actions}>
              <Button kind="quiet" onClick={() => void sei.openExternal(GET_MINECRAFT_URL)}>{t('Get Minecraft')}</Button>
              <Button kind="quiet" onClick={() => void scan()}>{t('Check again')}</Button>
            </div>
          </>
        ) : scanFound === 'bedrock_only' || scanFound === 'launcher_only' ? (
          <>
            <span>
              {scanFound === 'bedrock_only'
                ? t('Sei needs Minecraft Java Edition, and this computer only has Bedrock Edition. If you own Minecraft for Windows, you most likely own Java Edition too: since 2022 the two come together.')
                : t("The Minecraft Launcher is installed, but Java Edition hasn't been played on this computer yet.")}
            </span>
            <span>{t('Open the Minecraft Launcher, choose Minecraft: Java Edition, and press Play once. Then check again.')}</span>
            <div className={skin.actions}>
              <Button kind="primary" onClick={() => void openOfficialLauncher()}>{t('Open Minecraft Launcher')}</Button>
              <Button kind="quiet" onClick={() => void scan()}>{t('Check again')}</Button>
            </div>
          </>
        ) : (
          <>
            <span>{t('Install Minecraft Java Edition from minecraft.net, then check again.')}</span>
            <div className={skin.actions}>
              <Button kind="primary" onClick={() => void sei.openExternal(GET_MINECRAFT_URL)}>{t('Get Minecraft')}</Button>
              <Button kind="quiet" onClick={() => void scan()}>{t('Check again')}</Button>
            </div>
            <span className={skin.sub}>{t(OTHER_LAUNCHER_LINE)}</span>
            <div className={skin.actions}>
              <button type="button" className={skin.link} onClick={onOtherLauncher}>{t('I use another launcher')}</button>
            </div>
          </>
        ),
    },
  ];

  if (showInstallStep) {
    steps.push({
      id: 'install',
      title: t('A Sei-ready Minecraft'),
      done: installDone,
      body: installDone ? (
        <span>{t('Your Minecraft is Sei-ready: Fabric for {version} with companion skins. Pick the "Sei {version}" profile in the launcher.', { version: readyVersion })}</span>
      ) : javaElsewhere ? (
        <>
          <span>{t('To see companion skins in your game, use the official Minecraft Launcher, where Sei can set everything up.')}</span>
          <div className={skin.actions}>
            <button type="button" className={skin.link} onClick={() => void dismiss()}>{t('Do not show again')}</button>
          </div>
        </>
      ) : (
        <>
          <span>
            {t('Set up a Sei-ready Minecraft: a separate "Sei" profile in your launcher on a version Sei can join (up to {latest}), with Fabric and the companion-skin mod. One time, about a minute. Your own profile is not changed.', { latest: LATEST_SUPPORTED })}
          </span>
          <div className={skin.actions}>
            <Button kind="primary" disabled={!found} onClick={() => openWizard(false)}>{t('Set up')}</Button>
            <button type="button" className={skin.link} onClick={() => void dismiss()}>{t('Do not show again')}</button>
          </div>
        </>
      ),
    });
  }

  steps.push({
    id: 'world',
    title: t('A world open to LAN'),
    done: worldOpen,
    body: worldOpen ? (
      <span>{t('Your world is open to LAN.')}</span>
    ) : (
      <>
        <span>{t('Open a world to LAN:')}</span>
        {LAN_STEPS.map((step) => (
          <span key={step} className={skin.sub}>{t(step)}</span>
        ))}
        <span className={skin.sub}>{t('Your world needs a supported Minecraft Java version. Sei supports versions up to {latest}.', { latest: LATEST_SUPPORTED })}</span>
        {firewallHint ? <span className={skin.sub}>{firewallHint}</span> : null}
        {startVersion ? (
          <div className={skin.actions}>
            <Button kind="primary" disabled={launcher.busy} onClick={() => void launcher.start(startVersion)}>
              {t('Start Minecraft')}
            </Button>
          </div>
        ) : null}
        {launcher.note ? <span className={skin.sub} role="status">{launcher.note.text}</span> : null}
        {found || javaElsewhere || javaUnseen ? <SearchingLine label={t('Waiting for your world...')} className={skin.sub} /> : null}
      </>
    ),
  });

  return {
    steps,
    complete: (found === true && (installDone || dismissed === true)) || javaElsewhere || javaUnseen,
    allDone: steps.every((s) => s.done),
    known: installs != null,
  };
}
