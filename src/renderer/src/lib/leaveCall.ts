/**
 * Where the call view leads when the call is over. Classic: her chat. On the
 * island (T845): back to where the call was started, which is the chat, her
 * page, or the bare town.
 */
import { isIslandOn, useIslandStore } from './stores/useIslandStore';
import { useUiStore } from './stores/useUiStore';

export function leaveCallView(characterId: string): void {
  const ui = useUiStore.getState();
  if (!isIslandOn()) return ui.navigate({ kind: 'chat', characterId });
  const { back } = useIslandStore.getState();
  ui.setHomeTab(back?.world ? 'world' : 'home');
  ui.navigate(back?.view ?? { kind: 'home' });
}
