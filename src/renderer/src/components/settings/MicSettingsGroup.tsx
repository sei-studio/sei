/**
 * Settings > Microphone (261127, in-app feedback: "no microphone settings,
 * mic settings would be AMAZING").
 *
 * Three rows, in the same row style as every other group:
 *   Input device  the system default, or a specific input (micPrefs.ts).
 *   Input level   a live meter, opened only on Test, so visiting Settings
 *                 never lights the OS mic indicator or asks for permission.
 *                 The tick marks where speech starts at the current
 *                 sensitivity, measured the way the call measures it (the
 *                 room's noise floor times the open factor).
 *   Sensitivity   one slider over the call VAD's speech-open threshold, with
 *                 a Reset that only shows off the default.
 *
 * Device labels are empty until the app has mic permission, so unlabeled
 * inputs read "Microphone 1, 2, ..." and the list is read again once Test
 * opens the mic. A refusal (macOS privacy, the Windows switch) is one line
 * with a link to the OS page.
 *
 * Analytics (shape only): mic_settings_changed {setting, value bucket},
 * mic_test {result}, mic_device_fallback {surface: 'settings'}.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../Button';
import { InfoTip } from '../InfoTip';
import { useT } from '../../lib/i18n';
import { sei } from '../../lib/ipcClient';
import {
  MIC_SENSITIVITY_DEFAULT,
  micDeviceIdOf,
  micGateScale,
  micSensitivityBucket,
  micSensitivityOf,
  openMicStream,
} from '../../lib/voice/micPrefs';
import { openThresholdOf, voicedMsOf } from '../../lib/voice/dictation';
import { createMicGain, createQuietVoice, micKeyOf, savedMicLevel } from '../../lib/voice/micGain';
import { applyMicDeviceToCall } from '../../lib/voice/callMic';
import { applyMicSensitivityToCall } from '../../lib/stores/useVoiceStore';
import { MicDeviceSelect, MicMeter, micMissing, useMicDevices } from './MicParts';
import {
  isPermissionRefusal,
  micPreflight,
  openPermissionSettings,
} from '../../lib/permissions/permissionFlow';
import styles from '../../screens/SettingsScreen.module.css';
import mic from './MicSettingsGroup.module.css';

export interface MicSettingsGroupProps {
  deviceId: string | undefined;
  sensitivity: number | undefined;
  onSave: (patch: { mic_device_id?: string; mic_sensitivity?: number }) => void;
}

type Hint = 'denied' | 'fallback' | 'missing' | 'error' | null;

/** A test stops itself after this long, so the mic is never left open. */
const TEST_MAX_MS = 60_000;
function track(event: string, props: Record<string, string>): void {
  try {
    sei.track(event, props);
  } catch {
    /* analytics is never load-bearing */
  }
}

