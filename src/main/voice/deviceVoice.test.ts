import { describe, expect, it, vi } from 'vitest';
import {
  DEVICE_VOICE_RETRY_MS,
  createDeviceVoice,
  deviceVoiceNeed,
  engineAfterElevenKeySaved,
  fastPackFor,
  packDownloadErrorClass,
  type DeviceVoiceDeps,
  type DeviceVoiceSetup,
} from './deviceVoice';
import type { SpeechPackId } from '../speech/packs';

const chatgptNoKey: DeviceVoiceSetup = {
  backend: 'local',
  ttsEngine: undefined,
  localModel: 'fast',
  language: 'en',
  elevenKey: false,
  fishKey: false,
};

describe('deviceVoiceNeed', () => {
  it('a cloud setup never needs it (Sei voices or nothing, never a download here)', () => {
    expect(deviceVoiceNeed({ ...chatgptNoKey, backend: 'cloud-proxy' }, [])).toEqual({
      needed: false,
      reason: 'cloud',
      engineDefault: false,
    });
    expect(deviceVoiceNeed({ ...chatgptNoKey, backend: null }, []).needed).toBe(false);
  });

  it('ChatGPT plan, no key, no pack: the language Fast pack, and the engine defaults to local', () => {
    expect(deviceVoiceNeed(chatgptNoKey, [])).toEqual({ needed: true, packId: 'tts-en', engineDefault: true });
    expect(deviceVoiceNeed({ ...chatgptNoKey, language: 'zh' }, [])).toEqual({
      needed: true,
      packId: 'tts-zh',
      engineDefault: true,
    });
  });

  it('an ElevenLabs key speaks: nothing to download, engine left alone', () => {
    expect(deviceVoiceNeed({ ...chatgptNoKey, elevenKey: true }, [])).toEqual({
      needed: false,
      reason: 'own_key',
      engineDefault: false,
    });
    expect(deviceVoiceNeed({ ...chatgptNoKey, ttsEngine: 'elevenlabs', elevenKey: true }, []).needed).toBe(false);
  });

  it('a Fast pack on disk is ready (tts.ts falls back to it); a never-chosen engine still defaults', () => {
    expect(deviceVoiceNeed(chatgptNoKey, ['tts-zh'])).toEqual({ needed: false, reason: 'ready', engineDefault: true });
    expect(deviceVoiceNeed({ ...chatgptNoKey, ttsEngine: 'elevenlabs' }, ['tts-en'])).toEqual({
      needed: false,
      reason: 'ready',
      engineDefault: false,
    });
  });

  it('Kokoro alone does not cover the key-less fallback (it speaks with Fast packs only)', () => {
    expect(deviceVoiceNeed(chatgptNoKey, ['tts-kokoro'])).toMatchObject({ needed: true, packId: 'tts-en' });
  });

  it("an explicit ElevenLabs or 'sei' pick without a key still gets the device voice, engine untouched", () => {
    expect(deviceVoiceNeed({ ...chatgptNoKey, ttsEngine: 'elevenlabs' }, [])).toEqual({
      needed: true,
      packId: 'tts-en',
      engineDefault: false,
    });
    expect(deviceVoiceNeed({ ...chatgptNoKey, ttsEngine: 'sei' }, [])).toMatchObject({ needed: true, engineDefault: false });
  });

  it("the 'local' engine: Fish with a key, Kokoro with its pack, or any Fast pack is enough", () => {
    const local = { ...chatgptNoKey, ttsEngine: 'local' as const };
    expect(deviceVoiceNeed({ ...local, localModel: 'fish', fishKey: true }, [])).toMatchObject({ reason: 'own_key' });
    expect(deviceVoiceNeed({ ...local, localModel: 'kokoro' }, ['tts-kokoro'])).toMatchObject({ reason: 'ready' });
    expect(deviceVoiceNeed(local, ['tts-en'])).toMatchObject({ reason: 'ready' });
    expect(deviceVoiceNeed(local, [])).toEqual({ needed: true, packId: 'tts-en', engineDefault: false });
    // Fish without its key: synthesis falls back to the Fast pack.
    expect(deviceVoiceNeed({ ...local, localModel: 'fish' }, [])).toMatchObject({ needed: true });
  });

  it('fastPackFor: only English and Chinese have a Fast voice', () => {
    expect(fastPackFor('zh')).toBe('tts-zh');
    expect(fastPackFor('en')).toBe('tts-en');
    for (const lang of ['ja', 'ko', 'fr', 'es', 'ru', 'pt-BR', 'it']) expect(fastPackFor(lang)).toBeNull();
  });

  it('a language no Fast voice speaks: no download, no engine default, an honest reason', () => {
    const unsupported = { needed: false, reason: 'unsupported_language', engineDefault: false };
    for (const language of ['ja', 'ru', 'es', 'pt-BR', 'it', 'ko', 'fr']) {
      expect(deviceVoiceNeed({ ...chatgptNoKey, language }, [])).toEqual(unsupported);
      expect(deviceVoiceNeed({ ...chatgptNoKey, language, ttsEngine: 'local' }, [])).toEqual(unsupported);
      expect(deviceVoiceNeed({ ...chatgptNoKey, language, ttsEngine: 'elevenlabs' }, [])).toEqual(unsupported);
    }
    // An ElevenLabs key or the cloud still win; a Fast pack already on disk
    // keeps speaking as before but never becomes the default.
    expect(deviceVoiceNeed({ ...chatgptNoKey, language: 'ja', elevenKey: true }, [])).toMatchObject({ reason: 'own_key' });
    expect(deviceVoiceNeed({ ...chatgptNoKey, language: 'ja', backend: 'cloud-proxy' }, [])).toMatchObject({
      reason: 'cloud',
    });
    expect(deviceVoiceNeed({ ...chatgptNoKey, language: 'ja' }, ['tts-en'])).toEqual({
      needed: false,
      reason: 'ready',
      engineDefault: false,
    });
    expect(deviceVoiceNeed({ ...chatgptNoKey, language: 'ja', ttsEngine: 'local' }, ['tts-en'])).toMatchObject({
      reason: 'ready',
    });
  });
});

