/**
 * A voice a FREE ElevenLabs key may use (261231, T877) — MAIN only.
 *
 * A player who runs Sei on their own ElevenLabs key talks to their own
 * account. Sei's voices are Voice Library voices, and ElevenLabs refuses those
 * to a free account over the API ("Voice Library voices are not available via
 * the API to free tier users"), so every line failed and the companion was
 * silent. When ElevenLabs gives that refusal, the line is spoken with the
 * closest voice the account may use instead:
 *
 *   - candidates come from the ACCOUNT (GET /v2/voices with the key), never
 *     from a list in here: ElevenLabs retires its default voices (announced
 *     for 2026-12-31) and newer accounts do not have them at all. Allowed are
 *     the built-in voices (`premade`) and voices the player made themselves
 *     (`generated`, `cloned`); a saved copy of a library voice is still a
 *     library voice.
 *   - same gender always (a neutral voice may stand in, the opposite never),
 *     then the companion's language, age and accent as far as both are known.
 *   - decided once per companion and key, kept on disk while the key stays the
 *     same, so she does not change voice between calls.
 *
 * The companion's saved voice is never touched: the refusal is remembered only
 * for a while (REFUSED_TTL_MS), then the saved voice is asked for again, so an
 * upgraded ElevenLabs plan brings it back.
 *
 * Only for a base route that is the player's own key. On Sei cloud a refused
 * own voice already falls back to a Sei voice (tts.ts ownKeyFallback).
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { VOICES } from 'soulcaster';
import { isWellFormedVoiceId } from '../../shared/voiceIds';
import { atomicWrite } from '../../bot/brain/storage/atomicWrite.js';
import { loadAnalytics } from '../lazyAnalytics';
import { paths } from '../paths';
import { VOICE_INTERRUPTED } from './voiceRetry';

const LIST_URL = 'https://api.elevenlabs.io/v2/voices';
const LIST_TIMEOUT_MS = 6_000;
const LIST_MAX_PAGES = 3;
/** After a refusal the saved voice is not asked for again for this long. */
export const REFUSED_TTL_MS = 60 * 60_000;
/** No allowed voice (or no list): do not look again for this long. */
export const NONE_TTL_MS = 10 * 60_000;
/** Voices tried for ONE line. A refused request costs nothing, but time. */
export const MAX_TRIES_PER_LINE = 3;

export type VoiceAge = 'young' | 'adult' | 'elder';

/** What is known about the voice being replaced, or a candidate. */
export interface VoiceTraits {
  gender: 'male' | 'female' | 'neutral' | null;
  age: VoiceAge | null;
  accent: string | null;
}

export interface AllowedVoice extends VoiceTraits {
  id: string;
  category: 'premade' | 'generated' | 'cloned';
  /** Base language codes the voice is labelled or verified for. */
  languages: string[];
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim().toLowerCase() : '';
}

/** Accent words, from a pool voice's description or an ElevenLabs label. */
const ACCENTS: Array<[RegExp, string]> = [
  [/\b(british|england|english accent)\b/, 'british'],
  [/\birish\b/, 'irish'],
  [/\bscottish\b/, 'scottish'],
  [/\baustralian\b/, 'australian'],
  [/\bfrench\b/, 'french'],
  [/\bkorean\b/, 'korean'],
  [/\b(nordic|swedish|norwegian)\b/, 'nordic'],
  [/\b(american|southern|cowgirl|cowboy)\b/, 'american'],
];
function accentOf(text: string): string | null {
  const t = text.toLowerCase();
  for (const [re, accent] of ACCENTS) if (re.test(t)) return accent;
  return null;
}

function ageOf(label: string): VoiceAge | null {
  if (!label) return null;
  if (/young|teen|child/.test(label)) return 'young';
  if (/middle|adult/.test(label)) return 'adult';
  if (/old|elder|senior/.test(label)) return 'elder';
  return null;
}

/** A label when there is one; else the words of the voice's own description
 * (a designed voice usually has no labels). Both words present = unknown. */
