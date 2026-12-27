import { describe, expect, it } from 'vitest';
import { emptyAnswerClass } from './emptyAnswer';

const res = (stopReason: string | null, ...content: unknown[]) => ({ content, stopReason }) as never;
const text = (t: string) => ({ type: 'text', text: t });

describe('emptyAnswerClass', () => {
  it('a refusal counts, also after some text', () => {
    expect(emptyAnswerClass(res('refusal'))).toBe('model_refusal');
    expect(emptyAnswerClass(res('refusal', text('well')))).toBe('model_refusal');
  });
  it('the limit reached with nothing to show counts; a cut line does not', () => {
    expect(emptyAnswerClass(res('max_tokens', { type: 'thinking', thinking: '' }))).toBe('empty_at_limit');
    expect(emptyAnswerClass(res('max_tokens', text(' \n')))).toBe('empty_at_limit');
    expect(emptyAnswerClass(res('max_tokens', text('so i')))).toBeNull();
  });
  it('choosing silence counts only where a reply is owed', () => {
    expect(emptyAnswerClass(res('end_turn'))).toBeNull();
    expect(emptyAnswerClass(res('end_turn'), true)).toBe('empty_reply');
    expect(emptyAnswerClass(res('end_turn', text('(silence)')), true)).toBeNull();
    expect(emptyAnswerClass(res('tool_use', { type: 'tool_use', name: 'play' }), true)).toBeNull();
    expect(emptyAnswerClass(res('pause_turn', { type: 'server_tool_use' }), true)).toBeNull();
  });
});
