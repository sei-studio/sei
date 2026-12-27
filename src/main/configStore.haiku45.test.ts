/**
 * Product call 261227: claude-haiku-4-5 was the setup default until 261008, so
 * people carry it without having picked it, and an own Anthropic key now talks
 * with the stored model. It moves to the default once per profile
 * (CONFIG_MIGRATIONS v2, the marker is schema_version); picked again after
 * that, it stays.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _setUserDataOverride, profileRootFor, setActiveScope } from './paths';
import { _resetConfigRecoveryForTests, loadConfig, saveConfigFromRenderer, updateConfig } from './configStore';
import { resolveLocalModel } from './llm';
import { buildLlmInitSection } from './llmInitSection';
import { DEFAULT_MODELS } from '../shared/llmCatalog';
import type { UserConfig } from '../shared/characterSchema';

const ANN = 'bbf5b66f-2f0f-4918-a953-a2cf66d5a586';
const BOB = 'e4511df2-fd20-470b-9131-f8f9968e1c01';
const OLD = 'claude-haiku-4-5';

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'sei-cfg-h45-'));
  _setUserDataOverride(tmp);
  _resetConfigRecoveryForTests();
});
afterEach(async () => {
  _setUserDataOverride(null);
  setActiveScope('local');
  _resetConfigRecoveryForTests();
  await rm(tmp, { recursive: true, force: true });
});

const file = (scope: string): string => path.join(profileRootFor(scope), 'config.json');
async function seed(scope: string, cfg: Record<string, unknown>): Promise<void> {
  await mkdir(profileRootFor(scope), { recursive: true });
  await writeFile(file(scope), JSON.stringify({ schema_version: 1, ...cfg }));
}
const disk = async (scope: string): Promise<Record<string, any>> => JSON.parse(await readFile(file(scope), 'utf8'));
/** What the model picker saves (MyKeysTab.tsx pickModel). */
async function pick(model: string): Promise<void> {
  const c = await loadConfig();
  await saveConfigFromRenderer({ ...c, provider_config: { ...c.provider_config, anthropic: { model } } } as UserConfig);
}

describe('a stored claude-haiku-4-5 moves to the default once', () => {
  it('chat and the game brains run the default from the first read', async () => {
    await seed('local', { provider: 'anthropic', provider_config: { anthropic: { model: OLD } } });
    const cfg = await loadConfig();
    expect(resolveLocalModel(cfg, 'anthropic')).toBe(DEFAULT_MODELS.anthropic);
    expect(buildLlmInitSection(cfg, 'sk-ant-x').model).toBe(DEFAULT_MODELS.anthropic);
  });

  it('is saved with the next write, and what else the entry holds stays', async () => {
    await seed('local', { provider_config: { anthropic: { model: OLD, base_url: 'https://x.test' } } });
    await updateConfig((c) => ({ ...c, preferred_name: 'Ana' }));
    const d = await disk('local');
    expect(d.provider_config.anthropic).toEqual({ base_url: 'https://x.test' });
    expect(d.schema_version).toBe(2);
  });

  it('picked again afterwards, it stays, also after more starts and writes', async () => {
    await seed('local', { provider: 'anthropic', provider_config: { anthropic: { model: OLD } } });
    await pick(OLD); // the very first write of this version
    for (let start = 0; start < 3; start++) {
      _resetConfigRecoveryForTests();
      expect(resolveLocalModel(await loadConfig(), 'anthropic')).toBe(OLD);
      await updateConfig((c) => ({ ...c, preferred_name: `Ana ${start}` }));
    }
  });

  it('a new player who picks it in setup keeps it', async () => {
    await pick(OLD);
    expect(resolveLocalModel(await loadConfig(), 'anthropic')).toBe(OLD);
  });

  it('each profile on its own, across account switches', async () => {
    for (const s of ['local', ANN, BOB]) await seed(s, { provider: 'anthropic', provider_config: { anthropic: { model: OLD } } });
    setActiveScope(ANN);
    await pick(OLD); // Ann wants it
    setActiveScope(BOB);
    expect(resolveLocalModel(await loadConfig(), 'anthropic')).toBe(DEFAULT_MODELS.anthropic);
    await updateConfig((c) => ({ ...c, preferred_name: 'Bob' }));
    setActiveScope('local');
    expect(resolveLocalModel(await loadConfig(), 'anthropic')).toBe(DEFAULT_MODELS.anthropic);
    setActiveScope(ANN);
    expect(resolveLocalModel(await loadConfig(), 'anthropic')).toBe(OLD);
    expect((await disk('local')).schema_version).toBe(1); // nobody wrote there yet, still due
  });

  it('touches no other model and no other provider', async () => {
    const pc = {
      openrouter: { model: 'anthropic/claude-haiku-4-5' },
      openai: { model: OLD, base_url: 'https://my.proxy' }, // an OpenAI-shaped proxy may serve that name
      gemini: { model: 'gemini-3-flash' },
    };
    // The dated id was never a default: only the live model list offers it.
    for (const model of ['claude-haiku-4-5-20251001', 'claude-sonnet-5-6', 'claude-opus-4-8']) {
      await seed('local', { provider: 'openai', provider_config: { ...pc, anthropic: { model } } });
      expect((await loadConfig()).provider_config).toEqual({ ...pc, anthropic: { model } });
    }
    await seed('local', { provider: 'openrouter', provider_config: pc });
    const cfg = await loadConfig();
    expect(cfg.provider_config).toEqual(pc);
    expect(cfg.provider).toBe('openrouter');
  });

  it('a config with nothing or junk in that place is left alone', async () => {
    for (const provider_config of [undefined, {}, { anthropic: {} }, { anthropic: null }, { anthropic: OLD }, 'x']) {
      await seed('local', { preferred_name: 'Ana', provider_config });
      expect((await loadConfig()).preferred_name).toBe('Ana');
    }
  });
});