describe('engineAfterElevenKeySaved', () => {
  it("a key saved over the on-device default (tts_engine_auto) switches to ElevenLabs and drops the mark", () => {
    expect(engineAfterElevenKeySaved({ tts_engine: 'local', tts_engine_auto: true, chat_language: 'en' })).toEqual({
      tts_engine: 'elevenlabs',
      chat_language: 'en',
    });
  });

  it('an engine the player picked is left alone', () => {
    for (const c of [
      { tts_engine: 'local' },
      { tts_engine: 'local', tts_engine_auto: false },
      { tts_engine: 'elevenlabs' },
      { tts_engine: 'sei', tts_engine_auto: true },
      {},
    ]) {
      expect(engineAfterElevenKeySaved(c)).toBe(c);
    }
  });
});

describe('packDownloadErrorClass', () => {
  it('classes packStore failures by shape', () => {
    expect(packDownloadErrorClass(new Error('HTTP 404 from dl.sei.gg'))).toBe('http_4xx');
    expect(packDownloadErrorClass(new Error('SPEECH_DOWNLOAD_FAILED: HTTP 503 from github.com'))).toBe('http_5xx');
    expect(packDownloadErrorClass(new Error('size mismatch: got 1 of 2'))).toBe('size_mismatch');
    expect(packDownloadErrorClass(new Error('bzip2: bad block header'))).toBe('corrupt');
    expect(packDownloadErrorClass(Object.assign(new Error('write failed'), { code: 'ENOSPC' }))).toBe('disk_full');
    expect(packDownloadErrorClass(new Error('EACCES: permission denied'))).toBe('disk_permission');
    expect(packDownloadErrorClass(new Error('This operation was aborted'))).toBe('stall');
    expect(packDownloadErrorClass(new Error('fetch failed'))).toBe('network');
    expect(packDownloadErrorClass(new Error('something else'))).toBe('other');
  });
});

function harness(over: Partial<DeviceVoiceSetup> = {}, ready: SpeechPackId[] = []) {
  let clock = 1_000;
  const setup = { ...chatgptNoKey, ...over };
  const packs = [...ready];
  let finish: (() => void) | null = null;
  let fail: ((err: Error) => void) | null = null;
  const live: Partial<Record<SpeechPackId, { state: 'absent' | 'downloading' | 'ready'; pct?: number }>> = {};
  const deps: DeviceVoiceDeps = {
    readSetup: vi.fn(async ({ assumeLocal }) => ({ ...setup, backend: assumeLocal ? 'local' : setup.backend })),
    readyPacks: vi.fn(async () => [...packs]),
    packState: (id) => live[id] ?? null,
    packBytes: () => 82_038_311,
    download: vi.fn(
      (id: SpeechPackId) =>
        new Promise<void>((resolve, reject) => {
          finish = () => {
            packs.push(id);
            resolve();
          };
          fail = reject;
        }),
    ),
    setEngineDefault: vi.fn(async () => {
      setup.ttsEngine = 'local';
    }),
    capture: vi.fn(),
    now: () => clock,
  };
  return {
    deps,
    dv: createDeviceVoice(deps),
    live,
    advance: (ms: number) => {
      clock += ms;
    },
    finish: () => finish?.(),
    fail: (err: Error) => fail?.(err),
    setup,
  };
}

const flush = () => new Promise((r) => setImmediate(r));

