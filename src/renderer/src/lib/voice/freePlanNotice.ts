/**
 * Own ElevenLabs key (261231, T877): it cannot speak the companion's voice, so
 * main speaks with another one (main/voice/freePlanVoice.ts). The player hears
 * why once per companion, key and reason, in a call or in read-aloud,
 * whichever comes first. `noticeId` is main's opaque id for the three; the
 * ones already said are kept in localStorage.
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

/** The line to show, or null when it was said. */
export function standInNotice({ reason, noticeId }: { reason: 'plan' | 'retired' | 'missing'; noticeId: string }): string | null {
  const told = readTold();
  if (toldThisRun.has(noticeId) || told.includes(noticeId)) return null;
  toldThisRun.add(noticeId);
  try {
    localStorage.setItem(TOLD_KEY, JSON.stringify([...told, noticeId].slice(-TOLD_MAX)));
  } catch {
    /* said once per run then */
  }
  if (reason === 'retired') return t('[speaking with another voice, ElevenLabs no longer offers theirs]');
  if (reason === 'missing') return t('[speaking with another voice, theirs is not in your ElevenLabs account]');
  return t('[speaking with another voice, theirs needs a paid ElevenLabs plan or Sei voices]');
}

/** Test seam: a new app run. */
export function _resetFreePlanNoticeForTests(): void {
  toldThisRun.clear();
}
