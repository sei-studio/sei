/**
 * What the local Whisper worker drops before a transcript leaves it. Split out
 * of whisperWorker.ts (261227) so it can be tested; pure.
 */

/**
 * Whisper hallucinates fillers on silence/noise; drop the well-known ones.
 * The non-English entries are Whisper's notorious dataset-watermark
 * hallucinations (video-outro phrases and subtitle credits it emits on
 * silence in that decode language) — without them, quiet stretches on a call
 * produce phantom turns.
 */
const NOISE_TRANSCRIPTS = new Set([
  // English
  '', 'you', 'thank you.', 'thanks for watching!', 'thank you for watching!',
  '.', 'bye.', 'so', 'the',
  // Chinese
  '谢谢观看', '谢谢大家', '谢谢', '字幕由amara.org社区提供', '请订阅',
  // Japanese
  'ご視聴ありがとうございました', 'ありがとうございました', 'おやすみなさい',
  'ん', 'チャンネル登録をお願いします',
  // Korean
  '시청해주셔서 감사합니다', '감사합니다', '구독과 좋아요 부탁드립니다',
  // French
  'merci', "merci d'avoir regardé", "sous-titres réalisés par la communauté d'amara.org",
  'à bientôt',
  // Spanish
  'gracias', 'gracias por ver el video', 'subtítulos realizados por la comunidad de amara.org',
  '¡gracias!',
  // Russian, Portuguese, Italian (261116)
  'спасибо', 'спасибо за просмотр', 'продолжение следует...', 'субтитры сделал dimatorzok',
  'obrigado', 'obrigado por assistir', 'legendas pela comunidade amara.org',
  'grazie', 'grazie per la visione', 'sottotitoli creati dalla comunità amara.org',
]);

/**
 * `shortAnswers` (261227): a bomb session is on (KTANE), where "you" is a
 * word the player reads off the bomb. Only that one passes; the rest of the
 * list is never an answer there.
 */
export function cleanTranscript(raw: string, shortAnswers = false): string {
  // Whisper annotates non-speech as bracketed/parenthesized tags — observed
  // live: keyboard sounds → "[clicking]". Strip every such group; if nothing
  // spoken remains, the utterance was noise, not words.
  const text = raw
    .replace(/\[[^\]]*\]|\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const norm = text.toLowerCase();
  // CJK output ends in full-width punctuation ("谢谢观看。") — compare with the
  // trailing punctuation stripped too, so the noise list stays short.
  const bare = norm.replace(/[.。．!！?？、,，\s]+$/u, '');
  if (shortAnswers && bare === 'you') return text;
  return NOISE_TRANSCRIPTS.has(norm) || NOISE_TRANSCRIPTS.has(bare) ? '' : text;
}
