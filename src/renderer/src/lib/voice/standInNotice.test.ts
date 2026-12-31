/**
 * 261231 (T877): the notices for a voice the player's own ElevenLabs key
 * cannot speak, in every app language.
 */
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  (globalThis as { window?: unknown }).window ??= { sei: {} };
});
import { broadcastNoticeText } from './chatBroadcastSpeaker';
import { _resetFreePlanNoticeForTests, standInNotice } from './freePlanNotice';
import { ES } from '../i18n/es';
import { IT } from '../i18n/it';
import { JA } from '../i18n/ja';
import { PT_BR } from '../i18n/pt-BR';
import { RU } from '../i18n/ru';
import { ZH_MISC } from '../i18n/zh/misc';

const read = (error: string): string => broadcastNoticeText('voice_unavailable', error, 'elevenlabs_key');

describe('own-key stand-in notices', () => {
  it('a paid plan is named only when that is the reason', () => {
    _resetFreePlanNoticeForTests();
    const said = (['plan', 'retired', 'missing'] as const).map((reason) => standInNotice({ reason, noticeId: reason })!);
    expect(said.map((s) => /paid/.test(s))).toEqual([true, false, false]);
    expect(standInNotice({ reason: 'retired', noticeId: 'retired' })).toBeNull();
    expect(read('VOICE_RETIRED: x')).toBe('[voice unavailable, ElevenLabs no longer offers this voice]');
    expect(read('VOICE_ELEVEN_KEY_NO_VOICES: x')).toBe('[voice unavailable, your ElevenLabs key needs permission to read voices]');
    expect(read('VOICE_NEEDS_PAID_PLAN: x')).toMatch(/paid/);
    expect(broadcastNoticeText('no_credits', 'VOICE_ELEVEN_PAYMENT: x', 'elevenlabs_key')).toBe(
      '[voice paused, your ElevenLabs account has a payment problem]',
    );
  });

  it('all of them are translated', () => {
    _resetFreePlanNoticeForTests();
    const texts = [
      ...(['plan', 'retired', 'missing'] as const).map((reason) => standInNotice({ reason, noticeId: reason })!),
      read('VOICE_RETIRED'),
      read('VOICE_ELEVEN_KEY_NO_VOICES'),
      'ElevenLabs has retired this voice. Pick another to choose how they sound.',
      broadcastNoticeText('no_credits', 'VOICE_ELEVEN_PAYMENT: x', 'elevenlabs_key'),
      '[speaking with a Sei voice, your ElevenLabs account has a payment problem]',
      'Your ElevenLabs account has a payment problem.',
    ];
    for (const dict of [ES, IT, JA, PT_BR, RU, ZH_MISC] as Array<Record<string, string>>) {
      for (const text of texts) expect(dict[text], text).toBeTruthy();
    }
  });
});
