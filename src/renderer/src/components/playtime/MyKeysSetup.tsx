/**
 * Playtime > API key, before the switch (T822): pick a provider and paste its
 * key while Sei (or the ChatGPT plan) keeps running. "Save & switch" has
 * PlaytimeScreen's applySwitch check the key, then save it and switch, or
 * leave everything as it was and pass `error` back here (T823).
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
  /** A key for `initialProvider` is saved: an empty field means that one. */
  savedKey: boolean;
  /** The key is being checked: nothing has switched yet, so Cancel still works. */
  checking: boolean;
  onSubmit: (provider: Provider, key: string) => Promise<unknown>;
  /** Switch without the check; set when the last check may have been wrong about the key. */
  onAnyway?: (provider: Provider, key: string) => Promise<unknown>;
  onCancel: () => void;
}

export function MyKeysSetup({
  initialProvider,
  running,
  error,
  savedKey,
  checking,
  onSubmit,
  onAnyway,
  onCancel,
}: MyKeysSetupProps): React.ReactElement {
  const t = useT();
  const [provider, setProvider] = useState<Provider>(initialProvider);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [empty, setEmpty] = useState(false);
  // Edited since the last check: its answer is about another key.
  const [edited, setEdited] = useState(false);
  const notes = useSwitchNotes('local');
  const keyless = isKeylessProvider(provider);

  const saved = savedKey && provider === initialProvider && !keyless;
  const useSaved = saved && !draft.trim();

  const submit = async (send = onSubmit): Promise<void> => {
    if (busy) return;
    const key = keyless ? '' : draft.trim();
    if (!keyless && !key && !saved) {
      setEmpty(true);
      return;
    }
    setEmpty(false);
    setEdited(false);
    setBusy(true);
    try {
      await send(provider, key);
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
                setEdited(true);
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
                onChange={(v) => {
                  setDraft(v);
                  setEdited(true);
                }}
                type="password"
                placeholder={saved ? '•'.repeat(16) : 'sk-…'}
                autoFocus
                onEnter={() => void submit()}
                aria-label={t('API key')}
              />
            )}
            <Button kind="primary" size="sm" disabled={busy} onClick={() => void submit()}>
              {checking
                ? t('Checking…')
                : busy
                  ? t('Switching…')
                  : keyless || useSaved
                    ? t('Switch to API key')
                    : t('Save & switch')}
            </Button>
            {onAnyway && !busy && !edited ? (
              <Button kind="quiet" size="sm" onClick={() => void submit(onAnyway)}>
                {t('Switch anyway')}
              </Button>
            ) : null}
            <Button kind="quiet" size="sm" disabled={busy && !checking} onClick={onCancel}>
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
      {keyless ? (
        <p className={styles.note}>{t('Ollama runs on your computer and needs no API key.')}</p>
      ) : !shownError && !useSaved ? (
        <p className={styles.note}>{t('You stay on {name} until your key is saved.', { name: running })}</p>
      ) : null}
      {notes.map((line) => (
        <p key={line} className={styles.note}>
          {line}
        </p>
      ))}
    </section>
  );
}
