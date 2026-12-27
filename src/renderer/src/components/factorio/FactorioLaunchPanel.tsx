/**
 * FactorioLaunchPanel (261113): the Factorio launch surface in the chat
 * game aside, in the app's tokens (no game art yet). The same shape as the
 * other launch panels:
 *
 *   title
 *   pack card       (the mod download; nothing once the pack is ready)
 *   setup window    (only while open: one step at a time, SetupStepper,
 *                    from useFactorioSetupSteps)
 *   big button      "Set up" until the game is supported and the mod is
 *                   in, then "Launch" (the shared summon flow)
 *   world line      once a game is loaded
 *   help link       "How do I set up launch?", once the setup is done
 */
import React from 'react';
import { useT } from '../../lib/i18n';
import { errorCopyText, ownKeyErrorReason } from '../../lib/errors';
import { attemptSummon, stopSummonNow } from '../../lib/summonFlow';
import { isWaitingForWorld } from '../../lib/summonProgress';
import { requestGameLaunch } from '../../lib/gameLaunch';
import { useDataStore } from '../../lib/stores/useDataStore';
import { BackToSeiOffer } from '../BackToSeiOffer';
import { Button } from '../Button';
import { GamePackCard } from '../games/GamePackCard';
import { DEFAULT_STEPPER_SKIN, SetupStepper, useSetupWindow, type StepButtonProps, type StepSkin } from '../games/SetupStepper';
import { useFactorioSetupSteps, FACTORIO_GAME_NAME as GAME_NAME } from './FactorioSteps';
import styles from './factorio.module.css';

function StepButton({ kind, disabled, onClick, children }: StepButtonProps): React.ReactElement {
  return (
    <Button kind={kind === 'primary' ? 'primary' : 'quiet'} size="sm" disabled={disabled} onClick={onClick}>
      {children}
    </Button>
  );
}

const STEP_SKIN: StepSkin = {
  actions: styles.actions,
  sub: styles.sub,
  mono: styles.mono,
  link: styles.link,
  Button: StepButton,
};

export interface FactorioLaunchPanelProps {
  characterId: string;
}

export function FactorioLaunchPanel({ characterId }: FactorioLaunchPanelProps): React.ReactElement {
  const t = useT();
  const summon = useDataStore((s) => s.summons[characterId]);
  const world = useDataStore((s) => s.worlds.factorio);
  const setup = useFactorioSetupSteps(STEP_SKIN);
  const win = useSetupWindow(setup.allDone);

  const fw = world && world.game === 'factorio' ? world : null;
  const connecting = summon?.kind === 'connecting';
  const waiting = isWaitingForWorld(summon);
  // errorCopyText fills {provider} (BYOK_QUOTA, region refusal) from the message.
  const failReason = summon?.kind === 'error' ? errorCopyText(summon.error, t, summon.message) : null;
  // T822, T823: a launch or session the player's own key stopped offers the way back to Sei.
  const ownKeyReason = summon?.kind === 'error' && !summon.transient ? ownKeyErrorReason(summon.error) : null;

  const onLaunch = (): void =>
    requestGameLaunch(characterId, { id: 'factorio', name: GAME_NAME }, () => void attemptSummon(characterId, 'factorio'));

  const showSetUp = setup.known && !setup.complete && win.mode === null;
  const bigDisabled = connecting || !setup.known || (!setup.complete && win.mode !== null);

  return (
    <div className={styles.panel} data-game="factorio" aria-label={GAME_NAME}>
      <h2 className={styles.title}>{GAME_NAME}</h2>
      <GamePackCard game="factorio" />
      {win.mode ? (
        <SetupStepper
          key={win.mode}
          steps={setup.steps}
          mode={win.mode}
          onClose={win.close}
          skin={DEFAULT_STEPPER_SKIN}
          label={t('{game} setup steps', { game: GAME_NAME })}
        />
      ) : null}
      {/* While waiting for the player's game to load, the big button stops the wait (T595). */}
      <Button
        kind="primary"
        size="lg"
        disabled={bigDisabled && !waiting}
        onClick={waiting ? () => stopSummonNow(characterId) : showSetUp ? win.openSetup : onLaunch}
      >
        {waiting ? t('Stop waiting') : connecting ? t('Connecting...') : showSetUp ? t('Set up') : t('Launch')}
      </Button>
      {waiting ? <p className={styles.worldLine} role="status">{t('Waiting for your world...')}</p> : null}
      {fw?.kind === 'open' ? (
        <p className={styles.worldLine}>{fw.detail.paused ? t('Your game is loaded and paused.') : t('Your game is loaded.')}</p>
      ) : null}
      {failReason ? (
        <p className={styles.failLine} role="alert">{failReason}</p>
      ) : null}
      {ownKeyReason ? (
        <BackToSeiOffer
          surface="game"
          reason={ownKeyReason}
          lineClassName={styles.failLine}
          onSwitched={() => useDataStore.getState().setStatus({ kind: 'idle', characterId })}
        />
      ) : null}
      {setup.complete && win.mode === null ? (
        <button type="button" className={styles.helpLink} onClick={win.openHelp}>
          {t('How do I set up launch?')}
        </button>
      ) : null}
    </div>
  );
}
