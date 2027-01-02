/**
 * FeedbackModal — the standing "Submit feedback" form (260706).
 *
 * Opened from the plan screen after the one-time reward banner has been
 * used (and anywhere else a feedback entry point makes sense). Email is
 * optional: leaving it blank submits fully anonymously (the proxy stores no
 * user id on the row). Server-side the proxy caps submissions at 20/day per
 * account; the 429 surfaces here as honest daily-limit copy.
 *
 * Form scaffolding cloned from SetNewPasswordModal (fields / error / done
 * sub-state swap); renders through ModalShell.
 *
 * 261109 (T379): with `onKnownGame` (the games picker's Suggest a game), a
 * line under the field says when the typed game already works in Sei, with a
 * button into it. Players kept suggesting "roblox" with the Roblox tile one
 * row up. The lookup is our own catalog (shared/knownGame.ts), debounced so
 * "draw" on the way to "drawing" does not flash. Submitting stays possible.
 * Analytics: `suggest_game_hint_shown {game}` once per game per form,
 * `suggest_game_hint_clicked {game, has_query}`, and the submit events carry
 * `form` + `game_hint_shown` (main, feedbackSubmit.ts). Never the text.
 *
 * 261226 (T803): with `backseat` (Suggest a game again), a game we do NOT have
 * gets the same row, pointing at Backseat, which covers any game on screen.
 * Most people who sent a suggestion had never started it, and the line on the
 * confirmation came too late. A known game wins. Same two events with
 * `game: 'backseat_any'`; the submit events carry it apart from the known-game
 * flag, as `backseat_hint_shown`.
 *
 * 261231 (T886): that row says it in plain words, and names the game when it is
 * one with a page on our site (shared/watchGames.ts). The name comes from that
 * list, never from the text. A named row sends the list's id and `named: true`.
 *
 * 270102 (T918): the row is easy to miss while typing, so the confirmation of a
 * sent game leads with the same answer and its button (`sentAnswer`). It reads
 * the text that was sent, not the debounced one. Same two events, with
 * `where: 'sent'`.
 */

import React, { useEffect, useRef, useState } from 'react';
import { sei } from '../lib/ipcClient';
import { clearFeedbackDraft, getFeedbackDraft, setFeedbackDraft } from '../lib/feedbackDraft';
import { useT } from '../lib/i18n';
import { matchKnownGame, matchWatchGame, type KnownGameMatch } from '@shared/knownGame';
import { Button } from './Button';
import { ModalShell, ModalFooter } from './ModalShell';
import { TextField } from './TextField';
import styles from './FeedbackModal.module.css';

function submitErrorCopy(code: string): string {
  switch (code) {
    case 'PROXY_RATE_LIMITED':
      return 'Daily feedback limit reached. Try again tomorrow.';
    case 'PROXY_NO_SESSION':
      return 'Sign in to submit feedback.';
    default:
      return 'Feedback could not be sent. Your message is still here. Check your connection and press Submit to try again.';
  }
}

export interface FeedbackModalProps {
  /** Closes the modal. Caller controls mount/unmount. */
  onClose: () => void;
  /** Optional copy overrides (e.g. the games picker's "Suggest a game").
   * The submit path is identical regardless. Empty framing hides the line. */
  title?: string;
  framing?: string;
  fieldLabel?: string;
  placeholder?: string;
  /** One extra line on the "Feedback sent" confirmation (261023: the games
   * picker points a game wish at Backseat, which already covers any game). */
  doneNote?: string;
  /** Turns on the "already works in Sei" hint (Suggest a game): opens the
   *  matched game. The caller closes this form. */
  onKnownGame?: (match: KnownGameMatch) => void;
  /** Turns on the Backseat row for a typed game we do not have (Suggest a
   *  game). `start` closes this form and starts Backseat. With `lockedReason`
   *  (the model cannot see images) the row says why and the button is off. */
  backseat?: { start: () => void; lockedReason: string | null };
  /** Analytics: which form this is (sent with the submit events). */
  form?: 'suggest_game';
}

/** Typing pause before the hint follows the text. */
export const GAME_HINT_DEBOUNCE_MS = 350;

/** Fewest non-space characters before the Backseat row shows. */
export const BACKSEAT_HINT_MIN_CHARS = 3;
/** The hint events' `game` for a Backseat row that names no game. */
const BACKSEAT_HINT_GAME = 'backseat_any';

/** Text the Backseat row has nothing to say to: too short, or no game's name. */
function saysNoGame(text: string): boolean {
  return [...text.replace(/\s/g, '')].length < BACKSEAT_HINT_MIN_CHARS || /^\P{L}*games?\P{L}*$/iu.test(text);
}

