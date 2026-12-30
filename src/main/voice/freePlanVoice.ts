/**
 * Another voice when the player's own ElevenLabs key cannot speak the
 * companion's (261231, T877) — MAIN only.
 *
 * A player who runs Sei on their own ElevenLabs key talks to their own
 * account. Its refusals used to leave the companion silent on every line:
 *
 *   - 'plan'    Sei's voices are Voice Library voices, and "Voice Library
 *               voices are not available via the API to free tier users".
 *   - 'retired' the voice is one of ElevenLabs' default voices, which it
 *               retires on 2026-12-31 (shared/retiredVoices.ts).
 *   - 'missing' the account has no such voice (deleted, or left the library).
 *
 * The line is then spoken with another voice, in this order:
 *
 *   1. a retired voice: its fixed replacement, the one Sei cloud uses. A
 *      library voice, so not on a key known to be on a free plan.
 *   2. the voice that stood in before.
 *   3. the nearest voice the ACCOUNT may use (GET /v2/voices with the key,
 *      never a list in here). Allowed are built-in voices (`premade`) and
 *      voices the player made (`generated`, `cloned`); a saved copy of a
 *      library voice is still a library voice. When the companion's gender is
 *      known, only that gender or a neutral voice: never the opposite, and
 *      never a voice whose gender nobody labelled. Then language, age and
 *      accent; a retired default voice after the ones that last, a cloned
 *      voice (a real person) last.
 *   4. none: the caller may use an installed on-device voice (NoStandInError).
 *
 * The voice that worked is kept on disk per companion and key, so she does not
 * change voice between calls. A stand-in that is refused in ANY wording is
 * dropped and the next one tried: how ElevenLabs words an expired voice is not
 * documented.
 *
 * The companion's saved voice is never touched: its refusal is remembered only
 * for a while (REFUSED_TTL_MS), then it is asked for again, so an upgraded
 * ElevenLabs plan brings it back.
 *
 * Only for a base route that is the player's own key. On Sei cloud a refused
 * own voice already falls back to a Sei voice (tts.ts ownKeyFallback), and the
 * proxy replaces retired voices.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { VOICES } from 'soulcaster';
import { isWellFormedVoiceId } from '../../shared/voiceIds';
import { atomicWrite } from '../../bot/brain/storage/atomicWrite.js';
import { loadAnalytics } from '../lazyAnalytics';
import { paths } from '../paths';
import { freshDispatcher } from '../../bot/net/systemProxy.js';
import { isRetiredVoiceId, replacementVoiceId } from '../../shared/retiredVoices';
import { VOICE_INTERRUPTED } from './voiceRetry';

const LIST_URL = 'https://api.elevenlabs.io/v2/voices';
const LIST_TIMEOUT_MS = 6_000;
const LIST_MAX_PAGES = 3;
/** After a refusal the saved voice is not asked for again for this long. */
export const REFUSED_TTL_MS = 60 * 60_000;
/** The account's voices are not listed again for this long. */
export const LIST_TTL_MS = 10 * 60_000;
/** The same when the list could not be read (network, a server error). */
export const LIST_FAILED_TTL_MS = 30_000;
/** The same when no other voice spoke the line: then the answer may be about
 * something else, however it was worded. */
export const UNPROVEN_TTL_MS = 60_000;
/** The account's own voices tried for ONE line. A refused request costs
 * nothing, but time. */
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

/** Same gender 0, neutral 1; null = never (the opposite one, or a voice whose
 * gender is not known: it may be the opposite). A companion whose own gender
 * is neutral or unknown takes anything, neutral first. */
function genderRank(want: VoiceTraits['gender'], have: VoiceTraits['gender']): number | null {
  if (want === 'male' || want === 'female') {
    if (have === want) return 0;
    return have === 'neutral' ? 1 : null;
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
      // Still listed, maybe still working, but it can stop any day.
      (isRetiredVoiceId(v.id) ? 300 : 0) +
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
  /** 1 was a test build that took voices of unknown gender: picked afresh. */
  version: 2;
  /** Fingerprint of the key the picks belong to; another key starts over. */
  key: string;
  /** By character id. `saved` = the voice that was refused. */
  picks: Record<string, { saved: string; voice: string }>;
}

export function voiceKeyFingerprint(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 16);
}

