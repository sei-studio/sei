/**
 * The letters of the team (T904): the list, one letter on paper, and the line to write back where a letter takes one. The text is shown as it
 * is, never as HTML, and no address in it becomes a link. Nothing here goes to another player. See docs/agents/island-account.md.
 */
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { answerProblem, cleanAnswer, MOST_ANSWER, type Answer, type AnswerProblem, type Letter } from '@shared/islandAccount';
import { SignInModal } from '../../components/SignInModal';
import { uiLocale, useT } from '../../lib/i18n';
import { useAuthStore } from '../../lib/stores/useAuthStore';
import { useIslandStore } from '../../lib/stores/useIslandStore';
import { IslandIcon } from '../IslandIcon';
import arcade from './art/arcade.png';
import closedLetter from './art/letter-new.png';
import openLetter from './art/letter-read.png';
import mailbox from './art/mailbox.png';
import portal from './art/portal.png';
import { trackPart } from './track';
import { answerLetter, readLetter, takeGift, useIslandAccount } from './useIslandAccount';
import island from '../Island.module.css';
import styles from './Hud.module.css';

/** What a letter can show over its text, and give. A name that is not here is left out. */
const PICTURES: Readonly<Record<string, string>> = { arcade, mailbox, portal };
const GIFTS: Readonly<Record<string, string>> = {};
/** How long the account may take before an empty inbox is called empty. */
const PATIENCE_MS = 6000;
/** Copied is said for this long. */
const COPIED_MS = 2500;
/** A date older than this says its year: eleven months, so that no day and month is meant twice. */
const A_YEAR = 335 * 86_400_000;

function dateOf(at: number): string {
  const d = new Date(at);
  return new Intl.DateTimeFormat(uiLocale(), { day: 'numeric', month: 'short', ...(Math.abs(Date.now() - d.getTime()) < A_YEAR ? {} : { year: 'numeric' }) }).format(d);
}

type T = ReturnType<typeof useT>;
function whyNot(t: T, why: AnswerProblem | null): string {
  switch (why) {
    case 'link':
      return t('Answers cannot have links in them.');
    case 'tag':
      return t('Answers are plain text, without < and >.');
    case 'too_long':
      return t('This is too long. {n} letters fit.', { n: MOST_ANSWER });
    case 'too_many':
      return t('That is all for today. You can write again tomorrow.');
    case 'closed':
      return t('This letter takes no answers any more.');
    case 'not_taken':
      return t('This text could not be sent. Try other words.');
    case 'signed_out':
      return t('Sign in to write back.');
    default:
      return t('Your answer could not be sent. Try again in a moment.');
  }
}

/** One answer of the player, and what became of it. */
function Written({ a }: { a: Answer }): React.ReactElement {
  const t = useT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <li data-answer={a.state}>
      <b>{t('You, {date}', { date: dateOf(a.at) })}</b>
      <p>{a.body}</p>
      {a.state === 'waiting' ? <small role="status">{t('Goes out when you are online.')}</small> : null}
      {a.state === 'refused' ? (
        <div>
          <small>{t('This was not sent. Copy it if you want to keep it.')}</small>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(a.body).then(
                () => setCopied(true),
                () => trackPart('letters', 'failed', { what: 'copy' }),
              );
            }}
            data-answer-copy
          >
            <IslandIcon name={copied ? 'check' : 'copy'} />
            <span role="status">{copied ? t('Copied') : t('Copy')}</span>
          </button>
        </div>
      ) : null}
    </li>
  );
}

