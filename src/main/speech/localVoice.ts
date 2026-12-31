/**
 * ElevenLabs voiceId → local speech voice mapping (260816, china-compat W3+W4).
 *
 * Every character KEEPS `metadata.voiceId` as an ElevenLabs pool id — it is
 * the persisted, cloud-synced identity of the voice. Local TTS derives from it
 * only what a local voice can express: GENDER. The pool metadata (soulcaster
 * VOICES) carries gender for current voices; the 260707-curated legacy ids get
 * a static gender table here (transcribed from the section comments in
 * shared/poolVoiceIds.ts LEGACY_VOICE_IDS — that set is closed history, so a
 * table cannot drift).
 *
 * (gender, conversation language) → one of four local voice slots, served by
 * TWO packs — each pack carries both genders via speaker ids:
 *   en-f / en-m   vits-piper-en_US-libritts_r-medium (904 speakers)
 *   zh-f / zh-m   vits-icefall-zh-aishell3 (174 speakers)
 *
 * Speaker id curation (260816, measured on this machine): median F0 estimated
 * by autocorrelation over voiced 40ms windows of the same synthesized line
 * per speaker (scratchpad pitch-sweep; 16-speaker sweep for en, 17 for zh).
 *   en-f  sid 0    (~185 Hz, female register; also the speaker the Piper
 *                  authors demo libritts_r with — sid 100 at ~227 Hz is the
 *                  brighter alternate if 0 reads too low by ear)
 *   en-m  sid 50   (~105 Hz, clean male register; alternates 3/90/200 all
 *                  ~109-113 Hz). NOTE valid sid range is 0..903 — the model
 *                  clamps out-of-range sids to 0 with only a stderr warning.
 *   zh-f  sid 66   (~250 Hz; also the sherpa-onnx docs' demo speaker)
 *   zh-m  sid 40   (AISHELL3_MALE_REGISTER_SID, ~136 Hz — the lowest-pitch
 *                  aishell3 speaker in the sweep; sids 10 and 110 tie at
 *                  ~136-138 Hz). aishell3 is an all-female corpus, so this is
 *                  a male REGISTER rather than a male voice; a genuinely
 *                  deeper zh male needs a future dedicated pack. The one we
 *                  had (chaowen, ~162 Hz) was removed 260908 over licensing:
 *                  BZNSYP non-commercial weights lineage — see packs.ts.
 * To change a speaker: edit LOCAL_VOICE_SPEC below (sid), nothing else — the
 * pack stays the same, no re-download.
 *
 * Only en and zh have local voices. Any other conversation language falls back
 * to the ENGLISH voice (it will read non-Latin text poorly; local TTS scope is
 * en+zh by decision, from the 260816 china-compat stream).
 */
import { VOICES } from 'soulcaster';
import type { SpeechPackId } from './packs';

export type LocalVoiceId = 'en-f' | 'en-m' | 'zh-f' | 'zh-m';

export type VoiceGender = 'female' | 'male';

export interface LocalVoiceSpec {
  packId: SpeechPackId;
  /** Speaker id inside the pack's model. */
  sid: number;
  /** Base speaking-rate nudge (sherpa `speed`; 1 = the model's natural pace).
   * Per-voice so a pack that reads unnaturally fast/slow at 1.0 can be
   * corrected here without touching the renderer's pitch path (pitchBus
   * playbackRate applies ON TOP of this, unchanged). */
  rate: number;
}

/** The deepest aishell3 register measured in the 260816 sweep (sid 40,
 * ~136 Hz median F0; sids 10 and 110 tie at ~136-138 Hz). This IS the zh male
 * voice since 260908 — the dedicated chaowen pack was removed over its
 * non-commercial weights lineage (see packs.ts). */
export const AISHELL3_MALE_REGISTER_SID = 40;

export const LOCAL_VOICE_SPEC: Record<LocalVoiceId, LocalVoiceSpec> = {
  'en-f': { packId: 'tts-en', sid: 0, rate: 1.0 },
  'en-m': { packId: 'tts-en', sid: 50, rate: 1.0 },
  'zh-f': { packId: 'tts-zh', sid: 66, rate: 1.0 },
  'zh-m': { packId: 'tts-zh', sid: AISHELL3_MALE_REGISTER_SID, rate: 1.0 },
};

