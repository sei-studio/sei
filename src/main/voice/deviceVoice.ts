/**
 * The free on-device voice for off-cloud users (261221, T753). Contract and
 * rationale: shared/deviceVoice.ts.
 *
 * A local-backend user with no ElevenLabs key (and no Fish key behind a Fish
 * pick) speaks only through an on-device voice pack. When none is on disk,
 * `ensureDeviceVoice` starts the language's Fast pack download (tts-en, or
 * tts-zh for a Chinese speaker), the same download Playtime offers. Nothing
 * else changes in synthesis: tts.ts already speaks an unconfigured route with
 * any installed pack (tryLocalFallbackClip) and a 'local' engine with the
 * Fast packs. A key-less user who never chose a voice source is also moved to
 * `tts_engine: 'local'`, so Playtime shows "On this device" with the download
 * instead of an empty ElevenLabs key row.
 *
 * Never Sei's cloud voices: a cloud backend is 'not_needed' here and every
 * route this module reasons about is on the device or the user's own key.
 *
 * Analytics `device_voice_setup` (shape only): stage started / completed /
 * failed, trigger, pack, size_mb, ms (completed/failed), error_class (failed),
 * attempt (this run). The renderer sends stage 'offered' for the switch
 * confirm line.
 */
import { SPEECH_PACKS, type SpeechPackId } from '../speech/packs';
import type { LocalTtsModel } from '../../shared/ttsEngine';
import type { DeviceVoiceNotNeeded, DeviceVoiceStatus, DeviceVoiceTrigger } from '../../shared/deviceVoice';

/** What the need decision reads. */
export interface DeviceVoiceSetup {
  backend: 'local' | 'cloud-proxy' | null;
  /** UserConfig.tts_engine as stored (undefined = never chosen). */
  ttsEngine: 'elevenlabs' | 'local' | 'sei' | undefined;
  localModel: LocalTtsModel;
  /** The player's language (userChatLanguage). */
  language: string;
  /** An ElevenLabs key resolves (stored key, or the dev env key). */
  elevenKey: boolean;
  /** A Fish Audio key is stored. */
  fishKey: boolean;
}

export type DeviceVoiceNeed =
  | { needed: false; reason: DeviceVoiceNotNeeded; engineDefault: boolean }
  | { needed: true; packId: SpeechPackId; engineDefault: boolean };

/** The Fast pack that fits a language (speech/localVoice.ts localVoiceFor). */
export function fastPackFor(language: string): SpeechPackId {
  return language === 'zh' ? 'tts-zh' : 'tts-en';
}

const FAST_PACKS: readonly SpeechPackId[] = ['tts-en', 'tts-zh'];

/**
 * Pure: does this setup need an on-device pack downloaded, and should the
 * engine default to 'local'? `readyPacks` = the TTS packs on disk.
 *
 *   backend | engine          | key        | packs | result
 *   cloud   | any             | any        | any   | not_needed cloud
 *   local   | local (fish)    | fish key   | any   | not_needed own_key
 *   local   | local           | -          | Fast  | not_needed ready
 *   local   | local           | -          | none  | needed (Fast for language)
 *   local   | elevenlabs/sei/- | ElevenLabs | any  | not_needed own_key
 *   local   | elevenlabs/sei/- | none      | Fast  | not_needed ready (tts.ts falls back)
 *   local   | elevenlabs/sei/- | none      | none  | needed
 *
 * Kokoro alone does not count as ready on the unconfigured route (the
 * fallback speaks with Fast packs only), nor for a Fast pick. A Kokoro pick
 * with its pack on disk is ready. engineDefault: key-less and never chosen.
 */