describe('createDeviceVoice', () => {
  it('status only reads: nothing starts, and assumeLocal answers for the switch confirm', async () => {
    const h = harness({ backend: 'cloud-proxy' });
    expect(await h.dv.status()).toEqual({ state: 'not_needed', reason: 'cloud' });
    expect(await h.dv.status({ assumeLocal: true })).toEqual({ state: 'needed', packId: 'tts-en', bytes: 82_038_311 });
    expect(h.deps.download).not.toHaveBeenCalled();
    expect(h.deps.setEngineDefault).not.toHaveBeenCalled();
  });

  it('ensure starts the download once, sets the engine default, and reports started -> completed', async () => {
    const h = harness();
    const first = await h.dv.ensure('switch');
    expect(first).toEqual({ state: 'downloading', packId: 'tts-en', bytes: 82_038_311, pct: 0, started: true });
    expect(h.deps.setEngineDefault).toHaveBeenCalledTimes(1);
    // A second ask (the call starting) joins it.
    const second = await h.dv.ensure('call');
    expect(second).toMatchObject({ state: 'downloading', started: false });
    expect(h.deps.download).toHaveBeenCalledTimes(1);
    expect(h.deps.capture).toHaveBeenCalledWith('device_voice_setup', {
      stage: 'started',
      trigger: 'switch',
      pack: 'tts-en',
      size_mb: 78,
      attempt: 1,
    });
    h.advance(29_000);
    h.finish();
    await flush();
    expect(h.deps.capture).toHaveBeenLastCalledWith('device_voice_setup', {
      stage: 'completed',
      trigger: 'switch',
      pack: 'tts-en',
      size_mb: 78,
      attempt: 1,
      ms: 29_000,
    });
    expect(await h.dv.ensure('call')).toEqual({ state: 'not_needed', reason: 'ready' });
    expect(h.deps.download).toHaveBeenCalledTimes(1);
  });

  it('a failure is classed and reported, held for the retry window, then retried', async () => {
    const h = harness();
    await h.dv.ensure('call');
    h.advance(5_000);
    h.fail(new Error('HTTP 503 from dl.sei.gg'));
    await flush();
    expect(h.deps.capture).toHaveBeenLastCalledWith(
      'device_voice_setup',
      expect.objectContaining({ stage: 'failed', error_class: 'http_5xx', ms: 5_000, trigger: 'call' }),
    );
    expect(await h.dv.ensure('read_aloud')).toEqual({
      state: 'failed',
      packId: 'tts-en',
      bytes: 82_038_311,
      errorClass: 'http_5xx',
    });
    expect(h.deps.download).toHaveBeenCalledTimes(1);
    h.advance(DEVICE_VOICE_RETRY_MS);
    expect(await h.dv.ensure('read_aloud')).toMatchObject({ state: 'downloading', started: true });
    expect(h.deps.download).toHaveBeenCalledTimes(2);
    expect(h.deps.capture).toHaveBeenLastCalledWith('device_voice_setup', expect.objectContaining({ attempt: 2 }));
  });

  it('a download Playtime already started counts as running (no second start)', async () => {
    const h = harness();
    h.live['tts-en'] = { state: 'downloading', pct: 40 };
    expect(await h.dv.ensure('call')).toEqual({
      state: 'downloading',
      packId: 'tts-en',
      bytes: 82_038_311,
      pct: 40,
      started: false,
    });
    expect(h.deps.download).not.toHaveBeenCalled();
  });

  it('unsupported language: nothing starts, no engine change, no analytics', async () => {
    const h = harness({ language: 'ja' });
    expect(await h.dv.ensure('call')).toEqual({ state: 'not_needed', reason: 'unsupported_language' });
    expect(await h.dv.status({ assumeLocal: true })).toEqual({ state: 'not_needed', reason: 'unsupported_language' });
    expect(h.deps.download).not.toHaveBeenCalled();
    expect(h.deps.setEngineDefault).not.toHaveBeenCalled();
    expect(h.deps.capture).not.toHaveBeenCalled();
  });

  it("the companion's id reaches readSetup (her spoken language decides)", async () => {
    const h = harness();
    await h.dv.ensure('read_aloud', { characterId: 'sui' });
    await h.dv.status({ characterId: 'lyra' });
    expect(h.deps.readSetup).toHaveBeenCalledWith({ assumeLocal: false, characterId: 'sui' });
    expect(h.deps.readSetup).toHaveBeenCalledWith({ assumeLocal: false, characterId: 'lyra' });
  });

  it('own key or cloud: no download and no engine change', async () => {
    const keyed = harness({ elevenKey: true });
    expect(await keyed.dv.ensure('call')).toEqual({ state: 'not_needed', reason: 'own_key' });
    const cloud = harness({ backend: 'cloud-proxy' });
    expect(await cloud.dv.ensure('call')).toEqual({ state: 'not_needed', reason: 'cloud' });
    for (const h of [keyed, cloud]) {
      expect(h.deps.download).not.toHaveBeenCalled();
      expect(h.deps.setEngineDefault).not.toHaveBeenCalled();
      expect(h.deps.capture).not.toHaveBeenCalled();
    }
  });
});
