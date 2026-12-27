/**
 * useTerrariaSetupSteps (261113): the Terraria setup steps as DATA, shared
 * by the launch panel's one-step window (SetupStepper) and the setup modal a
 * pending summon opens (TerrariaSteps, the token-styled numbered list).
 *
 *   1. tModLoader is installed     (Sei reads the Steam library)
 *   2. the Sei mod is in           (one button: Sei copies + enables it; a
 *                                   quiet one takes it out again)
 *   3. tModLoader is running       (the mod answers its hello; a copy Steam
 *                                   does not have is the player's to start)
 *   4. a world is open             (single player or Host and Play)
 *
 * While no world is open it polls detection every few seconds. Main's world
 * watcher (useDataStore.worlds.terraria) carries steps 3 and 4.
 */
import React, { useEffect, useState } from 'react';
import { useT } from '../../lib/i18n';
import { userFacingDetail } from '../../lib/errors';
import { Button } from '../Button';
import { useDataStore } from '../../lib/stores/useDataStore';
import { terrariaFound } from '@shared/terrariaIpc';
import { SearchingLine, type SetupStep, type StepButtonProps, type StepSkin } from '../games/SetupStepper';
import { useTerrariaStore } from './useTerrariaStore';
import styles from './terraria.module.css';

const POLL_MS = 3000;
export const TERRARIA_GAME_NAME = 'Terraria';

export interface TerrariaSetup {
  steps: SetupStep[];
  /** tModLoader is (or may be) there and the mod is in: the panel may offer Launch. */
  complete: boolean;
  allDone: boolean;
  known: boolean;
}

