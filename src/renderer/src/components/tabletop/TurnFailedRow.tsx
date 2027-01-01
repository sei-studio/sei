/**
 * TurnFailedRow — the turn line when the character's turn could not be
 * finished: "{name} couldn't move" with a borderless Try again. When the
 * player's own key or model is the cause (T823) a second line names it and
 * offers "Switch to Sei"; switching runs the turn again. A model without tool
 * calls can never move, so there is no Try again for it: the turn runs again
 * once another model is picked (hydrate, on coming back to the panel).
 *
 * Shared by Four in a Row and Fleet Battle.
 */
import React from 'react';
import type { MinigameTurnFailure } from '@shared/minigameTurn';
import { OWN_KEY_COPY, ownKeyLine } from '@shared/ownKeyFailure';
import { byokQuotaLine } from '@shared/byokQuota';
import { MODEL_UNAVAILABLE_COPY } from '@shared/modelUnavailable';
import { useT } from '../../lib/i18n';
import { ERROR_COPY } from '../../lib/errors';
import { useUiStore } from '../../lib/stores/useUiStore';
import { BackToSeiOffer } from '../BackToSeiOffer';
import hud from './TabletopHud.module.css';

type Tr = (en: string, params?: Record<string, string | number>) => string;

/** The model has no tool calls: she can talk with it, never move. */
const NO_TOOLS_COPY = "The model picked in Playtime can't play board games. Pick another model there.";

/** The line that says what is wrong with the own key, or null when there is none to say. */
export function turnFailureLine(f: MinigameTurnFailure, t: Tr): string | null {
  if (f.reason === 'no_tools') return t(NO_TOOLS_COPY);
  const own = f.ownKey;
  if (!own) return null;
  if (own.reason === 'no_key') return t(ERROR_COPY.LOCAL_NO_API_KEY);
  if (own.reason === 'no_credit') return byokQuotaLine(t, own.kind);
  if (own.reason === 'model') return own.kind === 'anthropic' ? ownKeyLine(t, 'not_found', own.kind) : t(MODEL_UNAVAILABLE_COPY);
  if (own.reason in OWN_KEY_COPY) return ownKeyLine(t, own.reason as keyof typeof OWN_KEY_COPY, own.kind);
  return null;
}

export interface TurnFailedRowProps {
  failure: MinigameTurnFailure;
  companionName: string;
  onRetry?: () => void;
}

export function TurnFailedRow({ failure, companionName, onRetry }: TurnFailedRowProps): React.ReactElement {
  const t = useT();
  const line = turnFailureLine(failure, t);
  const noTools = failure.reason === 'no_tools';
  const offer = failure.ownKey?.reason ?? (noTools ? 'no_tools' : null);
  // The board underneath takes pointer and keys for moves; none of these
  // presses may reach it.
  const stop = (e: React.SyntheticEvent): void => e.stopPropagation();
  return (
    <div className={hud.turnFailed} onPointerDown={stop} onPointerUp={stop} onKeyDown={stop}>
      <div className={hud.turnRow}>
        <div className={hud.turnChip} role="status">
          {t("{name} couldn't move", { name: companionName })}
        </div>
        {onRetry && !noTools ? (
          <button type="button" className={`${hud.sceneBtn} ${hud.retryBtn}`} onClick={onRetry}>
            {t('Try again')}
          </button>
        ) : null}
      </div>
      {line ? <div className={hud.turnReason}>{line}</div> : null}
      {offer ? (
        <div className={hud.turnFix}>
          {offer === 'no_key' ? (
            <button
              type="button"
              className={`${hud.sceneBtn} ${hud.retryBtn}`}
              onClick={() => useUiStore.getState().navigate({ kind: 'credits', tab: 'mykeys' })}
            >
              {t('Add key')}
            </button>
          ) : null}
          <BackToSeiOffer surface="game" reason={offer} onSwitched={onRetry} lineClassName={hud.turnReason} />
        </div>
      ) : null}
    </div>
  );
}