/** Why the saved voice does not speak (see the header). */
export type StandInReason = 'plan' | 'retired' | 'missing';

/** `${fp}:${voiceId}` → a refused voice, and when it may be asked for again. */
const refused = new Map<string, { until: number; reason: StandInReason }>();
/** Key fingerprint → until when it counts as a free plan's: replacements are
 * library voices, so it is not asked for one. */
const freePlanUntil = new Map<string, number>();
/** What listing an account gave: its allowed voices, 'denied' (the key may not
 * read voices) or 'failed'. */
type Listing = AllowedVoice[] | 'denied' | 'failed';
const listed = new Map<string, { until: number; listing: Listing }>();
const listing = new Map<string, Promise<Listing>>();
/** `${fp}:${characterId}:${saved}` → lines in a row where every voice was
 * refused in unclear words: once may be the line's own fault. */
const strikes = new Map<string, { lines: number; keyDoubt: unknown; until: number }>();

/** The stored key was saved or removed: ask ElevenLabs afresh. The picks on
 * disk stay (they belong to a key fingerprint). */
export function forgetFreePlanRefusals(): void {
  refused.clear();
  freePlanUntil.clear();
  listed.clear();
  strikes.clear();
}

async function readStore(fp: string): Promise<StoreFile> {
  const empty: StoreFile = { version: 2, key: fp, picks: {} };
  try {
    const raw = JSON.parse(await readFile(paths.freePlanVoicesPath(), 'utf8')) as StoreFile;
    if (raw?.version !== 2 || raw.key !== fp || !raw.picks || typeof raw.picks !== 'object') return empty;
    const good = Object.entries(raw.picks).filter(([, p]) => typeof p?.saved === 'string' && typeof p.voice === 'string');
    return { ...empty, picks: Object.fromEntries(good) };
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
    console.warn(`[sei/voice] stand-in voice not remembered: ${(err as Error).message}`);
  });
}

/** One page of the account's voices. A dropped connection is asked once more,
 * on a connection of its own (voiceRetry.ts has the why); both tries share
 * the deadline. */
async function fetchPage(key: string, params: URLSearchParams): Promise<{ status: number; json: unknown }> {
  const signal = AbortSignal.timeout(LIST_TIMEOUT_MS);
  for (let retry = false; ; retry = true) {
    const dispatcher = retry ? freshDispatcher() : undefined;
    try {
      const res = await fetch(`${LIST_URL}?${params}`, {
        headers: { 'xi-api-key': key },
        signal,
        ...(dispatcher ? { dispatcher } : {}),
      } as RequestInit);
      return { status: res.status, json: res.ok ? await res.json() : null };
    } catch (err) {
      if (retry || signal.aborted) throw err;
    }
  }
}

/** Every allowed voice of the account. */
async function listAllowed(key: string): Promise<Listing> {
  const out: AllowedVoice[] = [];
  let token = '';
  for (let page = 0; page < LIST_MAX_PAGES; page += 1) {
    const params = new URLSearchParams({ page_size: '100' });
    if (token) params.set('next_page_token', token);
    try {
      const { status, json } = await fetchPage(key, params);
      if (json === null) {
        console.warn(`[sei/voice] own-key voice list: ${status}`);
        if (out.length) return out;
        // The key speaks (a wrong one is reported before this), so a refusal
        // here is about its permissions.
        return status === 401 || status === 403 ? 'denied' : 'failed';
      }
      const { has_more: more, next_page_token: next } = json as { has_more?: unknown; next_page_token?: unknown };
      out.push(...parseAllowedVoices(json));
      token = more === true && typeof next === 'string' ? next : '';
    } catch (err) {
      console.warn(`[sei/voice] own-key voice list failed: ${(err as Error).message}`);
      return out.length ? out : 'failed';
    }
    if (!token) break;
  }
  return out;
}

/** The account's list, asked once for all lines and companions that need it. */
async function accountVoices(key: string, fp: string): Promise<Listing> {
  const known = listed.get(fp);
  if (known && known.until > Date.now()) return known.listing;
  let pending = listing.get(fp);
  if (!pending) {
    pending = listAllowed(key)
      .then((l) => {
        listed.set(fp, { until: Date.now() + (l === 'failed' ? LIST_FAILED_TTL_MS : LIST_TTL_MS), listing: l });
        return l;
      })
      .finally(() => listing.delete(fp));
    listing.set(fp, pending);
  }
  return pending;
}