export function useTerrariaSetupSteps(skin: StepSkin): TerrariaSetup {
  const t = useT();
  const setup = useTerrariaStore((s) => s.setup);
  const installBusy = useTerrariaStore((s) => s.installBusy);
  const launching = useTerrariaStore((s) => s.launching);
  const failure = useTerrariaStore((s) => s.failure);
  const modNotUpdated = useTerrariaStore((s) => s.modNotUpdated);
  const refresh = useTerrariaStore((s) => s.refresh);
  const runInstall = useTerrariaStore((s) => s.runInstall);
  const launchGame = useTerrariaStore((s) => s.launchGame);
  const world = useDataStore((s) => s.worlds.terraria);
  const tw = world && world.game === 'terraria' ? world : null;
  const worldOpen = tw?.kind === 'open';
  const { Button: SkinButton } = skin;

  useEffect(() => {
    void refresh();
    if (worldOpen) return;
    const id = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(id);
  }, [refresh, worldOpen]);

  // The mod answering proves every earlier step whatever detection said.
  const running = worldOpen || tw?.kind === 'no_world' || tw?.kind === 'joined_other';
  // null = the Steam library could not be read: do not block on it.
  const tmlOk = running || (setup != null && terrariaFound(setup));
  const startsItself = setup != null && !setup.steamLaunch;
  const modReady = running || (setup != null && setup.modInstalled && setup.modEnabled && setup.linked);
  // In, but the player switched it off in tModLoader: say so, never switch it on unasked.
  const modOff = !modReady && setup != null && setup.modInstalled && !setup.modEnabled;
  const installFail = failure?.action === 'install' ? failure : null;
  const launchFail = failure?.action === 'launch' ? failure : null;
  // Main's text goes under the copy only when it reads as a sentence for
  // people; an error code or stack is dropped (261119 rule, lib/errors.ts).
  const installDetail = installFail ? detailLine(installFail.message) : null;
  const launchDetail = launchFail?.reason === 'failed' ? detailLine(launchFail.message) : null;

  const steps: SetupStep[] = [
    {
      id: 'game',
      title: 'tModLoader',
      done: tmlOk,
      body:
        setup == null && !running ? (
          <span>{t('Looking for tModLoader on this computer...')}</span>
        ) : !tmlOk ? (
          <>
            <span>{t('Install tModLoader from Steam. It is free for everyone who owns Terraria. Then check again.')}</span>
            <span className={skin.sub}>{t('Terraria from GOG? Get tModLoader from its GitHub page, start it once, then check again.')}</span>
            <div className={skin.actions}>
              <SkinButton kind="primary" onClick={() => void refresh()}>{t('Check again')}</SkinButton>
            </div>
          </>
        ) : setup?.tmlInstalled === null && !setup.saveDirFound && !running ? (
          <span>{t('Sei could not read your Steam library. If tModLoader is installed, carry on.')}</span>
        ) : setup?.tmlInstalled !== true && !running ? (
          <span>{t('tModLoader has run on this computer. If you removed it, install it again first.')}</span>
        ) : (
          <span>{t('tModLoader is installed.')}</span>
        ),
    },
    {
      id: 'mod',
      title: t('The Sei mod'),
      done: modReady,
      body: modReady ? (
        <>
          <span>{t('The Sei mod is in tModLoader (v{version}).', { version: setup?.modVersion ?? '?' })}</span>
          <RemoveMod skin={skin} />
        </>
      ) : (
        <>
          {installFail ? (
            <>
              <span role="alert">{t("Couldn't add the Sei mod.")}</span>
              {installDetail ? <span className={skin.sub}>{installDetail}</span> : null}
            </>
          ) : modOff ? (
            <>
              <span>{t('The Sei mod is switched off in tModLoader. Your companion joins your world through it.')}</span>
              <span className={skin.sub}>{t('Close tModLoader first if it is open.')}</span>
            </>
          ) : (
            <>
              <span>{t('Add the Sei mod. Your companion joins your world through it.')}</span>
              <span className={skin.sub}>{t('Close tModLoader first if it is open.')}</span>
            </>
          )}
          <div className={skin.actions}>
            <SkinButton kind="primary" disabled={installBusy || launching || !tmlOk} onClick={() => void runInstall()}>
              {installFail ? t('Try again') : modOff ? t('Switch it on') : t('Add the Sei mod')}
            </SkinButton>
          </div>
          {modOff ? <RemoveMod skin={skin} /> : null}
        </>
      ),
    },
    {
      id: 'run',
      title: t('Start tModLoader'),
      done: running,
      body: running ? (
        <>
          <span>{t('tModLoader is running with the Sei mod.')}</span>
          {modNotUpdated ? <span className={skin.sub}>{t("Couldn't update the Sei mod. Your companion uses the older one for now.")}</span> : null}
        </>
      ) : startsItself ? (
        <>
          <span>{t('Start tModLoader the way you usually do. Sei sees it once it is open.')}</span>
          {modNotUpdated ? (
            <span className={skin.sub} role="alert">{t("Couldn't update the Sei mod. Your companion uses the older one for now.")}</span>
          ) : setup.modOutdated ? (
            <span className={skin.sub}>{t('There is a newer Sei mod.')} {t('Close tModLoader first if it is open.')}</span>
          ) : null}
          {setup.modOutdated ? (
            <div className={skin.actions}>
              <SkinButton kind="primary" disabled={launching || installBusy} onClick={() => void launchGame()}>{t('Update the Sei mod')}</SkinButton>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <span>{t('Start tModLoader from here or from Steam.')}</span>
          {launchFail ? (
            <>
              <span role="alert">{launchFail.reason === 'failed' ? t("Couldn't start tModLoader.") : t('Finish the steps above first.')}</span>
              {launchDetail ? <span className={skin.sub}>{launchDetail}</span> : null}
            </>
          ) : null}
          <div className={skin.actions}>
            <SkinButton kind="primary" disabled={launching || installBusy || !tmlOk} onClick={() => void launchGame()}>
              {launching ? t('Starting tModLoader...') : t('Launch tModLoader')}
            </SkinButton>
          </div>
        </>
      ),
    },
    {
      id: 'load',
      title: t('A world open'),
      done: worldOpen,
      body: worldOpen ? (
        <span>{t('Your world is open.')}</span>
      ) : tw?.kind === 'joined_other' ? (
        <span role="alert">{t("You joined someone else's server. Your companion can only join a world this computer runs.")}</span>
      ) : (
        <>
          <span>{t('Open a world in Single Player, or use Host and Play. Your companion joins worlds this computer runs.')}</span>
          <span className={skin.sub}>{t('Single Player stops while another window is in front. Host and Play keeps going.')}</span>
          {running ? <SearchingLine label={t('Waiting for your world...')} className={skin.sub} /> : null}
        </>
      ),
    },
  ];

  return {
    steps,
    complete: tmlOk && modReady,
    allDone: steps.every((s) => s.done),
    known: setup != null || running,
  };
}

/** Taking the mod out again: a quiet button, one line on what it does, and a second press. */
function RemoveMod({ skin }: { skin: StepSkin }): React.ReactElement {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const busy = useTerrariaStore((s) => s.installBusy || s.launching);
  const failure = useTerrariaStore((s) => (s.failure?.action === 'remove' ? s.failure : null));
  const removeMod = useTerrariaStore((s) => s.removeMod);
  const { Button: SkinButton } = skin;
  if (!asking) {
    return (
      <button type="button" className={skin.link} onClick={() => setAsking(true)}>{t('Remove the Sei mod')}</button>
    );
  }
  const detail = failure && failure.reason !== 'running' ? detailLine(failure.message) : null;
  return (
    <>
      {failure ? (
        <>
          <span role="alert">
            {failure.reason === 'running' ? t('Close tModLoader first, then try again.') : t("Couldn't remove the Sei mod.")}
          </span>
          {detail ? <span className={skin.sub}>{detail}</span> : null}
        </>
      ) : (
        <span className={skin.sub}>{t('Your worlds, your characters and your other mods stay as they are.')}</span>
      )}
      <div className={skin.actions}>
        <SkinButton kind="quiet" disabled={busy} onClick={() => void removeMod()}>{t('Remove')}</SkinButton>
        <SkinButton kind="quiet" disabled={busy} onClick={() => setAsking(false)}>{t('Cancel')}</SkinButton>
      </div>
    </>
  );
}

function detailLine(message: string): string | null {
  return userFacingDetail(message.replace(/^[A-Z_]+:\s*/, ''));
}

/* ── The token-styled numbered list (the setup modal's body) ── */

function TokenStepButton({ kind, disabled, onClick, children }: StepButtonProps): React.ReactElement {
  return (
    <Button kind={kind === 'primary' ? 'primary' : 'quiet'} size="sm" disabled={disabled} onClick={onClick}>
      {children}
    </Button>
  );
}

export const TERRARIA_TOKEN_SKIN: StepSkin = {
  actions: styles.actions,
  sub: styles.sub,
  mono: styles.mono,
  link: styles.link,
  Button: TokenStepButton,
};

type Tone = 'done' | 'now' | 'later';

function Step({ index, tone, children }: { index: number; tone: Tone; children: React.ReactNode }): React.ReactElement {
  const cls = tone === 'done' ? styles.stepDone : tone === 'now' ? styles.stepNow : styles.stepLater;
  return (
    <li className={`${styles.step} ${cls ?? ''}`} aria-current={tone === 'now' ? 'step' : undefined}>
      <span className={styles.stepNumber} aria-hidden="true">
        {tone === 'done' ? '✓' : String(index).padStart(2, '0')}
      </span>
      <div className={styles.stepBody}>{children}</div>
    </li>
  );
}

/** Every step at once, in the app's tokens: the setup modal's body. */
export function TerrariaSteps(): React.ReactElement {
  const t = useT();
  const { steps } = useTerrariaSetupSteps(TERRARIA_TOKEN_SKIN);
  const firstOpen = steps.findIndex((s) => !s.done);
  return (
    <ol className={styles.steps} aria-label={t('{game} setup steps', { game: TERRARIA_GAME_NAME })}>
      {steps.map((s, i) => (
        <Step key={s.id} index={i + 1} tone={s.done ? 'done' : i === firstOpen ? 'now' : 'later'}>
          {s.body}
        </Step>
      ))}
    </ol>
  );
}
