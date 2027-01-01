/**
 * Escape leaves in-app fullscreen (T829): in fullscreen the only way out was a
 * button that is hidden until the pointer reaches the bottom edge.
 *
 * One key press does one thing. The press belongs to someone else when a
 * dialog is open (it closes) or when a handler called preventDefault (a held
 * ship goes back, a promotion picker closes). The dialog is looked for in the
 * capture phase, before its own handler can take it off the page, and the
 * decision waits until every handler has run.
 */
export function listenForEscape(target: Window, leave: () => void): () => void {
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || e.isComposing || e.repeat) return;
    if (target.document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return;
    target.setTimeout(() => {
      if (!e.defaultPrevented) leave();
    }, 0);
  };
  target.addEventListener('keydown', onKey, { capture: true });
  return () => target.removeEventListener('keydown', onKey, { capture: true });
}
