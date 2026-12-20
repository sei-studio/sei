/** 261220: the Backseat lookup loop (webLookup.ts). */
import { describe, expect, it } from 'vitest';
import { LAST_LOOKUP_NOTE, LOOKUP_ROUNDS, runWebLookup, type LookupResponse } from './webLookup';

const text = (t: string) => ({ type: 'text', text: t });
const use = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input });

function harness(replies: LookupResponse[]) {
  const calls: unknown[][] = [];
  const ran: Array<[string, Record<string, unknown>]> = [];
  const leads: string[] = [];
  return {
    calls,
    ran,
    leads,
    opts: {
      call: async (m: unknown[]) => {
        calls.push(m);
        const r = replies.shift();
        if (!r) throw new Error('no reply left');
        return r;
      },
      runTool: async (name: string, input: Record<string, unknown>) => {
        ran.push([name, input]);
        return { content: `${name} result` };
      },
      onLead: (t: string) => leads.push(t),
    },
  };
}

const lastResults = (m: unknown[]): Array<{ content: string }> =>
  (m[m.length - 1] as { content: Array<{ content: string }> }).content;

describe('runWebLookup', () => {
  it('returns the first response untouched when it asked for no lookup', async () => {
    const h = harness([]);
    const res = { content: [text('nice jump')] };
    const out = await runWebLookup<LookupResponse>({ res, messages: [], ...h.opts });
    expect(out.rounds).toBe(0);
    expect(out.res).toBe(res);
    expect(h.calls).toHaveLength(0);
  });

  it('follows a search with a visit, speaks each lead before its lookup, and tells the last round to answer', async () => {
    const h = harness([
      { content: [text('opening the wiki'), use('b', 'visit', { url: 'https://x.wiki/a' })] },
      { content: [text('it drops from the Eye of Cthulhu.')] },
    ]);
    const out = await runWebLookup<LookupResponse>({
      res: { content: [text('let me check'), use('a', 'search', { query: 'q' }), use('r', 'remember', { note: 'n' })] },
      messages: [],
      ...h.opts,
    });
    expect(LOOKUP_ROUNDS).toBe(2);
    expect(out.rounds).toBe(2);
    expect(h.leads).toEqual(['let me check', 'opening the wiki']);
    expect(h.ran).toEqual([
      ['search', { query: 'q' }],
      ['visit', { url: 'https://x.wiki/a' }],
    ]);
    // Round one: the search result plain, remember answered "ok".
    expect(lastResults(h.calls[0]).map((r) => r.content)).toEqual(['search result', 'ok']);
    // Round two carries the note.
    expect(lastResults(h.calls[1])[0].content).toBe(`visit result\n\n${LAST_LOOKUP_NOTE}`);
    // Only the answer is text; the remember call is still there for the caller.
    const texts = out.content.filter((b) => b.type === 'text').map((b) => b.text);
    expect(texts).toEqual(['it drops from the Eye of Cthulhu.']);
    expect(out.content.some((b) => b.type === 'tool_use' && b.name === 'remember')).toBe(true);
    expect(out.unhonored).toBe(0);
  });

  it('never runs a lookup past the last round', async () => {
    const h = harness([
      { content: [use('b', 'search', { query: 'q2' })] },
      { content: [text('could not find it'), use('c', 'visit', { url: 'u' })] },
    ]);
    const out = await runWebLookup<LookupResponse>({ res: { content: [use('a', 'search', { query: 'q' })] }, messages: [], ...h.opts });
    expect(h.ran.map((r) => r[0])).toEqual(['search', 'search']);
    expect(out.unhonored).toBe(1);
    expect(out.content.filter((b) => b.type === 'text').map((b) => b.text)).toEqual(['could not find it']);
  });

  it('with one round, the first results already carry the note', async () => {
    const h = harness([{ content: [text('done')] }]);
    await runWebLookup<LookupResponse>({ res: { content: [use('a', 'search', { query: 'q' })] }, messages: [], maxRounds: 1, ...h.opts });
    expect(lastResults(h.calls[0])[0].content).toContain(LAST_LOOKUP_NOTE);
  });

  it('turns a failed tool into an error result, and rethrows on abort', async () => {
    const h = harness([{ content: [text('search is down')] }]);
    const out = await runWebLookup<LookupResponse>({
      res: { content: [use('a', 'search', { query: 'q' })] },
      messages: [],
      ...h.opts,
      runTool: async () => {
        throw new Error('net');
      },
    });
    expect(out.rounds).toBe(1);
    expect(lastResults(h.calls[0])[0]).toMatchObject({ is_error: true });
    await expect(
      runWebLookup<LookupResponse>({
        res: { content: [use('a', 'search', { query: 'q' })] },
        messages: [],
        ...harness([]).opts,
        runTool: async () => {
          throw new Error('aborted');
        },
        isAborted: () => true,
      }),
    ).rejects.toThrow('aborted');
  });

  it('resumes a paused server search once, keeping its content', async () => {
    const h = harness([{ content: [text('the answer')] }]);
    const out = await runWebLookup<LookupResponse>({
      res: { content: [text('checking'), { type: 'server_tool_use', id: 's', name: 'web_search' }], stopReason: 'pause_turn' },
      messages: [],
      ...h.opts,
    });
    expect(h.calls).toHaveLength(1);
    expect(h.leads).toEqual([]);
    expect(out.content.map((b) => b.type)).toEqual(['text', 'server_tool_use', 'text']);
  });
});
