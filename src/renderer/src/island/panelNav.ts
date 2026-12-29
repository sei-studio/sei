/**
 * Moving between panels (T845). There is no second router: these only call
 * navigate() and keep the one Back place next to it.
 */
import { useIslandStore } from '../lib/stores/useIslandStore';
import { useUiStore } from '../lib/stores/useUiStore';
import { isPanel, nextBack, placeOf } from './panelRules';

/** Close the panel, whatever it is: back to the bare town. */
export function closePanel(): void {
  const ui = useUiStore.getState();
  useIslandStore.getState().setBack(null);
  ui.setChatReturnId(null);
  ui.setHomeTab('home');
  ui.navigate({ kind: 'home' });
}

/** Return to the one place before this panel, or close when there is none. */
export function goBack(): void {
  const back = useIslandStore.getState().back;
  if (!back) return closePanel();
  const ui = useUiStore.getState();
  ui.setHomeTab(back.world ? 'world' : 'home');
  ui.navigate(back.view);
}

/** Remember where each new panel was opened from. Returns the unsubscribe. */
export function trackBack(): () => void {
  return useUiStore.subscribe((s, prev) => {
    if (s.view === prev.view && s.homeTab === prev.homeTab) return;
    const island = useIslandStore.getState();
    const back = nextBack(placeOf(prev), island.back, placeOf(s));
    if (back !== island.back) island.setBack(back);
    // A box on the bare town never stays open under a panel.
    if (isPanel(placeOf(s)) && island.box) island.setBox(null);
  });
}
