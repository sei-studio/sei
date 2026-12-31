/**
 * Renderer half of the 261027 lazy Minecraft skins (main/skinGeneration.ts).
 *
 * A new companion starts with a free painted skin; its real (Gemini, billed)
 * skin is made when its owner launches Minecraft with it (product call 261227:
 * never from only opening the launch panel). Main starts it; the hook here
 * only reports it for the panel's status line. The profile's skin button calls
 * `sei.generateSkin` directly and joins the same generation, so a panel opened
 * while it runs shows the same progress.
 */
import { useEffect, useState } from 'react';
import { sei } from './ipcClient';
import { useDataStore } from './stores/useDataStore';
import { useAuthStore } from './stores/useAuthStore';
import { useUiStore } from './stores/useUiStore';
import { skinPendingOf, type Character } from '@shared/characterSchema';
import type { SkinGenOutcome } from '@shared/ipc';

/**
 * Whether this player may make the character's Minecraft skin: their own
 * companions only (main's rule in skinGeneration.mayGenerate). Defaults and
 * other people's characters (World / shared) reuse the owner's skin.
 */
export function canGenerateSkin(
  c: Pick<Character, 'is_default' | 'owner'>,
  currentUserId: string | null,
): boolean {
  if (c.is_default) return false;
  return c.owner == null || c.owner === currentUserId;
}

export type SkinPrepState =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'done'; outcome: SkinGenOutcome };

type T = (key: string, vars?: Record<string, string | number>) => string;

/**
 * Plain line for the launch panel, or null when there is nothing to say.
 * Every failure says the launch still works, with the simple skin.
 */
export function skinPrepLine(state: SkinPrepState, name: string, t: T): string | null {
  if (state.kind === 'running') return t("Making {name}'s Minecraft skin...", { name });
  if (state.kind !== 'done') return null;
  return skinFailureLine(state.outcome, name, t);
}

/** Why a generation did not produce a skin, for the panel and the profile. */
export function skinFailureLine(outcome: SkinGenOutcome, name: string, t: T): string | null {
  switch (outcome) {
    case 'insufficient_credits':
      return t("Not enough credits to make {name}'s Minecraft skin. They will use a simple one for now.", { name });
    case 'daily_limit':
      return t("You've made the most skins allowed today. {name} will use a simple one for now.", { name });
    case 'failed':
      return t("Couldn't make {name}'s Minecraft skin. They will use a simple one for now.", { name });
    case 'not_signed_in':
      return t('Sign in to make a Minecraft skin.');
    case 'no_portrait':
      return t('{name} needs a picture before Sei can make their skin.', { name });
    default:
      return null;
  }
}

/** An answer slower than this means a generation is running: say so. */
const RUNNING_AFTER_MS = 150;

/**
 * What to say about the character's Minecraft skin on the launch panel.
 * Asks main when the panel opens and again when a launch starts; asking never
 * makes a skin. Nothing is shown before the first launch: the companion has
 * its painted skin and nothing is running.
 */
export function useMinecraftSkinPrep(characterId: string): SkinPrepState {
  const currentUserId = useAuthStore((s) => (s.state.kind === 'signed_in' ? s.state.user.id : null));
  // A shared character can carry its owner's synced marker; only the owner's
  // device makes the skin, so nobody else shows progress for it.
  const pending = useDataStore((s) => {
    const c = s.characters.find((x) => x.id === characterId);
    return c ? skinPendingOf(c) && canGenerateSkin(c, currentUserId) : false;
  });
  // Both ways a launch starts: a summon in main, or parked until a world opens.
  const connecting = useDataStore((s) => s.summons[characterId]?.kind === 'connecting');
  const parked = useUiStore((s) => s.pendingSummonId === characterId);
  const [prep, setPrep] = useState<{ id: string; state: SkinPrepState }>({ id: characterId, state: { kind: 'idle' } });
  useEffect(() => {
    const show = (state: SkinPrepState): void => setPrep({ id: characterId, state });
    if (!pending) {
      // The marker clears when the skin lands, which must keep the line that
      // reported it but never leave a "Making..." behind.
      setPrep((cur) => (cur.state.kind === 'running' ? { id: characterId, state: { kind: 'idle' } } : cur));
      return;
    }
    let stale = false;
    const slow = setTimeout(() => show({ kind: 'running' }), RUNNING_AFTER_MS);
    void sei
      .skinProgress(characterId)
      .then((res) => {
        clearTimeout(slow);
        if (!stale) show(res.outcome === 'skipped' ? { kind: 'idle' } : { kind: 'done', outcome: res.outcome });
        // Also after the panel closed: the profile shows the new skin.
        if (res.outcome !== 'skipped') void useDataStore.getState().refreshCharacter(characterId);
      })
      .catch(() => {
        clearTimeout(slow);
        if (!stale) show({ kind: 'idle' });
      });
    return () => {
      stale = true;
      clearTimeout(slow);
    };
  }, [characterId, pending, connecting, parked]);
  return prep.id === characterId ? prep.state : { kind: 'idle' };
}