export interface StandInRequest {
  key: string;
  characterId: string;
  /** The companion's saved voice. */
  savedVoiceId: string;
  /** Gender of a saved voice that is not in Sei's pool. */
  gender?: string | null;
  /** The language the companion speaks. */
  language: string;
  /** Nobody waits for the line any more. */
  signal?: AbortSignal;
  /** A voice sample: what speaks is not kept as the companion's stand-in. */
  sample?: boolean;
}

/**
 * What an answer says about the voice that was asked for:
 *   'plan'    not on this ElevenLabs plan
 *   'voice'   the answer is about the voice (not found, expired, disabled)
 *   'unclear' a refusal that names neither the voice nor the account
 *   'account' ElevenLabs serves this account no voice at all
 *   null      not about the voice (key, credits, limits, network, server)
 */
export type VoiceVerdict = 'plan' | 'voice' | 'unclear' | 'account' | null;

/** Told to the renderer: why another voice speaks. `noticeId` is the same for
 * one companion, key and reason, and says nothing about them. */
export interface StandIn {
  reason: StandInReason;
  noticeId: string;
}

/** No voice of the account could speak the line. `standIn` is for a caller
 * that speaks it on-device instead. */
export class NoStandInError extends Error {
  constructor(message: string, readonly standIn: StandIn) {
    super(message);
  }
}

/** Shape only: which kind of voice stands in and how well it fits, or why none does. */
function report(props: Record<string, string | number | boolean>): void {
  void loadAnalytics()
    .then((a) => a.captureDiagnosticThrottled('voice_free_plan_stand_in', Object.values(props).join('|'), props, 10 * 60_000))
    .catch(() => {});
}

/**
 * Speak one line with the player's own key: the saved voice, or the one that
 * stands in for it (see the header). `attempt` sends one request;
 * `judge(err)` reads its failure; `onStandIn` runs once another voice has
 * spoken. When nothing can, NoStandInError with `errorFor(why)`.
 */
