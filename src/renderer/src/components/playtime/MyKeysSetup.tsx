/**
 * Playtime > My keys, before the switch (T822): pick a provider and paste its
 * key while Sei (or the ChatGPT plan) keeps running. Nothing is saved until
 * "Save & switch"; PlaytimeScreen's applySwitch then saves the key, checks it
 * and switches, or leaves everything as it was and passes `error` back here.
 *
 * Same row as the tab's Brain panel in use, with the key editor open.
 */
import React, { useState } from 'react';
import { useT } from '../../lib/i18n';
import { isKeylessProvider } from '../../lib/ownKeySwitch';
import { Button } from '../Button';
import { ProviderSelect, type Provider } from '../ProviderSelect';
import { useSwitchNotes } from '../SwitchBackendConfirmModal';
import { TextField } from '../TextField';
import { Row } from './PlaytimeParts';
import styles from '../../screens/PlaytimeScreen.module.css';

const NO_CHATGPT: readonly Provider[] = ['chatgpt'];

export interface MyKeysSetupProps {
  /** The provider the page starts on. */
  initialProvider: Provider;
  /** What keeps answering meanwhile: a brand name, never translated. */
  running: 'Sei' | 'ChatGPT';
  /** The last attempt's failure, already in the player's language. */
  error: string | null;
  onSubmit: (provider: Provider, key: string) => Promise<void>;
  onCancel: () => void;
}

export function MyKeysSetup({ initialProvider, running, error, onSubmit, onCancel }: MyKeysSetupProps): React.ReactElement {
  const t = useT();
  const [provider, setProvider] = useState<Provider>(initialProvider);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [empty, setEmpty] = useState(false);
  const notes = useSwitchNotes('local');
  const keyless = isKeylessProvider(provider);

  const submit = async (): Promise<void> => {
    if (busy) return;
    const key = keyless ? '' : draft.trim();
    if (!keyless && !key) {
      setEmpty(true);
      return;
    }
    setEmpty(false);
    setBusy(true);
    try {
      await onSubmit(provider, key);
    } finally {
      setBusy(false);
    }
  };

  const shownError = empty ? t('API key cannot be empty.') : busy ? null : error;
  return (
    <section className={styles.section} aria-label={t('Brain')} data-testid="mykeys-setup">
      <h3 className={styles.sectionTitle}>{t('Brain')}</h3>
      <div className={styles.panel}>
        <Row
          label={
            <ProviderSelect
              value={provider}
              onChange={(p) => {
                // A key belongs to one provider: never send it to the next pick.
                if (p !== provider) setDraft('');
                setEmpty(false);
                setProvider(p);
              }}
              compact
              exclude={NO_CHATGPT}
            />
          }
        >
          <span className={styles.editor}>
            {keyless ? (
              <span className={styles.mono}>{t('No key needed')}</span>
            ) : (
              <TextField
                value={draft}
                onChange={setDraft}
                type="password"
                placeholder="sk-…"
                autoFocus
                onEnter={() => void submit()}
                aria-label={t('API key')}
              />
            )}
            <Button kind="primary" size="sm" disabled={busy} onClick={() => void submit()}>
              {busy ? t('Switching…') : keyless ? t('Switch to my keys') : t('Save & switch')}
            </Button>
            <Button kind="quiet" size="sm" disabled={busy} onClick={onCancel}>
              {t('Cancel')}
            </Button>
          </span>
        </Row>
      </div>
      {shownError ? (
        <p className={`${styles.note} ${styles.noteError}`} role="alert">
          {shownError}
        </p>
      ) : null}
      <p className={styles.note}>
        {keyless
          ? t('Ollama runs on your computer and needs no API key.')
          : t('You stay on {name} until your key is saved.', { name: running })}
      </p>
      {notes.map((line) => (
        <p key={line} className={styles.note}>
          {line}
        </p>
      ))}
    </section>
  );
}
