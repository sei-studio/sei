/**
 * The frame a page stands in on the island home (T845). Its bar has the name
 * and the way out, so a page inside it draws no title, back or close of its
 * own, and hands its own buttons to the bar. Null: the classic home.
 */
import { createContext, useContext } from 'react';

export interface PanelFrame {
  /** Where a page puts its buttons; null until the bar is there. */
  actions: HTMLElement | null;
  /** Out of the page, one step. Asks first while something in it is unsaved. */
  back: () => void;
  /** Closing the page now would lose what the player wrote. */
  setUnsaved: (unsaved: boolean) => void;
}

export const PanelFrameContext = createContext<PanelFrame | null>(null);

export function usePanelFrame(): PanelFrame | null {
  return useContext(PanelFrameContext);
}
