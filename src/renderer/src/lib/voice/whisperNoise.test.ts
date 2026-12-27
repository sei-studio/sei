/** The local Whisper noise filter (261227: split out of the worker to test it). */
import { describe, expect, it } from 'vitest';
import { cleanTranscript } from './whisperNoise';

describe('cleanTranscript', () => {
  it('drops the known silence phrases and strips bracketed tags', () => {
    for (const t of ['you', 'You.', ' YOU ', 'Thank you.', 'the', '谢谢观看。', '[clicking]', '(music)']) expect(cleanTranscript(t), t).toBe('');
    expect(cleanTranscript(' [clicking] cut the red one ')).toBe('cut the red one');
  });

  it('with short answers on, keeps "you" and still drops the rest', () => {
    for (const t of ['you', 'You.', 'YOU']) expect(cleanTranscript(t, true)).toBe(t);
    for (const t of ['Thank you.', 'Thanks for watching!', '.', 'the', 'so', 'bye.', '谢谢观看。', '[clicking]']) expect(cleanTranscript(t, true), t).toBe('');
  });
});
