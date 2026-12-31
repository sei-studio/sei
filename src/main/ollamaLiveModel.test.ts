import { describe, expect, it, vi } from 'vitest';
import type { UserConfig } from '../shared/characterSchema';
import { handOverOllamaModel, ollamaRunKey, type OllamaLiveSession } from './ollamaLiveModel';

const URL = 'http://localhost:11434';
const cfg = (provider: string, model = 'qwen3:4b'): UserConfig =>
  ({ provider, provider_config: { ollama: { model, base_url: URL } } }) as unknown as UserConfig;
const runs = (model: string) => ollamaRunKey({ provider: 'ollama', model, base_url: URL });
const session = (over: Partial<OllamaLiveSession> = {}) => {
  const post = vi.fn();
  return { post, s: { backendKind: 'local', llmProvider: 'ollama', ollamaRuns: runs('qwen3:14b'), port1: { postMessage: post }, ...over } as OllamaLiveSession };
};
const hand = (list: OllamaLiveSession[], c: UserConfig | (() => UserConfig), check = vi.fn(async () => null as never)) =>
  handOverOllamaModel({ sessions: () => list, loadConfig: async () => (typeof c === 'function' ? c() : c), check });

describe('another Ollama model picked during a game', () => {
  it('goes to the running game once', async () => {
    const a = session();
    expect(await hand([a.s], cfg('ollama'))).toBeNull();
    expect(a.post).toHaveBeenCalledWith({
      type: 'backend-switch', apiKey: '', llm: expect.objectContaining({ provider: 'ollama', model: 'qwen3:4b', base_url: URL }),
    });
    // Every other save of the settings comes through here too.
    const check = vi.fn(async () => null as never);
    await hand([a.s], cfg('ollama'), check);
    expect(a.post).toHaveBeenCalledTimes(1);
    expect(check).not.toHaveBeenCalled();
  });

  it.each(['OLLAMA_MODEL_NO_TOOLS', 'OLLAMA_MODEL_MISSING', 'OLLAMA_NOT_RUNNING'])('%s: the game keeps its model, and it can be picked again', async (error) => {
    const a = session();
    expect(await hand([a.s], cfg('ollama', 'gemma3:4b'), vi.fn(async () => ({ error }) as never))).toBe(error);
    expect(a.post).not.toHaveBeenCalled();
    expect(a.s.ollamaRuns).toBe(runs('qwen3:14b'));
    await hand([a.s], cfg('ollama', 'gemma3:4b'));
    expect(a.post).toHaveBeenCalledTimes(1);
  });

  it('another pick while the first is checked: only the last one goes in', async () => {
    const a = session();
    let model = 'gemma3:4b';
    const check = vi.fn(async () => { model = 'qwen3:4b'; return { error: 'OLLAMA_MODEL_NO_TOOLS' } as never; });
    expect(await hand([a.s], () => cfg('ollama', model), check)).toBeNull();
    expect(a.post).not.toHaveBeenCalled();
    await hand([a.s], () => cfg('ollama', model));
    expect(a.s.ollamaRuns).toBe(runs('qwen3:4b'));
  });

  it('leaves every other session and provider alone', async () => {
    const cloud = session({ backendKind: 'cloud-proxy', llmProvider: undefined, ollamaRuns: undefined });
    const own = session({ llmProvider: 'openai', ollamaRuns: undefined });
    const ollama = session();
    const check = vi.fn(async () => null as never);
    await hand([cloud.s, own.s], cfg('ollama'), check);
    await hand([ollama.s, own.s], cfg('openai'), check);
    for (const x of [cloud, own, ollama]) expect(x.post).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  });
});