function WriteBack({ letter }: { letter: Letter }): React.ReactElement {
  const t = useT();
  const key = `letter:${letter.id}`;
  const text = useIslandStore((s) => s.drafts[key] ?? '');
  const setDraft = useIslandStore((s) => s.setDraft);
  const field = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const send = async (): Promise<void> => {
    const body = cleanAnswer(text);
    if (busy || !body) return;
    const wrong = answerProblem(body);
    if (wrong) return setProblem(whyNot(t, wrong));
    setBusy(true);
    setProblem(null);
    const done = await answerLetter(letter.id, body);
    setBusy(false);
    if (done?.ok) {
      setDraft(key, '');
      trackPart('letters', 'used', { what: 'answer', state: done.state });
      return;
    }
    // What was written stays in the field.
    setProblem(whyNot(t, done ? done.why : null));
    trackPart('letters', 'failed', { what: 'answer', reason: done ? done.why : 'no_answer' });
  };
  return (
    <div className={styles.foot}>
      {problem ? (
        <p role="alert" id="island-letter-problem">
          {problem}
        </p>
      ) : null}
      <div className={styles.write}>
        <div className={island.field}>
          <input
            ref={field}
            value={text}
            onChange={(e) => {
              setDraft(key, e.target.value);
              setProblem(null);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key !== 'Enter') return;
              e.preventDefault();
              void send();
            }}
            maxLength={MOST_ANSWER}
            placeholder={t('Write back')}
            aria-label={t('Write back')}
            aria-describedby={problem ? 'island-letter-problem' : undefined}
            data-letter-answer
          />
        </div>
        <button type="button" className={`${island.main} ${styles.go}`} onClick={() => void send()} disabled={busy || !text.trim()} data-letter-send>
          <IslandIcon name="send" />
          <span>{busy ? t('Sending…') : t('Send')}</span>
        </button>
      </div>
    </div>
  );
}

function Paper({ letter }: { letter: Letter }): React.ReactElement {
  const t = useT();
  const picture = letter.picture ? PICTURES[letter.picture] : undefined;
  const gift = letter.gift && GIFTS[letter.gift.item] ? { ...letter.gift, name: GIFTS[letter.gift.item] } : null;
  const top = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (top.current) top.current.scrollTop = 0;
  }, [letter.id]);
  return (
    <div className={styles.letter} data-letter-open={letter.id}>
      {/* Longer than the box, it scrolls; the arrow keys do that once it has the focus. */}
      <article ref={top} className={styles.paper} tabIndex={0} aria-label={letter.title}>
        {picture ? <img className={styles.letterPicture} src={picture} alt="" draggable={false} /> : null}
        <div lang={letter.lang}>
          <h2>{letter.title}</h2>
          <p>{letter.body}</p>
        </div>
        {letter.answers.length ? (
          <ul className={styles.answers} aria-label={t('What you wrote')}>
            {letter.answers.map((a) => (
              <Written key={a.id} a={a} />
            ))}
          </ul>
        ) : null}
      </article>
      {gift ? (
        <div className={styles.foot}>
          <div className={styles.write}>
            <p>{t(gift.name)}</p>
            <button
              type="button"
              className={`${island.main} ${styles.go}`}
              disabled={gift.taken}
              onClick={() => void takeGift(letter.id).then((ok) => trackPart('letters', ok ? 'used' : 'failed', { what: 'gift' }))}
            >
              <IslandIcon name="gift" />
              <span>{gift.taken ? t('Taken') : t('Take it')}</span>
            </button>
          </div>
        </div>
      ) : null}
      {letter.canAnswer ? <WriteBack key={letter.id} letter={letter} /> : null}
    </div>
  );
}

const Mailbox = (): React.ReactElement => <img className={styles.mailbox} src={mailbox} alt="" draggable={false} />;

/** Nothing to read, and why. */
function Nothing({ children, busy }: { children: React.ReactNode; busy?: boolean }): React.ReactElement {
  return (
    <>
      <Mailbox />
      <p role="status" aria-busy={busy}>
        {children}
      </p>
    </>
  );
}

const LOST = 'not-sent';

