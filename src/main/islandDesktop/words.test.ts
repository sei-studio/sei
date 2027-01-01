import { describe, expect, it } from 'vitest';
import { UI_LANGUAGES } from '../../shared/uiLanguage';
import { NOTICE_TEXT, RESTART_TEXT, TRAY_TEXT } from './words';

describe.each([['the tray menu', TRAY_TEXT], ['the notice', NOTICE_TEXT], ['the question before a restart', RESTART_TEXT]] as const)('%s (T904)', (_, text) => {
  it('has words of its own in every language', () => {
    for (const l of UI_LANGUAGES) {
      const words = Object.values(text[l]) as string[];
      expect(words.every((w) => w.trim().length > 0 && !/[\u2013\u2014]/.test(w)), l).toBe(true);
      if (l !== 'en') expect(words.some((w) => (Object.values(text.en) as string[]).includes(w)), l).toBe(false);
    }
  });
});