export function deviceVoiceNeed(setup: DeviceVoiceSetup, readyPacks: readonly SpeechPackId[]): DeviceVoiceNeed {
  if (setup.backend !== 'local') return { needed: false, reason: 'cloud', engineDefault: false };
  const fastReady = readyPacks.some((p) => FAST_PACKS.includes(p));
  const pack = fastPackFor(setup.language);
  if (setup.ttsEngine === 'local') {
    if (setup.localModel === 'fish' && setup.fishKey) return { needed: false, reason: 'own_key', engineDefault: false };
    if (fastReady || (setup.localModel === 'kokoro' && readyPacks.includes('tts-kokoro'))) {
      return { needed: false, reason: 'ready', engineDefault: false };
    }
    return { needed: true, packId: pack, engineDefault: false };
  }
  // 'sei' reads as the ElevenLabs engine while Sei voices for ChatGPT are off
  // (shared/ttsEngine.ts seiVoicesActive), so it is handled the same way.
  if (setup.elevenKey) return { needed: false, reason: 'own_key', engineDefault: false };
  const engineDefault = setup.ttsEngine === undefined;
  if (fastReady) return { needed: false, reason: 'ready', engineDefault };
  return { needed: true, packId: pack, engineDefault };
}

/** Shape-only class of a failed pack download (packStore.ts messages). */
export function packDownloadErrorClass(err: unknown): string {
  const msg = String((err as Error)?.message ?? err ?? '');
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOSPC' || /ENOSPC/.test(msg)) return 'disk_full';
  if (code === 'EACCES' || code === 'EPERM' || /EACCES|EPERM/.test(msg)) return 'disk_permission';
  const status = /HTTP (\d{3})/.exec(msg)?.[1];
  if (status) return Number(status) >= 500 ? 'http_5xx' : 'http_4xx';
  if (/size mismatch|oversize/.test(msg)) return 'size_mismatch';
  if (/bzip2|SPEECH_EXTRACT_FAILED|ENOENT/.test(msg)) return 'corrupt';
  if (/abort/i.test(msg)) return 'stall';
  if (/fetch failed|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network/i.test(msg)) return 'network';
  return 'other';
}

export interface DeviceVoiceDeps {
  readSetup(opts: { assumeLocal: boolean }): Promise<DeviceVoiceSetup>;
  /** TTS packs on disk. */
  readyPacks(): Promise<SpeechPackId[]>;
  /** Live pack state (a download Playtime started counts). */
  packState(id: SpeechPackId): { state: 'absent' | 'downloading' | 'ready'; pct?: number } | null;
  packBytes(id: SpeechPackId): number;
  download(id: SpeechPackId): Promise<void>;
  /** Set tts_engine 'local' when it is still unset. */
  setEngineDefault(): Promise<void>;
  capture(event: string, props: Record<string, unknown>): void;
  now(): number;
}

/** A failed download is retried by the next request after this long. */
export const DEVICE_VOICE_RETRY_MS = 60_000;

export interface DeviceVoice {
  /** The current answer without starting anything. `assumeLocal`: as if the
   * backend were already local (the switch confirm, before the switch). */
  status(opts?: { assumeLocal?: boolean }): Promise<DeviceVoiceStatus>;
  /** Start the download when one is needed (single-flight per pack). */
  ensure(trigger: DeviceVoiceTrigger): Promise<DeviceVoiceStatus>;
}