function genderOf(label: string, text: string): VoiceTraits['gender'] {
  if (label === 'male' || label === 'female' || label === 'neutral') return label;
  if (/non-?binary|neutral/.test(label)) return 'neutral';
  const female = /\b(female|woman|girl|lady|she|her)\b/.test(text);
  const male = /\b(male|man|boy|guy|he|his)\b/.test(text);
  if (female === male) return null;
  return female ? 'female' : 'male';
}

/** The voices in one GET /v2/voices answer that a free key may use. */
export function parseAllowedVoices(json: unknown): AllowedVoice[] {
  const list = (json as { voices?: unknown } | null)?.voices;
  if (!Array.isArray(list)) return [];
  const out: AllowedVoice[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const v = raw as Record<string, unknown>;
    if (!isWellFormedVoiceId(v.voice_id)) continue;
    const category = str(v.category);
    if (category !== 'premade' && category !== 'generated' && category !== 'cloned') continue;
    if (category !== 'premade') {
      // A library voice added to the account keeps its category.
      const sharing = (v.sharing && typeof v.sharing === 'object' ? v.sharing : {}) as Record<string, unknown>;
      if (v.is_owner === false || str(sharing.status).startsWith('copied')) continue;
    }
    const labels = (v.labels && typeof v.labels === 'object' ? v.labels : {}) as Record<string, unknown>;
    const text = `${str(v.name)} ${str(v.description)} ${str(labels.description)}`;
    const languages = new Set<string>();
    const add = (l: unknown): void => {
      const code = str(l).split(/[-_]/)[0];
      if (code) languages.add(code);
    };
    add(labels.language);
    if (Array.isArray(v.verified_languages)) {
      for (const l of v.verified_languages) add((l as { language?: unknown } | null)?.language);
    }
    out.push({
      id: v.voice_id as string,
      category,
      gender: genderOf(str(labels.gender), text),
      age: ageOf(str(labels.age)),
      accent: accentOf(str(labels.accent)) ?? accentOf(text),
      languages: [...languages],
    });
  }
  return out;
}

type PoolVoice = { id: string; gender: string; age?: string; vibe?: string };
const POOL = new Map((VOICES as PoolVoice[]).map((v) => [v.id, v]));

/** What we know of the companion's saved voice. `gender` is the caller's
 * answer for a voice outside the pool (its marker, or the legacy table). */
export function traitsOfSavedVoice(voiceId: string, gender: string | null | undefined): VoiceTraits {
  const pool = POOL.get(voiceId);
  const g = pool?.gender ?? gender;
  return {
    gender: g === 'male' || g === 'female' || g === 'neutral' ? g : null,
    age: pool ? ageOf(pool.age ?? '') : null,
    accent: pool ? accentOf(pool.vibe ?? '') : null,
  };
}

/** Same gender 0, neutral 1, unknown 2; null = never (the opposite one). A
 * neutral or unknown companion voice takes anything, neutral first. */
function genderRank(want: VoiceTraits['gender'], have: VoiceTraits['gender']): number | null {
  if (want === 'male' || want === 'female') {
    if (have === want) return 0;
    if (have === 'neutral') return 1;
    return have === null ? 2 : null;
  }
  return have === 'neutral' ? 0 : 1;
}

const AGES: VoiceAge[] = ['young', 'adult', 'elder'];

/** FNV-1a: stable spread of companions over equally good voices. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Allowed voices for one companion, nearest first; other genders left out. */
export function rankAllowedVoices(
  voices: AllowedVoice[],
  want: VoiceTraits,
  opts: { characterId: string; language: string; taken?: ReadonlySet<string> },
): AllowedVoice[] {
  const rows = voices.flatMap((v) => {
    const g = genderRank(want.gender, v.gender);
    if (g === null) return [];
    const age = want.age && v.age ? Math.abs(AGES.indexOf(want.age) - AGES.indexOf(v.age)) : 1;
    const accent = want.accent && v.accent ? (want.accent === v.accent ? 0 : 2) : 1;
    // Larger weight = decided first.
    const score =
      g * 1000 +
      (v.category === 'cloned' ? 500 : 0) +
      (v.languages.includes(opts.language) ? 0 : 100) +
      age * 10 +
      accent * 2 +
      (opts.taken?.has(v.id) ? 1 : 0);
    return [{ v, score, tie: hash(`${opts.characterId}:${v.id}`) }];
  });
  rows.sort((a, b) => a.score - b.score || a.tie - b.tie);
  return rows.map((r) => r.v);
}