export function MicSettingsGroup({ deviceId, sensitivity, onSave }: MicSettingsGroupProps): React.ReactElement {
  const t = useT();
  const savedId = micDeviceIdOf(deviceId);
  const { devices, listed, refresh } = useMicDevices();
  const [sens, setSens] = useState(micSensitivityOf(sensitivity));
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState(0);
  const [bar, setBar] = useState(0);
  /** 270102 (T916): a call turns this microphone up, and so does the meter. */
  const [raised, setRaised] = useState(false);
  const [hint, setHint] = useState<Hint>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const sensRef = useRef(sens);
  sensRef.current = sens;

  useEffect(() => setSens(micSensitivityOf(sensitivity)), [sensitivity]);

  const stopTest = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
    setTesting(false);
    setLevel(0);
  }, []);

  useEffect(() => stopTest, [stopTest]);

  const startTest = useCallback(
    async (id: string | undefined) => {
      stopTest();
      setHint(null);
      setRaised(false);
      if ((await micPreflight()) !== 'ok') {
        setHint('denied');
        track('mic_test', { result: 'denied' });
        return;
      }
      let stream: MediaStream;
      let fellBack = false;
      try {
        const opened = await openMicStream(id);
        stream = opened.stream;
        fellBack = opened.fellBack;
      } catch (err) {
        const denied = isPermissionRefusal(err);
        setHint(denied ? 'denied' : 'error');
        track('mic_test', { result: denied ? 'denied' : 'error' });
        return;
      }
      track('mic_test', { result: 'ok' });
      if (fellBack) {
        setHint('fallback');
        track('mic_device_fallback', { surface: 'settings' });
      }
      // Labels appear once the mic is open.
      void refresh();
      // The call's own rate, so a frame means the same here.
      const ctx = new AudioContext({ sampleRate: 16_000 });
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Float32Array(analyser.fftSize);
      // The call's noise floor, tracked the same way (dictation.ts): an EMA
      // over the frames that do not open speech.
      let floor = 0.008;
      // What a call learned about this microphone; nothing is saved from here.
      const micGain = createMicGain({ saved: savedMicLevel(micKeyOf(stream.getAudioTracks?.()[0])) });
      const quietVoice = createQuietVoice();
      const frameMs = (buf.length / 16_000) * 1000;
      let frameAt = 0;
      let raf = 0;
      const tick = (): void => {
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i += 1) sum += buf[i] * buf[i];
        const rms = Math.sqrt(sum / buf.length);
        const now = performance.now();
        if (micGain.unknown() && now - frameAt >= frameMs) {
          frameAt = now;
          const quiet = quietVoice.note({ rms, ms: frameMs, noiseFloor: floor, voicedMs: (b) => voicedMsOf(buf, b) }, now);
          if (quiet) micGain.quietVoice(quiet);
        }
        const gain = 10 ** (micGain.db() / 20);
        if (gain > 1) setRaised(true);
        const open = openThresholdOf(floor * gain, micGateScale(sensRef.current));
        if (rms * gain < open) floor = floor * 0.98 + rms * 0.02;
        setLevel(rms * gain);
        setBar(open);
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      const timer = window.setTimeout(() => stopTest(), TEST_MAX_MS);
      stopRef.current = () => {
        cancelAnimationFrame(raf);
        window.clearTimeout(timer);
        stream.getTracks().forEach((tr) => tr.stop());
        void ctx.close().catch(() => {});
      };
      setTesting(true);
    },
    [refresh, stopTest],
  );

  const pickDevice = (id: string | undefined): void => {
    onSave({ mic_device_id: id ?? '' });
    void applyMicDeviceToCall(id);
    setHint(null);
    track('mic_settings_changed', { setting: 'device', value: id ? 'specific' : 'default' });
    if (testing) void startTest(id);
  };

  const commitSens = (next: number): void => {
    const v = micSensitivityOf(next);
    if (v === micSensitivityOf(sensitivity)) return;
    onSave({ mic_sensitivity: v });
    applyMicSensitivityToCall(v);
    track('mic_settings_changed', { setting: 'sensitivity', value: micSensitivityBucket(v) });
  };

  const resetSens = (): void => {
    setSens(MIC_SENSITIVITY_DEFAULT);
    onSave({ mic_sensitivity: MIC_SENSITIVITY_DEFAULT });
    applyMicSensitivityToCall(MIC_SENSITIVITY_DEFAULT);
    track('mic_settings_changed', { setting: 'sensitivity_reset', value: 'default' });
  };

  const savedMissing = micMissing(savedId, devices, listed);
  const shownHint: Hint = hint ?? (savedMissing ? 'missing' : null);
  const selectValue = savedId && !savedMissing ? savedId : '';

  return (
    <div className={styles.group} data-testid="settings-microphone">
      <h3 className={styles.groupTitle}>{t('Microphone') /* >Microphone< */}</h3>
      <div className={styles.row}>
        <span className={styles.label}>{t('Input device')}</span>
        <MicDeviceSelect devices={devices} value={selectValue} onPick={pickDevice} />
      </div>
      <div className={styles.row}>
        <span className={styles.label}>{t('Input level')}</span>
        <MicMeter level={level} bar={bar} active={testing} />
        <Button kind="secondary" size="sm" onClick={() => (testing ? stopTest() : void startTest(savedId))}>
          {testing ? t('Stop') : t('Test')}
        </Button>
      </div>
      <div className={styles.row}>
        <span className={styles.label}>
          {t('Sensitivity')}
          <InfoTip
            label={t('About microphone sensitivity')}
            text={t(
              'How easily sound counts as you talking on a call. Turn it down if breathing, typing or background noise gets picked up. Turn it up if your companion misses quiet speech.',
            )}
          />
        </span>
        {sens !== MIC_SENSITIVITY_DEFAULT ? (
          <Button kind="quiet" size="sm" onClick={resetSens}>
            {t('Reset')}
          </Button>
        ) : null}
        <input
          className={styles.slider}
          type="range"
          min={0}
          max={100}
          step={1}
          value={sens}
          aria-label={t('Sensitivity')}
          onChange={(e) => {
            const v = Number(e.target.value);
            setSens(v);
            applyMicSensitivityToCall(v);
          }}
          onMouseUp={() => commitSens(sensRef.current)}
          onTouchEnd={() => commitSens(sensRef.current)}
          onKeyUp={() => commitSens(sensRef.current)}
          onBlur={() => commitSens(sensRef.current)}
        />
        <span className={`${styles.monoValue} ${mic.sensValue}`}>{sens}</span>
      </div>
      {testing && raised && !shownHint ? (
        <p className={styles.helper} role="status">
          {t('This microphone is quiet, so Sei turns it up on calls.')}
        </p>
      ) : null}
      {shownHint ? (
        <p className={`${styles.helper} ${shownHint === 'denied' || shownHint === 'error' ? styles.helperError : ''}`} role="status">
          {shownHint === 'denied' ? (
            <>
              {t('Sei is not allowed to use your microphone.')}{' '}
              <button type="button" className={styles.creditLink} onClick={() => void openPermissionSettings('mic')}>
                {t('Open Settings')}
              </button>
            </>
          ) : shownHint === 'error' ? (
            t('Could not open the microphone. Another app may be using it.')
          ) : (
            t('The microphone you picked is not connected, so calls use the default one.')
          )}
        </p>
      ) : null}
    </div>
  );
}