export function createDeviceVoice(deps: DeviceVoiceDeps): DeviceVoice {
  const failures = new Map<SpeechPackId, { at: number; errorClass: string }>();
  const jobs = new Map<SpeechPackId, Promise<void>>();
  let attempts = 0;

  const decide = async (assumeLocal: boolean): Promise<DeviceVoiceNeed> =>
    deviceVoiceNeed(await deps.readSetup({ assumeLocal }), await deps.readyPacks());

  const current = (packId: SpeechPackId): DeviceVoiceStatus | null => {
    const bytes = deps.packBytes(packId);
    const live = deps.packState(packId);
    if (jobs.has(packId) || live?.state === 'downloading') {
      return { state: 'downloading', packId, bytes, pct: live?.pct ?? 0, started: false };
    }
    const failed = failures.get(packId);
    if (failed && deps.now() - failed.at < DEVICE_VOICE_RETRY_MS) {
      return { state: 'failed', packId, bytes, errorClass: failed.errorClass };
    }
    return null;
  };

  return {
    async status(opts = {}) {
      const need = await decide(opts.assumeLocal === true);
      if (!need.needed) return { state: 'not_needed', reason: need.reason };
      return current(need.packId) ?? { state: 'needed', packId: need.packId, bytes: deps.packBytes(need.packId) };
    },

    async ensure(trigger) {
      const need = await decide(false);
      if (need.engineDefault) await deps.setEngineDefault().catch(() => {});
      if (!need.needed) return { state: 'not_needed', reason: need.reason };
      const { packId } = need;
      const known = current(packId);
      if (known) return known;
      const bytes = deps.packBytes(packId);
      attempts += 1;
      const base = { trigger, pack: packId, size_mb: Math.round(bytes / (1024 * 1024)), attempt: attempts };
      const startedAt = deps.now();
      deps.capture('device_voice_setup', { stage: 'started', ...base });
      const job = deps
        .download(packId)
        .then(
          () => {
            failures.delete(packId);
            deps.capture('device_voice_setup', { stage: 'completed', ...base, ms: deps.now() - startedAt });
          },
          (err: unknown) => {
            const errorClass = packDownloadErrorClass(err);
            failures.set(packId, { at: deps.now(), errorClass });
            console.warn(`[sei/voice] on-device voice download failed (${errorClass}): ${(err as Error)?.message ?? err}`);
            deps.capture('device_voice_setup', {
              stage: 'failed',
              ...base,
              ms: deps.now() - startedAt,
              error_class: errorClass,
            });
          },
        )
        .finally(() => jobs.delete(packId));
      jobs.set(packId, job);
      return { state: 'downloading', packId, bytes, pct: 0, started: true };
    },
  };
}

let singleton: DeviceVoice | null = null;

/** The app's instance, wired to the real stores (lazy imports keep tests and
 * the boot graph free of the speech stack). */
export function deviceVoice(): DeviceVoice {
  singleton ??= createDeviceVoice({
    async readSetup({ assumeLocal }) {
      const { loadConfig } = await import('../configStore');
      const { getAiBackendKind } = await import('../apiKeyStore');
      const { hasElevenLabsKey } = await import('./elevenLabsKeyStore');
      const { hasFishKey } = await import('./fishKeyStore');
      const { localTtsModel } = await import('../../shared/ttsEngine');
      const { userChatLanguage } = await import('../../shared/chatLanguage');
      const cfg = await loadConfig().catch(() => null);
      const backend = assumeLocal ? 'local' : await getAiBackendKind().catch(() => null);
      return {
        backend,
        ttsEngine: cfg?.tts_engine,
        localModel: localTtsModel(cfg),
        language: cfg ? userChatLanguage(cfg) : 'en',
        elevenKey: !!process.env.SEI_TTS_DEV_KEY || (await hasElevenLabsKey().catch(() => false)),
        fishKey: await hasFishKey().catch(() => false),
      };
    },
    async readyPacks() {
      const speech = await import('../speech');
      const ready: SpeechPackId[] = [];
      for (const id of speech.SPEECH_PACK_IDS) {
        if (id.startsWith('tts-') && (await speech.packReady(id))) ready.push(id);
      }
      return ready;
    },
    packState: (id) => livePackStates?.[id] ?? null,
    packBytes: (id) => SPEECH_PACKS[id].archiveBytes,
    async download(id) {
      const { downloadPack } = await import('../speech');
      await downloadPack(id);
    },
    async setEngineDefault() {
      const { updateConfig } = await import('../configStore');
      await updateConfig((c) => (c.tts_engine === undefined ? { ...c, tts_engine: 'local' } : c));
    },
    capture(event, props) {
      void import('../lazyAnalytics')
        .then(({ loadAnalytics }) => loadAnalytics())
        .then((a) => a.capture(event, props))
        .catch(() => {});
    },
    now: () => Date.now(),
  });
  return singleton;
}

let livePackStates: Record<SpeechPackId, { state: 'absent' | 'downloading' | 'ready'; pct?: number }> | null = null;

/** Called by the IPC layer before ensure/status: follows live pack states, so
 * a download Playtime started counts as in progress. */
export async function wireDeviceVoicePacks(): Promise<void> {
  if (livePackStates) return;
  const speech = await import('../speech');
  livePackStates = await speech.packStatus();
  speech.onPackStates((s) => {
    livePackStates = s;
  });
}

export function _resetDeviceVoiceForTests(): void {
  singleton = null;
  livePackStates = null;
}
