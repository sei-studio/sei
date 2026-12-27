/**
 * The input list and the level meter (261228, T853), taken out of Settings >
 * Microphone so the check on a live call shows the same two controls.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useT } from '../../lib/i18n';
import { listMicDevices, micDeviceIdOf, type MicDevice } from '../../lib/voice/micPrefs';
import styles from '../../screens/SettingsScreen.module.css';
import mic from './MicSettingsGroup.module.css';

/** The meter's range, in dBFS. */
const METER_FLOOR_DB = -60;

/** Meter position (0..100) of an RMS level. */
export function meterPct(rms: number): number {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return Math.max(0, Math.min(100, ((db - METER_FLOOR_DB) / -METER_FLOOR_DB) * 100));
}

async function readDevices(): Promise<MicDevice[]> {
  try {
    const md = navigator.mediaDevices;
    if (!md?.enumerateDevices) return [];
    return listMicDevices(await md.enumerateDevices());
  } catch {
    return [];
  }
}

/** The inputs right now, kept current as devices come and go. */
export function useMicDevices(): { devices: MicDevice[]; listed: boolean; refresh: () => Promise<void> } {
  const [devices, setDevices] = useState<MicDevice[]>([]);
  const [listed, setListed] = useState(false);
  const refresh = useCallback(async () => {
    setDevices(await readDevices());
    setListed(true);
  }, []);
  useEffect(() => {
    void refresh();
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return undefined;
    const onChange = (): void => void refresh();
    md.addEventListener('devicechange', onChange);
    return () => md.removeEventListener('devicechange', onChange);
  }, [refresh]);
  return { devices, listed, refresh };
}

/** A saved device that is not in the list (unplugged). Only judged once the
 *  list has real ids; with no devices at all there is nothing to compare. */
export function micMissing(savedId: string | undefined, devices: MicDevice[], listed: boolean): boolean {
  return listed && !!savedId && devices.length > 0 && !devices.some((d) => d.deviceId === savedId);
}

export function MicDeviceSelect({
  devices,
  value,
  onPick,
  autoFocus,
}: {
  devices: MicDevice[];
  /** '' is the system default. */
  value: string;
  onPick: (id: string | undefined) => void;
  /** Take the keyboard focus when it appears. */
  autoFocus?: boolean;
}): React.ReactElement {
  const t = useT();
  return (
    <select
      className={`${styles.langSelect} ${mic.deviceSelect}`}
      aria-label={t('Input device')}
      autoFocus={autoFocus}
      value={value}
      onChange={(e) => onPick(micDeviceIdOf(e.target.value))}
    >
      <option value="">{t('System default')}</option>
      {devices.map((d, i) => (
        <option key={d.deviceId} value={d.deviceId}>
          {d.label || t('Microphone {n}', { n: i + 1 })}
        </option>
      ))}
    </select>
  );
}

/** The level, and the tick where a sound starts to count as speech. */
export function MicMeter({ level, bar, active }: { level: number; bar: number; active: boolean }): React.ReactElement {
  const t = useT();
  return (
    <div
      className={mic.meter}
      role="meter"
      aria-label={t('Input level')}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(meterPct(level))}
      data-active={active ? 'true' : 'false'}
    >
      <div
        className={level >= bar && active ? `${mic.meterFill} ${mic.meterFillOn}` : mic.meterFill}
        style={{ width: `${meterPct(level)}%` }}
      />
      {active ? <div className={mic.meterMark} style={{ left: `${meterPct(bar)}%` }} /> : null}
    </div>
  );
}