/** What the player can do right now about the game they sent. */
export interface SentAnswer {
  line: string;
  /** Missing when there is nothing to press (the model cannot see images). */
  action?: { label: string; run: () => void; event: { game: string; named?: true }; hasQuery: boolean };
}

/** The answer to a sent text, or null when the plain confirmation is right. */
function sentAnswer(
  t: ReturnType<typeof useT>,
  text: string,
  { onKnownGame, backseat }: Pick<FeedbackModalProps, 'onKnownGame' | 'backseat'>,
): SentAnswer | null {
  const known = onKnownGame ? matchKnownGame(text) : null;
  if (known && onKnownGame) {
    const game = t(known.name);
    return {
      line: t('{game} already works in Sei', { game }),
      action: {
        label: t('Play {game}', { game }),
        run: () => onKnownGame(known),
        event: { game: known.gameId },
        hasQuery: !!known.query,
      },
    };
  }
  if (!backseat || saysNoGame(text)) return null;
  if (backseat.lockedReason) return { line: backseat.lockedReason };
  const watch = matchWatchGame(text);
  return {
    line: watch
      ? t('Your companion can already watch you play {game} and talk along.', { game: watch.name })
      : t('Your companion can already watch you play it and talk along.'),
    action: {
      label: t('Share your screen'),
      run: backseat.start,
      event: watch ? { game: watch.id, named: true } : { game: BACKSEAT_HINT_GAME },
      hasQuery: false,
    },
  };
}

export function FeedbackModal({
  onClose,
  title = 'Submit feedback',
  framing = "Tell us anything you like or don't like! We read all comments within 24 hrs.",
  fieldLabel = 'Feedback',
  placeholder = 'What should we improve?',
  doneNote,
  onKnownGame,
  backseat,
  form,
}: FeedbackModalProps): React.ReactElement {
  const t = useT();
  const [email, setEmail] = useState('');
  // 260926: the draft outlives the modal, so a failed send followed by a
  // close does not lose the text. Keyed by title: "Suggest a game" and
  // "Submit feedback" are separate drafts.
  const draftKey = `modal:${title}`;
  const [body, setBodyState] = useState(() => getFeedbackDraft(draftKey));
  const setBody = (v: string): void => {
    setBodyState(v);
    setFeedbackDraft(draftKey, v);
  };
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The text that was sent; null while the form is up.
  const [sent, setSent] = useState<string | null>(null);

  // The hint follows the text after a short pause; a restored draft is
  // checked at once.
  const [hintText, setHintText] = useState(body);
  const hintsOn = !!(onKnownGame || backseat);
  useEffect(() => {
    if (!hintsOn) return;
    const id = window.setTimeout(() => setHintText(body), GAME_HINT_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [body, hintsOn]);
  const knownGame = onKnownGame ? matchKnownGame(hintText) : null;
  const hintedGames = useRef(new Set<string>());
  const knownGameId = knownGame?.gameId;
  useEffect(() => {
    if (!knownGameId || hintedGames.current.has(knownGameId)) return;
    hintedGames.current.add(knownGameId);
    sei.track('suggest_game_hint_shown', { game: knownGameId });
  }, [knownGameId]);

  const showBackseat = !!backseat && !knownGame && !saysNoGame(hintText);
  const watchGame = showBackseat ? matchWatchGame(hintText) : null;
  const watchGameId = watchGame?.id;
  const backseatLocked = !!backseat?.lockedReason;
  // `seen`: the row was up in either state, so a confirmation without an answer
  // does not bring Backseat up again. `offered`: it could be used, which is what gets counted.
  const backseatRow = useRef({ seen: false, offered: new Set<string>() });
  useEffect(() => {
    if (!showBackseat) return;
    backseatRow.current.seen = true;
    const game = watchGameId ?? BACKSEAT_HINT_GAME;
    if (backseatLocked || backseatRow.current.offered.has(game)) return;
    backseatRow.current.offered.add(game);
    sei.track('suggest_game_hint_shown', { game, ...(watchGameId ? { named: true } : {}) });
  }, [showBackseat, backseatLocked, watchGameId]);

  const canSubmit = body.trim().length > 0 && !submitting;

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!canSubmit) return;
    setError(null);
    setSubmitting(true);
    const text = body.trim();
    try {
      const trimmedEmail = email.trim();
      const res = await sei.feedbackSubmit({
        body: text,
        ...(trimmedEmail ? { email: trimmedEmail } : {}),
        ...(form
          ? {
              form,
              gameHintShown: hintedGames.current.size > 0,
              backseatHintShown: backseatRow.current.offered.size > 0,
            }
          : {}),
      });
      if (res.ok) {
        clearFeedbackDraft(draftKey);
        setSent(text);
      } else {
        setError(submitErrorCopy(res.code));
      }
    } catch {
      setError(submitErrorCopy('PROXY_NETWORK'));
    } finally {
      setSubmitting(false);
    }
  };

  if (sent !== null) {
    return (
      <FeedbackSent
        onClose={onClose}
        note={backseatRow.current.seen ? undefined : doneNote}
        answer={sentAnswer(t, sent, { onKnownGame, backseat })}
      />
    );
  }

  return (
    <ModalShell title={t(title)} onClose={onClose} scrimClose width={440}>
      {framing ? <p className={styles.framing}>{t(framing)}</p> : null}
      <form className={styles.form} onSubmit={handleSubmit}>
        <div className={styles.fieldGroup}>
          <label className={styles.fieldLabel} htmlFor="feedback-email">
            {t('Email (optional, leave blank to stay anonymous)')}
          </label>
          <TextField
            value={email}
            onChange={setEmail}
            placeholder="you@example.com"
            aria-label={t('Email, optional')}
          />
        </div>
        <div className={styles.fieldGroup}>
          <label className={styles.fieldLabel} htmlFor="feedback-body">
            {t(fieldLabel)}
          </label>
          <TextField
            value={body}
            onChange={setBody}
            multiline
            rows={5}
            autoFocus
            placeholder={t(placeholder)}
            aria-label={t(fieldLabel)}
          />
          {knownGame && onKnownGame ? (
            <div className={styles.gameHint} role="status">
              <span className={styles.gameHintText}>
                {t('{game} already works in Sei', { game: t(knownGame.name) })}
              </span>
              <Button
                kind="secondary"
                size="sm"
                type="button"
                onClick={() => {
                  sei.track('suggest_game_hint_clicked', {
                    game: knownGame.gameId,
                    has_query: !!knownGame.query,
                  });
                  onKnownGame(knownGame);
                }}
              >
                {t('Play {game}', { game: t(knownGame.name) })}
              </Button>
            </div>
          ) : showBackseat && backseat ? (
            <div className={styles.gameHint} role="status">
              <span className={styles.gameHintText}>
                {backseat.lockedReason ??
                  (watchGame
                    ? t('Your companion can watch you play {game}', { game: watchGame.name })
                    : t('Your companion can watch you play it'))}
              </span>
              <Button
                kind="secondary"
                size="sm"
                type="button"
                disabled={backseatLocked}
                onClick={() => {
                  sei.track('suggest_game_hint_clicked', {
                    game: watchGameId ?? BACKSEAT_HINT_GAME,
                    has_query: false,
                    ...(watchGameId ? { named: true } : {}),
                  });
                  backseat.start();
                }}
              >
                {t('Share your screen')}
              </Button>
            </div>
          ) : null}
        </div>
        {error ? (
          <p className={styles.errorText} role="alert">
            {t(error)}
          </p>
        ) : null}
        <ModalFooter>
          <Button kind="ghost" size="md" onClick={onClose} type="button">
            {t('Cancel')}
          </Button>
          <Button kind="accent" size="md" type="submit" disabled={!canSubmit}>
            {submitting ? t('Sending…') : t('Submit')}
          </Button>
        </ModalFooter>
      </form>
    </ModalShell>
  );
}

