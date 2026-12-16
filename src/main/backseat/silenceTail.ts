/**
 * 261214 (backseat QA6 fix-next 4): a reply that says something and then
 * ends on the (silence) marker. The HUD note offers "(silence) and nothing
 * else", and the model sometimes writes its working first and then passes:
 * "Their health is at the same spot, and Varkas is taking hits too. Nothing
 * new that I can make out. (silence)". The marker is our own protocol token
 * (isSilenceFiller, the same shapes every surface parses), so this only finds
 * where it starts at the end of the text; it reads none of the words before it.
 */
import { isSilenceFiller } from '../../bot/brain/silenceFiller.js';

/** The reply's words before a trailing silence marker, or null when the
 *  reply does not end on one (or is nothing but one: isSilenceFiller's case). */
export function splitTrailingSilence(text: string): { words: string; marker: string } | null {
  const t = text.trimEnd();
  if (!t || isSilenceFiller(t)) return null;
  // The marker opens with a bracket or an asterisk; try each such opening
  // from the end, so the shortest tail that is a whole marker wins.
  for (let i = t.length - 1; i > 0; i--) {
    const c = t[i];
    if (c !== '(' && c !== '[' && c !== '*') continue;
    const tail = t.slice(i);
    if (!isSilenceFiller(tail)) continue;
    // An asterisk run ("**silence**") opens at its first star.
    let start = i;
    while (start > 0 && t[start - 1] === c) start--;
    const words = t.slice(0, start).trim();
    return words ? { words, marker: t.slice(start).trim() } : null;
  }
  return null;
}
