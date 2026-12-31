/**
 * SwitchBackendConfirmModal — confirm a cloud ↔ local AI-backend switch.
 *
 * Switching between managed cloud billing and a local (BYOK) API key is an
 * uncommon, consequential action — it changes how (and whether) the user is
 * billed and applies to the running bot immediately (see
 * botSupervisor.switchBackend). So it gets an explicit confirmation step rather
 * than a one-click toggle.
 *
 * 261110: the Playtime tabs open it. One heads-up line per direction (plus
 * the renewal note for a paying subscriber leaving the cloud).
 *
 * Renders through ModalShell; reversible action → primary CTA (not destructive).
 * Esc / scrim-click cancel are suppressed while the switch is in flight, but
 * not while the player's key is still being checked (T823).
 */
import React, { useEffect, useState } from 'react';
import { useT } from '../lib/i18n';
import { sei } from '../lib/ipcClient';
import { formatMb } from './DownloadConfirmModal';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { Button } from './Button';
import { ModalShell, ModalFooter } from './ModalShell';
import styles from './confirmModal.module.css';

export interface SwitchBackendConfirmModalProps {
  /** Target backend the user is switching TO. */
  direction: 'cloud-proxy' | 'local';
  /**
   * 261017 (issue #46): the switch to local was started from "Use your
   * ChatGPT plan", so the copy talks about the ChatGPT plan, not an API key.
   */
  via?: 'chatgpt';
  /** The key is being checked: nothing has switched yet, so Cancel still works. */
  checking?: boolean;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}

/**
 * What else a switch does, one line each: the free on-device voice it
 * downloads, and a paid Sei plan that keeps renewing. Shared with the API key
 * setup (T822), which switches without this modal.
 */
export function useSwitchNotes(direction: 'cloud-proxy' | 'local', via?: 'chatgpt'): string[] {
  const t = useT();
  const plan = useCreditsStore((s) => s.plan);
  const toCloud = direction === 'cloud-proxy';
  const toChatgpt = !toCloud && via === 'chatgpt';
  // 261221 (T753): moving off the cloud with no voice of their own (no
  // ElevenLabs key, no on-device pack): the free on-device voice downloads
  // with the switch (PlaytimeScreen applySwitch), and this line says so.
  const [deviceVoiceMb, setDeviceVoiceMb] = useState<number | null>(null);
  useEffect(() => {
    if (toCloud) return;
    let live = true;
    void sei
      .voiceDeviceVoiceStatus?.({ assumeLocal: true })
      .then((st) => {
        if (!live || !st || (st.state !== 'needed' && st.state !== 'failed')) return;
        setDeviceVoiceMb(formatMb(st.bytes));
        sei.track('device_voice_setup', {
          stage: 'offered',
          trigger: 'switch',
          pack: st.packId,
          size_mb: formatMb(st.bytes),
          via: toChatgpt ? 'chatgpt' : 'mykeys',
        });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [toCloud, toChatgpt]);
  const notes: string[] = [];
  if (deviceVoiceMb !== null) {
    notes.push(t('A free on-device voice ({mb} MB) downloads too, so they can talk.', { mb: deviceVoiceMb }));
  }
  if (!toCloud && plan !== 'free') notes.push(t('Your Sei plan keeps renewing until you cancel it.'));
  return notes;
}

export function SwitchBackendConfirmModal({
  direction,
  via,
  checking = false,
  onCancel,
  onConfirm,
}: SwitchBackendConfirmModalProps): React.ReactElement {
  const t = useT();
  const [submitting, setSubmitting] = useState(false);

  const handleConfirm = async (): Promise<void> => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onConfirm();
    } finally {
      setSubmitting(false);
    }
  };

  const locked = submitting && !checking;
  const toCloud = direction === 'cloud-proxy';
  const toChatgpt = !toCloud && via === 'chatgpt';
  // 261110 (Playtime tabs): one short heads-up line, no paragraph. A paying
  // subscriber moving off the cloud also hears that the plan keeps renewing.
  const notes = useSwitchNotes(direction, via);
  const title = toCloud
    ? t('Switch to Sei?')
    : toChatgpt
      ? t('Use your ChatGPT plan?')
      : t('Switch to API key?');
  const line = toCloud
    ? t('Your companions will think and speak with Sei, on your Sei plan.')
    : toChatgpt
      ? t('Your companions will think with ChatGPT.')
      : t('Your companions will think with your own key or model.');
  const ctaLabel = submitting
    ? checking
      ? t('Checking…')
      : t('Switching…')
    : toCloud
      ? t('Switch to Sei')
      : toChatgpt
        ? t('Use ChatGPT plan')
        : t('Switch to API key');

  return (
    <ModalShell
      title={title}
      onClose={onCancel}
      escClose={!locked}
      scrimClose={!locked}
    >
      <p className={styles.body}>{line}</p>
      {notes.map((note) => (
        <p key={note} className={styles.body}>
          {note}
        </p>
      ))}
      <ModalFooter>
        <Button kind="quiet" size="md" onClick={onCancel} disabled={locked}>
          {t('Cancel')}
        </Button>
        <Button kind="primary" size="md" onClick={handleConfirm} disabled={submitting}>
          {ctaLabel}
        </Button>
      </ModalFooter>
    </ModalShell>
  );
}