export function Letters(): React.ReactElement {
  const t = useT();
  const ref = useRef<HTMLDivElement | null>(null);
  const setBox = useIslandStore((s) => s.setBox);
  const { view, letters, asked } = useIslandAccount();
  const signedIn = useAuthStore((s) => s.state.kind === 'signed_in');
  const [chosen, setChosen] = useState<string | null>(null);
  const [signIn, setSignIn] = useState(false);
  const [patient, setPatient] = useState(true);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    const timer = window.setTimeout(() => setPatient(false), PATIENCE_MS);
    return () => window.clearTimeout(timer);
  }, []);

  // Texts that could not be sent, of letters that are gone.
  const lost = (view?.unsent ?? []).filter((a) => !letters?.some((l) => l.id === a.letter));
  const open = letters?.find((l) => l.id === chosen) ?? (chosen === LOST && lost.length ? LOST : (letters?.[0] ?? (lost.length ? LOST : null)));
  const letter = open && open !== LOST ? open : null;
  // Whatever is on the paper counts as read.
  const id = letter?.id ?? null;
  // Stays on this one when a new letter comes in over it.
  useEffect(() => {
    if (!id) return;
    setChosen(id);
    void readLetter(id);
  }, [id]);

  const close = (
    <button type="button" className={styles.close} onClick={() => setBox(null)} aria-label={t('Close')}>
      <IslandIcon name="close" />
    </button>
  );
  const waiting = !asked || (patient && (view?.sync === 'waiting' || letters === null));
  const head = (
    <div className={styles.head}>
      <h2>{t('Letters')}</h2>
      {open ? null : close}
    </div>
  );
  const quiet = !signedIn ? (
    <p className={styles.note} data-letters-signed-out>
      {t('Letters need a Sei account.')}{' '}
      <button type="button" className={styles.link} onClick={() => setSignIn(true)}>
        {t('Sign in')}
      </button>
    </p>
  ) : null;
  return (
    <div ref={ref} className={`${styles.panel} ${styles.letters}`} data-empty={open ? undefined : true} role="group" aria-label={t('Letters')} tabIndex={-1} data-island-box="letters">
      <div className={styles.list}>
        {head}
        {open ? (
          <div className={styles.rows}>
            {letters?.map((l) => (
              <button key={l.id} type="button" className={styles.mail} aria-current={l === letter || undefined} data-read={l.read || undefined} onClick={() => setChosen(l.id)} data-letter={l.id}>
                <img src={l.read ? openLetter : closedLetter} alt="" draggable={false} />
                <span>
                  <b lang={l.lang}>{l.title}</b>
                  <small>{l.personal ? t('For you, {date}', { date: dateOf(l.at) }) : t('For everyone, {date}', { date: dateOf(l.at) })}</small>
                </span>
              </button>
            ))}
            {lost.length ? (
              <button type="button" className={styles.mail} aria-current={open === LOST || undefined} data-read onClick={() => setChosen(LOST)} data-letter={LOST}>
                <img src={openLetter} alt="" draggable={false} />
                <span>
                  <b>{t('Not sent')}</b>
                  <small>{t('What you wrote')}</small>
                </span>
              </button>
            ) : null}
            {quiet}
          </div>
        ) : !signedIn ? (
          <>
            <Mailbox />
            {quiet}
          </>
        ) : waiting ? (
          <Nothing busy>{t('Looking for letters…')}</Nothing>
        ) : letters === null || view?.sync === 'offline' || view?.sync === 'waiting' ? (
          <Nothing>{t('Your letters cannot be reached right now. Sei tries again by itself.')}</Nothing>
        ) : view?.sync === 'newer' ? (
          <Nothing>{t('A newer version of Sei saved this. Update Sei to see your letters.')}</Nothing>
        ) : (
          <Nothing>
            {t('No letters yet.')}
            <br />
            {t('When we write to you, it waits here.')}
          </Nothing>
        )}
      </div>
      {letter ? <Paper letter={letter} /> : null}
      {open === LOST ? (
        <div className={styles.letter}>
          <article className={styles.paper} tabIndex={0} aria-label={t('Not sent')}>
            <h2>{t('Not sent')}</h2>
            <ul className={styles.answers}>
              {lost.map((a) => (
                <Written key={a.id} a={a} />
              ))}
            </ul>
          </article>
        </div>
      ) : null}
      {open ? <div className={styles.corner}>{close}</div> : null}
      {signIn ? createPortal(<SignInModal framingLabel={t('Letters need a Sei account.')} onClose={() => setSignIn(false)} />, document.body) : null}
    </div>
  );
}