// ── Decisions (per key, on disk) and refusals (in memory) ───────────────────

interface StoreFile {
  version: 1;
  /** Fingerprint of the key the picks belong to; another key starts over. */
  key: string;
  /** By character id. `saved` = the voice that was refused. */
  picks: Record<string, { saved: string; voice: string }>;
}

export function voiceKeyFingerprint(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 16);
}

/** `${fp}:${voiceId}` → when a refused voice may be asked for again. */
const refusedUntil = new Map<string, number>();
/** `${fp}:${characterId}:${saved}` → until when there is nothing to use. */
const noneUntil = new Map<string, number>();
const deciding = new Map<string, Promise<string | null>>();

/** The stored key was saved or removed: ask ElevenLabs afresh. The picks on
 * disk stay (they belong to a key fingerprint). */
export function forgetFreePlanRefusals(): void {
  refusedUntil.clear();
  noneUntil.clear();
}

async function readStore(fp: string): Promise<StoreFile> {
  const empty: StoreFile = { version: 1, key: fp, picks: {} };
  try {
    const raw = JSON.parse(await readFile(paths.freePlanVoicesPath(), 'utf8')) as StoreFile;
    if (raw?.version !== 1 || raw.key !== fp || !raw.picks || typeof raw.picks !== 'object') return empty;
    return raw;
  } catch {
    return empty;
  }
}

/** Serialized read-change-write: two companions may decide at once. */
let writing: Promise<unknown> = Promise.resolve();
function changeStore(fp: string, change: (s: StoreFile) => void): Promise<void> {
  const next = writing.then(async () => {
    const s = await readStore(fp);
    change(s);
    await atomicWrite(paths.freePlanVoicesPath(), `${JSON.stringify(s)}\n`);
  });
  writing = next.catch(() => {});
  return next.catch((err) => {
    // The pick still speaks this run's line; only remembering it failed.
    console.warn(`[sei/voice] free-plan voice not remembered: ${(err as Error).message}`);
  });
}

/** Every allowed voice of the account, or null when it cannot be listed. */
async function listAllowed(key: string): Promise<AllowedVoice[] | null> {
  const out: AllowedVoice[] = [];
  let token = '';
  for (let page = 0; page < LIST_MAX_PAGES; page += 1) {
    const params = new URLSearchParams({ page_size: '100' });
    if (token) params.set('next_page_token', token);
    try {
      const res = await fetch(`${LIST_URL}?${params}`, {
        headers: { 'xi-api-key': key },
        signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
      });
      if (!res.ok) {
        console.warn(`[sei/voice] free-plan voice list: ${res.status}`);
        return out.length ? out : null;
      }
      const json = (await res.json()) as { has_more?: unknown; next_page_token?: unknown };
      out.push(...parseAllowedVoices(json));
      token = json.has_more === true && typeof json.next_page_token === 'string' ? json.next_page_token : '';
    } catch (err) {
      console.warn(`[sei/voice] free-plan voice list failed: ${(err as Error).message}`);
      return out.length ? out : null;
    }
    if (!token) break;
  }
  return out;
}

export interface FreePlanRequest {
  key: string;
  characterId: string;
  /** The companion's saved voice (the refused one). */
  savedVoiceId: string;
  /** Gender of a saved voice that is not in Sei's pool. */
  gender?: string | null;
  /** The language the companion speaks. */
  language: string;
  /** Nobody waits for the line any more. */
  signal?: AbortSignal;
}

/** Is `voiceId` known to be refused for this key right now? */
export function isRefusedForKey(key: string, voiceId: string): boolean {
  return (refusedUntil.get(`${voiceKeyFingerprint(key)}:${voiceId}`) ?? 0) > Date.now();
}

/** Shape only: which kind of voice stands in, and how well it fits. */
function report(props: Record<string, string | boolean>): void {
  void loadAnalytics()
    .then((a) => a.captureDiagnosticThrottled('voice_free_plan_stand_in', Object.values(props).join('|'), props, 60_000))
    .catch(() => {});
}

