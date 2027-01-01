import { describe, expect, it, vi } from 'vitest';
import { UI_LANGUAGES } from '../../shared/uiLanguage';

vi.mock('electron', () => ({ app: {}, Menu: {}, nativeImage: {}, Tray: class {} }));
import { TRAY_TEXT } from './tray';

describe('the tray menu (T904)', () => {
  it('has words of its own in every language', () => {
    for (const l of UI_LANGUAGES) {
      const words = Object.values(TRAY_TEXT[l]);
      expect(words.every((w) => w.trim().length > 0), l).toBe(true);
      if (l !== 'en') expect(words.some((w) => Object.values(TRAY_TEXT.en).includes(w)), l).toBe(false);
    }
  });
});
