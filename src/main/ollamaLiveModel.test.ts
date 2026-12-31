import { describe, expect, it, vi } from 'vitest';
import type { UserConfig } from '../shared/characterSchema';
import { handOverOllamaModel, ollamaRunKey, type OllamaLiveSession } from './ollamaLiveModel';

const cfg = (provider: string, model = 'qwen3:4b'): UserConfig =>
  ({ provider, provider_config: { ollama: { model, base_url: 'http://localhost:11434' } } }) as unknown as UserConfig;
const session = (over: Partial<OllamaLiveSession> = {}) => {
  const post = vi.fn();
  return {
    post,
    s: { backendKind: 'local', llmProvider: 'ollama', ollamaRuns: ollamaRunKey({ provider: 'ollama', model: 'qwen3:14b', base_url: 'http://localhost:11434' }), port1: { postMessage: post }, ...over } as OllamaLiveSession,
  };
};

describe('another Ollama model picked during a game', () => {
  it('goes to the running game once', () => {
    const a = session();
    expect(handOverOllamaModel([a.s], cfg('ollama'))).toBe(1);
    expect(a.post).toHaveBeenCalledWith({
      type: 'backend-switch', apiKey: '', llm: expect.objectContaining({ provider: 'ollama', model: 'qwen3:4b', base_url: 'http://localhost:11434' }),
    });
    // Every other save of the settings comes through here too.
    expect(handOverOllamaModel([a.s], cfg('ollama'))).toBe(0);
    expect(a.post).toHaveBeenCalledTimes(1);
  });

  it('leaves every other session and provider alone', () => {
    const cloud = session({ backendKind: 'cloud-proxy', llmProvider: undefined, ollamaRuns: undefined });
    const own = session({ llmProvider: 'openai', ollamaRuns: undefined });
    const ollama = session();
    expect(handOverOllamaModel([cloud.s, own.s], cfg('ollama'))).toBe(0);
    expect(handOverOllamaModel([ollama.s, own.s], cfg('openai'))).toBe(0);
    for (const x of [cloud, own, ollama]) expect(x.post).not.toHaveBeenCalled();
  });
});
