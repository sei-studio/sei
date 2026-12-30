/** The borderless speaker next to the resign flag: game sounds on or off. */
import React from 'react';
import { useT } from '../../lib/i18n';
import { SpeakerIcon, SpeakerOffIcon } from '../icons';
import { useTableSounds } from './tableSounds';
import hud from './TabletopHud.module.css';

export function TableSoundButton(): React.ReactElement {
  const t = useT();
  const on = useTableSounds((s) => s.on);
  const toggle = useTableSounds((s) => s.toggle);
  const label = on ? t('Mute game sounds') : t('Turn game sounds on');
  return (
    <button
      type="button"
      className={hud.ctrlBtn}
      onClick={toggle}
      aria-label={label}
      data-tip={label}
      data-tip-edge="left"
    >
      {on ? <SpeakerIcon size={16} /> : <SpeakerOffIcon size={16} />}
    </button>
  );
}
