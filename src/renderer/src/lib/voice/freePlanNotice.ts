/**
 * Free ElevenLabs plan, own key (261231, T877): the companion's voice is not
 * open to it, so main speaks with a voice that is (main/voice/freePlanVoice.ts).
 * The player hears about it once per companion and key, in a call or in
 * read-aloud, whichever comes first. `noticeId` is main's opaque id for that
 * pair; the ones already said are kept in localStorage.
 */
import { t } from '../i18n';

const TOLD_KEY = 'sei.freePlanVoiceTold';
const TOLD_MAX = 200;

/** Also the fallback when localStorage is not available. */
const toldThisRun = new Set<string>();

function readTold(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(TOLD_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** The line to show for this companion and key, or null when it was said. */
export function freePlanVoiceNotice(noticeId: string): string | null {
  const told = readTold();
  if (toldThisRun.has(noticeId) || told.includes(noticeId)) return null;
  toldThisRun.add(noticeId);
  try {
    localStorage.setItem(TOLD_KEY, JSON.stringify([...told, noticeId].slice(-TOLD_MAX)));
  } catch {
    /* said once per run then */
  }
  return t('[speaking with another voice, theirs needs a paid ElevenLabs plan or Sei voices]');
}

/** Test seam: a new app run. */
export function _resetFreePlanNoticeForTests(): void {
  toldThisRun.clear();
}