/**
 * Gender of the legacy pool ids (shared/poolVoiceIds.ts LEGACY_VOICE_IDS: the
 * 260707 cut plus the 261119 and 261231 retirements). Closed set; transcribed from that
 * module's comments. A test keeps it covering every legacy id.
 */
const LEGACY_VOICE_GENDER: Record<string, VoiceGender> = {
  // female
  EXAVITQu4vr4xnSDxMaL: 'female', // Sarah
  FGY2WhTYpPnrIDTdsKH5: 'female', // Laura
  cgSgspJ2msm6clMCkdW9: 'female', // Jessica
  tpS5zOAgWUiQMhzYbG2h: 'female', // Sapphire
  m0MqfGOWTAfVVEaz4KxX: 'female', // Alexandra
  MJqcNjMbvfGUxatGjPcI: 'female', // Daisy
  Y0G5nEDw2qHnUHGmtoM9: 'female', // Boo
  Xb7hH8MSUJpSbSDYk0k2: 'female', // Alice
  XrExE9yKIg1WjnnlVkGX: 'female', // Matilda
  hpp4J3VqNfWAUOO0d1Us: 'female', // Bella
  pFZP5JQG7iQjIQuC4Bku: 'female', // Lily
  FF59babHL8N8gfTgtBMT: 'female', // Jodi
  DIS307HFaAvJZzq496qM: 'female', // Cecilia
  vHMylH8q68M5Wk9WkVr1: 'female', // Claudia
  u6a6bRv82Zfi9NzoIqvt: 'female', // Lia
  xIzR6egd3S3LJZbVW0c1: 'female', // Margaret
  '2qQJWjw5XdG80GreshqG': 'female', // Eleanor
  wGcFBfKz5yUQqhqr0mVy: 'female', // Maria
  // male
  IKne3meq5aSn9XLyUdCD: 'male', // Charlie
  TX3LPaxmHKxFdv7VOQHJ: 'male', // Liam
  bIHbv24MWmeRgasZH58o: 'male', // Will
  CwhRBWXzGAHq8TQ4Fs17: 'male', // Roger
  JBFqnCBsd6RMkjVDRZzb: 'male', // George
  cjVigY5qzO86Huf0OWal: 'male', // Eric
  iP95p4xoKVk53GoZ742B: 'male', // Chris
  nPczCjzI2devNBz1zQrb: 'male', // Brian
  onwK4e9ZLuTAKqWW03F9: 'male', // Daniel
  pNInz6obpgDQGcFmaJgB: 'male', // Adam
  enzbGixeo55iqn1QxbbC: 'male', // Jon
  pCL8Ua4MoAGISUaDmw69: 'male', // Miller
  pqHfZKP75CvOlQylNhV4: 'male', // Bill
  PerZoH0r6nxBZXCoIPpv: 'male', // Michael
  UzI1NsMEV3ni5JRkRSls: 'male', // Alistair
  RcEmXcISaHUgHOU4uNTz: 'male', // Hansi
  // Retired from VOICES 261119. Neutral ones map to 'female', the same as a
  // neutral pool voice, so their local voice does not change.
  YHcCpa6SBWnKDaCPZJQR: 'female', // Mora
  bAq8AI9QURijOtmeFFqT: 'female', // Sigma (neutral)
  SAz9YHcvj6GT2YYXdXww: 'female', // River (neutral)
  Z9VxF84ucVtzvKlmYFhh: 'female', // Ramona (neutral)
  YKlogvnVogI4aFHoGIEw: 'female', // Aaron (neutral)
  '7squ7rvxEIZ2rYy7KYPP': 'male', // Malakai
  M5E055lOUxMi0kJpGyE9: 'male', // Gravel
  '507tTFX0IPtqFzGd1CAL': 'male', // Rusty
  // Retired by ElevenLabs, out of VOICES 261231.
  SOYHLrjzK2X1ezoPC6cr: 'male', // Harry
  N2lVS1w4EtoT3dr4eOWO: 'male', // Callum
};