export async function withStandInVoice<T>(
  req: StandInRequest,
  attempt: (voiceId: string) => Promise<T>,
  hooks: {
    judge: (err: unknown) => VoiceVerdict;
    errorFor: (why: StandInReason | 'denied') => string;
    onStandIn: (standIn: StandIn) => void;
  },
): Promise<T> {
  const fp = voiceKeyFingerprint(req.key);
  const saved = req.savedVoiceId;
  const lineKey = `${fp}:${req.characterId}:${saved}`;
  const replacement = replacementVoiceId(saved);
  /** A 401 that names nothing: the key after all, if no voice speaks. */
  let keyDoubt: unknown = null;

  const knownRefused = (voiceId: string): StandInReason | null => {
    const r = refused.get(`${fp}:${voiceId}`);
    return r && r.until > Date.now() ? r.reason : null;
  };
  const reasonFor = (voiceId: string, verdict: VoiceVerdict): StandInReason =>
    isRetiredVoiceId(voiceId) ? 'retired' : verdict === 'plan' ? 'plan' : 'missing';
  /** Voices this line was refused, and how. */
  const no = new Map<string, VoiceVerdict>();
  const remember = (which: Array<[string, VoiceVerdict]>, ttl: number): void => {
    for (const [voiceId, verdict] of which) {
      refused.set(`${fp}:${voiceId}`, { until: Date.now() + ttl, reason: reasonFor(voiceId, verdict) });
      if (verdict === 'plan') freePlanUntil.set(fp, Math.max(freePlanUntil.get(fp) ?? 0, Date.now() + ttl));
    }
  };
  const clear = (): Array<[string, VoiceVerdict]> => [...no].filter(([, verdict]) => verdict !== 'unclear');
  const standIn = (why: StandInReason): StandIn => ({
    reason: why,
    noticeId: createHash('sha256').update(`${lineKey}:${why}`).digest('hex').slice(0, 16),
  });

  let reason = knownRefused(saved);
  /** How ElevenLabs worded the refusal (it does not document it). */
  let wording: Record<string, string | number> = {};
  if (!reason) {
    try {
      const out = await attempt(saved);
      strikes.delete(lineKey);
      return out;
    } catch (err) {
      const verdict = hooks.judge(err);
      if (verdict === 'account') throw new NoStandInError((err as Error).message, standIn('plan'));
      // Unclear words count only for a voice we know is being retired.
      if (!verdict || (verdict === 'unclear' && !replacement)) throw err;
      reason = reasonFor(saved, verdict);
      no.set(saved, verdict);
      const { httpStatus, upstreamCode } = err as { httpStatus?: number; upstreamCode?: string };
      if (verdict === 'unclear' && httpStatus === 401) keyDoubt = err;
      wording = { ...(httpStatus ? { http_status: httpStatus } : {}), ...(upstreamCode ? { upstream_code: upstreamCode } : {}) };
    }
  }
  const cutOff = (): void => {
    if (req.signal?.aborted) throw new Error(VOICE_INTERRUPTED);
  };

  const store = await readStore(fp);
  const own = store.picks[req.characterId];
  const kept = own?.saved === saved ? own.voice : null;
  const want = traitsOfSavedVoice(saved, req.gender);
  const onFreePlan = (): boolean => [...no.values()].includes('plan') || (freePlanUntil.get(fp) ?? 0) > Date.now();
  const usable = (voiceId: string): boolean => voiceId !== saved && !no.has(voiceId) && !knownRefused(voiceId);
  let why: 'denied' | 'list_failed' | 'no_voices' | 'no_match' | 'all_refused' = 'all_refused';

  for (let tries = 0; ; ) {
    cutOff();
    let voice: string | null = null;
    let row: AllowedVoice | null = null;
    if (replacement && usable(replacement) && !onFreePlan()) {
      voice = replacement;
    } else if (tries >= MAX_TRIES_PER_LINE) {
      break; // the next line goes on with the rest
    } else if (kept && usable(kept)) {
      voice = kept;
      tries += 1;
    } else {
      const account = await accountVoices(req.key, fp);
      cutOff();
      if (typeof account === 'string') {
        why = account === 'denied' ? 'denied' : 'list_failed';
        break;
      }
      const taken = new Set(Object.entries(store.picks).flatMap(([id, p]) => (id === req.characterId ? [] : [p.voice])));
      const fits = rankAllowedVoices(account, want, { characterId: req.characterId, language: req.language, taken });
      row = fits.find((v) => usable(v.id)) ?? null;
      if (!row) {
        why = !account.length ? 'no_voices' : !fits.length ? 'no_match' : 'all_refused';
        break;
      }
      voice = row.id;
      tries += 1;
    }
    try {
      const out = await attempt(voice);
      // The same line works with this voice: the ones before it were at fault.
      remember([...no], REFUSED_TTL_MS);
      strikes.delete(lineKey);
      if (voice !== kept && !req.sample) {
        const spoke = voice;
        await changeStore(fp, (s) => {
          s.picks[req.characterId] = { saved, voice: spoke };
        });
        report({
          reason,
          ...wording,
          ...(row
            ? {
                result: 'picked',
                category: row.category,
                same_gender: row.gender === want.gender,
                language_match: row.languages.includes(req.language),
              }
            : { result: 'replacement' }),
        });
      }
      hooks.onStandIn(standIn(reason));
      return out;
    } catch (err) {
      const verdict = hooks.judge(err);
      if (verdict === 'account') throw new NoStandInError((err as Error).message, standIn('plan'));
      // Credits, a limit, the key, the network: its own error.
      if (!verdict) {
        remember(clear(), UNPROVEN_TTL_MS);
        throw err;
      }
      no.set(voice, verdict);
      if (verdict === 'unclear' && (err as { httpStatus?: number }).httpStatus === 401) keyDoubt = err;
    }
  }
  const before = strikes.get(lineKey);
  if (!keyDoubt && before && before.until > Date.now()) keyDoubt = before.keyDoubt;
  // No voice spoke, so nothing is proven about any of them: a minute's rest at
  // most, and after unclear words only when a second line ends the same way.
  let lines = before?.lines ?? 0;
  if (clear().length < no.size) {
    lines += 1;
    strikes.set(lineKey, { lines, keyDoubt, until: Date.now() + UNPROVEN_TTL_MS });
  }
  remember(lines >= 2 ? [...no] : clear(), UNPROVEN_TTL_MS);
  if (keyDoubt) throw keyDoubt;
  report({ reason, result: why, ...wording });
  throw new NoStandInError(hooks.errorFor(why === 'denied' ? 'denied' : reason), standIn(reason));
}