/** The voice to try next for this companion, decided now if it has to be. */
async function decide(req: FreePlanRequest, fp: string): Promise<string | null> {
  const store = await readStore(fp);
  const kept = store.picks[req.characterId];
  if (kept?.saved === req.savedVoiceId && !isRefusedForKey(req.key, kept.voice)) return kept.voice;
  const voices = await listAllowed(req.key);
  const none = (result: string): null => {
    noneUntil.set(`${fp}:${req.characterId}:${req.savedVoiceId}`, Date.now() + NONE_TTL_MS);
    report({ result });
    return null;
  };
  if (!voices) return none('list_failed');
  const want = traitsOfSavedVoice(req.savedVoiceId, req.gender);
  const taken = new Set(
    Object.entries(store.picks).flatMap(([id, p]) => (id === req.characterId ? [] : [p.voice])),
  );
  const [best] = rankAllowedVoices(
    voices.filter((v) => v.id !== req.savedVoiceId && !isRefusedForKey(req.key, v.id)),
    want,
    { characterId: req.characterId, language: req.language, taken },
  );
  if (!best) return none(voices.length ? 'no_match' : 'no_voices');
  await changeStore(fp, (s) => {
    s.picks[req.characterId] = { saved: req.savedVoiceId, voice: best.id };
  });
  report({
    result: 'picked',
    category: best.category,
    same_gender: best.gender === want.gender,
    language_match: best.languages.includes(req.language),
  });
  return best.id;
}

/**
 * Speak one line with the player's own key: the saved voice, or, once
 * ElevenLabs has refused it to this account, the allowed voice nearest to it.
 * `attempt` sends one request; `isRefusal(err)` = the plan does not cover this
 * voice, `isGone(err)` = the account no longer has it. `onStandIn` runs once
 * another voice has spoken. When nothing can stand in, the refusal itself is
 * thrown, like before.
 */
export async function withFreePlanVoice<T>(
  req: FreePlanRequest,
  attempt: (voiceId: string) => Promise<T>,
  hooks: {
    refusal: Error;
    isRefusal: (err: unknown) => boolean;
    isGone: (err: unknown) => boolean;
    onStandIn: (noticeId: string) => void;
  },
): Promise<T> {
  const fp = voiceKeyFingerprint(req.key);
  let refusal: unknown = hooks.refusal;
  const refuse = (voiceId: string): void => {
    refusedUntil.set(`${fp}:${voiceId}`, Date.now() + REFUSED_TTL_MS);
  };
  if (!isRefusedForKey(req.key, req.savedVoiceId)) {
    try {
      return await attempt(req.savedVoiceId);
    } catch (err) {
      if (!hooks.isRefusal(err)) throw err;
      refusal = err;
      refuse(req.savedVoiceId);
    }
  }
  const noneKey = `${fp}:${req.characterId}:${req.savedVoiceId}`;
  for (let i = 0; i < MAX_TRIES_PER_LINE; i += 1) {
    if (req.signal?.aborted) throw new Error(VOICE_INTERRUPTED);
    if ((noneUntil.get(noneKey) ?? 0) > Date.now()) throw refusal;
    // Several lines of one reply are requested together: decide once.
    let pending = deciding.get(noneKey);
    if (!pending) {
      pending = decide(req, fp).finally(() => deciding.delete(noneKey));
      deciding.set(noneKey, pending);
    }
    const voice = await pending;
    if (req.signal?.aborted) throw new Error(VOICE_INTERRUPTED);
    if (!voice) throw refusal;
    try {
      const out = await attempt(voice);
      hooks.onStandIn(createHash('sha256').update(noneKey).digest('hex').slice(0, 16));
      return out;
    } catch (err) {
      // Its default voices are going away: one that is gone is just not a
      // candidate any more. Anything else (credits, network) is its own error.
      if (!hooks.isRefusal(err) && !hooks.isGone(err)) throw err;
      refuse(voice);
    }
  }
  // Three refused in a row: this account can use none of them for now.
  noneUntil.set(noneKey, Date.now() + NONE_TTL_MS);
  report({ result: 'all_refused' });
  throw refusal;
}
