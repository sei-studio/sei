import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listenForEscape } from './escapeFullscreen';

/** Just enough window: real event dispatch, a dialog that is there or not. */
function fakeWindow() {
  const target = new EventTarget() as unknown as Window & { dialog: boolean };
  target.dialog = false;
  Object.assign(target, {
    setTimeout: (fn: () => void) => setTimeout(fn, 0),
    document: { querySelector: () => (target.dialog ? {} : null) },
  });
  return target;
}
const press = (target: Window, key: string, extra: Record<string, unknown> = {}): void => {
  target.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, ...extra }));
};
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

describe('Escape leaves in-app fullscreen (T829)', () => {
  let win: ReturnType<typeof fakeWindow>;
  const leave = vi.fn();
  beforeEach(() => {
    win = fakeWindow();
    leave.mockReset();
  });

  it('leaves once per press, only on Escape, and not after it is taken off', async () => {
    const off = listenForEscape(win, leave);
    press(win, 'Enter');
    press(win, 'Escape', { repeat: true });
    press(win, 'Escape', { isComposing: true });
    await settle();
    expect(leave).not.toHaveBeenCalled();
    press(win, 'Escape');
    await settle();
    expect(leave).toHaveBeenCalledTimes(1);
    off();
    press(win, 'Escape');
    await settle();
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it('a dialog takes the press, even when its own handler closes it first', async () => {
    listenForEscape(win, leave);
    win.dialog = true;
    win.addEventListener('keydown', () => { win.dialog = false; });
    press(win, 'Escape');
    await settle();
    expect(leave).not.toHaveBeenCalled();
    press(win, 'Escape');
    await settle();
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it('a handler that used the press (held ship, promotion picker) keeps fullscreen', async () => {
    listenForEscape(win, leave);
    win.addEventListener('keydown', (e) => e.preventDefault());
    press(win, 'Escape');
    await settle();
    expect(leave).not.toHaveBeenCalled();
  });
});
