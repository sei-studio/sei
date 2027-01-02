import { expect, it } from 'vitest';
import { createGeminiProvider } from './gemini';

const answer = (finishReason: string): Promise<{ stopReason?: string | null }> =>
  createGeminiProvider({
    apiKey: 'k',
    model: 'm',
    fetchImpl: (async () =>
      new Response(JSON.stringify({ candidates: [{ finishReason, content: { parts: [{ functionCall: { name: 'remember', args: { text: 'x' } } }] } }] }), { status: 200 })) as unknown as typeof fetch,
  }).call({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 } as never);

it('a tool call does not hide that the answer was refused (261230, T857)', async () => {
  const { isRefusedStop } = await import('../../bot/brain/llm/refusedAnswer.js');
  expect(isRefusedStop((await answer('SAFETY')).stopReason)).toBe(true);
  expect((await answer('STOP')).stopReason).toBe('tool_use');
});