/** The confirmation that replaces the form after a successful send. With an
 *  `answer` it leads with that and the thank-you comes second (no `note`). */
export function FeedbackSent({
  onClose,
  note,
  answer,
}: {
  onClose: () => void;
  note?: string;
  answer?: SentAnswer | null;
}): React.ReactElement {
  const t = useT();
  const action = answer?.action;
  const counted = useRef(false);
  useEffect(() => {
    if (!action || counted.current) return;
    counted.current = true;
    sei.track('suggest_game_hint_shown', { ...action.event, where: 'sent' });
  }, [action]);
  return (
    <ModalShell title={t('Feedback sent')} onClose={onClose} scrimClose width={440}>
      {answer ? <p className={`${styles.framing} ${styles.gameHintText}`}>{answer.line}</p> : null}
      <p className={styles.framing}>{t('Thank you. We read all comments within 24 hrs.')}</p>
      {note && !answer ? <p className={styles.framing}>{t(note)}</p> : null}
      <ModalFooter>
        <Button kind={action ? 'quiet' : 'accent'} size="md" onClick={onClose}>
          {t('Close')}
        </Button>
        {action ? (
          <Button
            kind="accent"
            size="md"
            onClick={() => {
              sei.track('suggest_game_hint_clicked', {
                ...action.event,
                has_query: action.hasQuery,
                where: 'sent',
              });
              action.run();
            }}
          >
            {action.label}
          </Button>
        ) : null}
      </ModalFooter>
    </ModalShell>
  );
}
