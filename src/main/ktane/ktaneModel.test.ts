/**
 * How each provider is asked during a bomb turn (261227): thinking where the
 * app can turn it on, room for it, and an honest "this model does not".
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_MODELS } from '../../shared/llmCatalog';
import { ktaneCallShape } from './ktaneModel';

const thinks = (kind: string, model: string): boolean => ktaneCallShape({ kind, model }).thinks;

describe('ktaneCallShape', () => {
  it('Anthropic thinks (adaptive), with room for it', () => {
    expect(ktaneCallShape({ kind: 'anthropic', model: 'claude-haiku-5-5' })).toMatchObject({ maxTokens: 3000, anthropicExtra: { thinking: { type: 'adaptive' } }, thinks: true });
  });

  it('OpenAI reasoning models are asked to reason; the others only get a longer reply', () => {
    expect(ktaneCallShape({ kind: 'openai', model: 'gpt-5-mini' })).toMatchObject({ maxTokens: 800, reason: true, thinks: true });
    expect(ktaneCallShape({ kind: 'openai', model: 'gpt-4.1' })).toEqual(expect.objectContaining({ maxTokens: 800, thinks: false }));
    expect(ktaneCallShape({ kind: 'openai', model: 'gpt-4.1' }).reason).toBeUndefined();
  });

  it('a model that reasons by itself gets room for it, since the reasoning counts as output', () => {
    for (const [kind, model] of [['gemini', 'gemini-3.5-flash'], ['gemini', 'gemini-3.5-flash-lite'], ['grok', 'grok-4'], ['openrouter', 'openai/gpt-5-mini'], ['openrouter', 'deepseek/deepseek-r1'], ['together', 'Qwen/Qwen3-235B-A22B-Thinking']]) {
      expect(ktaneCallShape({ kind, model }).maxTokens, `${kind} ${model}`).toBe(3000);
    }
  });

  it('a Claude model picked for an own key thinks only where thinking cannot be turned off', () => {
    for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6']) expect(ktaneCallShape({ kind: 'anthropic', model }), model).toMatchObject({ maxTokens: 3000, thinks: true });
    for (const model of ['claude-haiku-4-5', 'claude-sonnet-4-6', 'claude-sonnet-5', 'claude-sonnet-5-5']) {
      const shape = ktaneCallShape({ kind: 'anthropic', model });
      expect(shape, model).toMatchObject({ maxTokens: 800, thinks: false });
      expect(shape.anthropicExtra, model).toBeUndefined();
    }
  });

  it('says which models answer without thinking', () => {
    for (const [kind, model] of [['openai', 'gpt-5-mini'], ['chatgpt', 'gpt-5.5'], ['gemini', 'gemini-3.5-flash'], ['grok', 'grok-4'], ['openrouter', 'deepseek/deepseek-r1']]) expect(thinks(kind, model), `${kind} ${model}`).toBe(true);
    for (const [kind, model] of [['gemini', 'gemini-3.5-flash-lite'], ['grok', 'grok-4-fast-non-reasoning'], ['deepseek', 'deepseek-v4-flash'], ['ollama', 'qwen3'], ['groq', 'llama-3.3-70b-versatile'], ['openrouter', 'anthropic/claude-haiku-4.5']]) {
      expect(thinks(kind, model), `${kind} ${model}`).toBe(false);
    }
  });

  it('every provider has room for a full answer, and a second try that does not ask for thinking', () => {
    for (const [kind, model] of Object.entries(DEFAULT_MODELS)) {
      const s = ktaneCallShape({ kind, model });
      expect(s.maxTokens, kind).toBeGreaterThanOrEqual(400);
      expect(s.retryMaxTokens, kind).toBeGreaterThanOrEqual(400);
    }
  });
});
