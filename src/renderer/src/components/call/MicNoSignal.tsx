/**
 * "No sound is coming from your microphone." (261228, T853): one line with
 * two answers on the live call, and the microphone check behind the first.
 * Drawn as the call's other actionable notice (the STT fallback offer), and
 * the same everywhere the call has controls: the call screen, the share view
 * and a game's call row. What it shows lives in callMic.ts, so changing the
 * view neither repeats nor restarts it. Hidden while muted: then silence is
 * the player's own choice.
 */
import React, { useEffect, useState } from 'react';
import { useT } from '../../lib/i18n';
import { sei } from '../../lib/ipcClient';
import { useUiStore } from '../../lib/stores/useUiStore';
import { callMicLevel } from '../../lib/stores/useVoiceStore';
import { checkCallMic, justListening, pickCallMic, useCallMicStore } from '../../lib/voice/callMic';
import { micDeviceIdOf } from '../../lib/voice/micPrefs';
import { MicDeviceSelect, MicMeter, micMissing, useMicDevices } from '../settings/MicParts';
import { Button } from '../Button';
import call from '../../screens/VoiceCallScreen.module.css';
import styles from './MicNoSignal.module.css';

/** How often the meter reads the call's level (a frame is 128 ms). */
const METER_MS = 100;

/** `meter={false}`: nothing is open to measure (CallTyping). */
export function MicCheck({ focus, meter = true }: { focus: boolean; meter?: boolean }): React.ReactElement {
  const t = useT();
  const failed = useCallMicStore((s) => s.failed);
  const { devices, listed } = useMicDevices();
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [level, setLevel] = useState({ rms: 0, openLevel: 0 });

  useEffect(() => {
    let on = true;
    void sei
      .getConfig()
      .then((c) => on && setPicked(micDeviceIdOf(c.mic_device_id)))
      .catch(() => {});
    const timer = setInterval(() => setLevel(callMicLevel()), METER_MS);
    return () => {
      on = false;
      clearInterval(timer);
    };
  }, []);

  return (
    <div className={styles.check}>
      <MicDeviceSelect
        devices={devices}
        autoFocus={focus}
        value={picked && !micMissing(picked, devices, listed) ? picked : ''}
        onPick={(id) => {
          setPicked(id);
          void pickCallMic(id);
        }}
      />
      {meter ? <MicMeter level={level.rms} bar={level.openLevel} active /> : null}
      <Button kind="quiet" size="sm" onClick={() => checkCallMic(false)}>
        {t('Done')}
      </Button>
      {failed ? (
        <p className={`${call.fallbackText} ${styles.failed}`} role="status">
          {t('Could not open the microphone. Another app may be using it.')}
        </p>
      ) : null}
    </div>
  );
}

export function MicNoSignal(): React.ReactElement | null {
  const t = useT();
  const noSignal = useCallMicStore((s) => s.noSignal);
  const checking = useCallMicStore((s) => s.checking);
  const moveFocus = useCallMicStore((s) => s.moveFocus);
  const muted = useUiStore((s) => s.callMuted);
  const missing = useCallMicStore((s) => s.missing !== null);
  useEffect(() => {
    if (moveFocus) useCallMicStore.setState({ moveFocus: false });
  }, [moveFocus]);
  if (muted || missing || !(noSignal || checking)) return null;
  return (
    <div className={`${call.fallbackPrompt} ${styles.prompt}`} data-testid="mic-no-signal">
      {noSignal ? <p className={call.fallbackText} role="status">{t('No sound is coming from your microphone.')}</p> : null}
      {checking ? (
        <MicCheck focus={moveFocus} />
      ) : (
        <div className={call.fallbackActions}>
          <Button kind="quiet" size="sm" onClick={justListening}>
            {t('Just listening')}
          </Button>
          <Button kind="primary" size="sm" autoFocus={moveFocus} onClick={() => checkCallMic(true)}>
            {t('Check microphone')}
          </Button>
        </div>
      )}
    </div>
  );
}