type PoolVoice = { id: string; gender: string };

const POOL_GENDER: Map<string, string> = new Map(
  (VOICES as PoolVoice[]).map((v) => [v.id, v.gender]),
);

/**
 * The gender the local voice should take for an ElevenLabs voice id.
 * 'neutral' pool voices (and unknown ids — a voice we cannot classify) map to
 * 'female': an arbitrary but stable default, chosen over guessing from the
 * persona because a wrong-but-consistent voice beats one that flips.
 */
export function voiceGenderFor(voiceId: string | undefined | null, genderHint?: string | null): VoiceGender {
  if (!voiceId) return 'female';
  const pool = POOL_GENDER.get(voiceId);
  if (pool === 'male') return 'male';
  if (pool === 'female') return 'female';
  if (pool === 'neutral') return 'female';
  const legacy = LEGACY_VOICE_GENDER[voiceId];
  if (legacy) return legacy;
  // A voice from the user's own ElevenLabs account (261019) is not in either
  // table; its ElevenLabs gender label rides metadata.voiceOwn.gender.
  if (genderHint === 'male') return 'male';
  return 'female';
}

/** Pick the local voice slot for (gender, conversation language). Only zh has
 * its own local voices; every other language uses the English pack. */
export function localVoiceFor(gender: VoiceGender, language: string): LocalVoiceId {
  if (language === 'zh') return gender === 'male' ? 'zh-m' : 'zh-f';
  return gender === 'male' ? 'en-m' : 'en-f';
}

/** Full resolution: ElevenLabs voiceId + language → local voice slot. */
export function resolveLocalVoice(
  voiceId: string | undefined | null,
  language: string,
): LocalVoiceId {
  return localVoiceFor(voiceGenderFor(voiceId), language);
}

/**
 * One installed-pack-aware pick (260908). The plain (gender, language) slot
 * says which voice SHOULD speak; this says which voice CAN, given what is
 * actually downloaded. Priority: exact slot, then the other language's pack
 * at the same gender (each pack carries both registers via speaker ids, so
 * cross-language is the only substitution left). Wrong-language speech beats
 * silence: a companion whose line goes unspoken reads as broken, while an
 * accented line reads as a missing download (the caller surfaces which pack
 * would fit better via `missingPreferredPack`). Null only when NO voice pack
 * is installed.
 */
export interface LocalVoicePick {
  voice: LocalVoiceId;
  /** The pack that would fit the conversation language better but is not
   * installed; null when the spoken pack already matches the language. */
  missingPreferredPack: SpeechPackId | null;
}

/** Candidate voices in preference order for one (gender, language) slot:
 * the slot itself, then the other language's pack at the same gender. */
function candidatesFor(gender: VoiceGender, language: string): LocalVoiceId[] {
  if (language === 'zh') {
    return gender === 'male' ? ['zh-m', 'en-m'] : ['zh-f', 'en-f'];
  }
  return gender === 'male' ? ['en-m', 'zh-m'] : ['en-f', 'zh-f'];
}

/** Whether a local voice slot speaks the given conversation language. */
function speaksLanguage(voice: LocalVoiceId, language: string): boolean {
  const zhVoice = voice === 'zh-f' || voice === 'zh-m';
  return language === 'zh' ? zhVoice : !zhVoice;
}

export function pickLocalVoice(
  gender: VoiceGender,
  language: string,
  readyPacks: Iterable<SpeechPackId>,
): LocalVoicePick | null {
  const ready = new Set(readyPacks);
  const preferredPack = LOCAL_VOICE_SPEC[localVoiceFor(gender, language)].packId;
  for (const voice of candidatesFor(gender, language)) {
    if (!ready.has(LOCAL_VOICE_SPEC[voice].packId)) continue;
    return {
      voice,
      missingPreferredPack: speaksLanguage(voice, language) ? null : preferredPack,
    };
  }
  return null;
}
