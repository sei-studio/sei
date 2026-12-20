/**
 * 261214 (backseat QA6 fix-next 1, 2, 4, 5), through the real turn: what a
 * big event line carries to the renderer (cutIn), the event cap after small
 * HUD lines, a reply that ends on the (silence) marker, and the player's name
 * in the look's note. The model, stores and prompts are mocked as in the
 * quiet test; the reply text is set per test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpokenLineContext } from '../../shared/ipc';
import type { BackseatTick, BackseatTickOutcome } from '../../shared/backseatIpc';

const h = vi.hoisted(() => ({
  reply: 'a line',
  notes: [] as string[],
  said: [] as Array<{ text: string; speech?: SpokenLineContext }>,
  lines: [] as string[],
}));

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/tmp' } }));
vi.mock('../analytics', () => ({ capture: () => {}, captureSurfaceError: () => {}, surfaceErrorClass: () => 'x' }));
vi.mock('../paths', () => ({ paths: { memoryDir: () => '/nonexistent/sei-test-memory' } }));
vi.mock('../configStore', () => ({ loadConfig: async () => ({ preferred_name: 'Ouen' }) }));
vi.mock('../characterStore', () => ({
  getCharacter: async () => ({ name: 'Sui', persona: { expanded: 'Sui persona' }, metadata: {} }),
}));
vi.mock('../chat/sdk', () => ({ CHAT_TIMEOUT_MS: 1000 }));
// 261220 (T742b): the privacy glance has its own tests (privacyGlance.test.ts,
// backseatService.privacy.test.ts); here it answers clear without a model call.
vi.mock('./privacyGlance', async (orig) => ({
  ...(await orig<typeof import('./privacyGlance')>()),
  runPrivacyGlance: async () => ({ verdict: 'clear', ms: 0 }),
}));
vi.mock('../llm', () => ({
  activeLlmVision: async () => 'yes',
  buildLlmProvider: async () => ({
    kind: 'anthropic',
    model: 'test',
    call: async (req: { messages: Array<{ content: Array<{ type: string; text?: string }> }> }) => {
      const last = req.messages[req.messages.length - 1];
      h.notes.push(last.content.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n'));
      return { content: [{ type: 'text', text: h.reply }], usage: {}, stopReason: 'end_turn' };
    },
  }),
}));
vi.mock('../chat/chatPrompts', () => ({
  buildSystemBlocks: () => [],
  markMessageCached: () => {},
  clockTailNote: () => '[now: test]',
  REMEMBER_TOOL: { name: 'remember', description: '', input_schema: { type: 'object', properties: {} } },
}));
vi.mock('../chat/chatService', async () => {
  const { isSilenceFiller } = await import('../../bot/brain/silenceFiller.js');
  return { toMessages: () => [], isSilenceFiller, splitReply: (t: string) => t.split('\n').filter((x) => x.trim()) };
});
vi.mock('../chat/noteLeak', () => ({ isNoteLeak: () => false, stripThoughtTags: (t: string) => t }));
vi.mock('../chat/continuity', () => ({ readChatContext: async () => ({ summary: '', history: [] }), foldIfDue: async () => {} }));
vi.mock('../chat/playSummary', () => ({ playSummaryText: () => '' }));
vi.mock('../knowledge/knowledgeStore', () => ({ readKnowledgeForPrompt: async () => '' }));
vi.mock('../../bot/brain/memory/memoryLog.js', () => ({ appendMemory: async () => {}, humanizeMemoryStamps: (t: string) => t }));
vi.mock('../chat/chatStore', () => ({ appendMessage: async () => {} }));
vi.mock('./backseatLog', () => ({
  createBackseatLog: async () => ({ line: () => {}, close: async () => {} }),
  NULL_BACKSEAT_LOG: { line: () => {}, close: async () => {} },
}));

import { endBackseat, handleTick, initBackseatService, startBackseat } from './backseatService';

const CH = 'sui';
let now = 7_000_000;
const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};
function advance(ms: number): void {
  now += ms;
  vi.setSystemTime(now);
}
async function tick(t: Partial<BackseatTick> & { kind: BackseatTick['kind'] }, reply: string): Promise<BackseatTickOutcome> {
  h.reply = reply;
  const r = await handleTick({ characterId: CH, grid: 'data:image/jpeg;base64,AAAA', capturedAt: now, frameAges: [0], ...t });
  await flush();
  return r;
}
const hud = { kind: 'jolt' as const, joltReason: 'hud' as const };
const gain = { kind: 'jolt' as const, joltReason: 'gain' as const };

describe('backseat event lines (261214, QA6 fix-next)', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    advance(10 * 60_000);
    h.notes.length = 0;
    h.said.length = 0;
    h.lines.length = 0;
    initBackseatService({
      pushChatMessage: (_c, m, speech) => {
        if (m.role === 'companion') h.said.push({ text: m.text, ...(speech ? { speech } : {}) });
      },
      pushState: () => {},
      pushLine: (_c, l) => {
        if (!l.who) h.lines.push(l.text);
      },
      requestClip: () => {},
      isCallActive: () => true,
    });
    await startBackseat(CH, 'window:1:0', 'Game', 'voice');
    expect(await tick({ kind: 'start' }, 'Oh, this looks fun.')).toBe('spoke');
  });
  afterEach(async () => {
    await endBackseat(CH);
    vi.useRealTimers();
  });

  it('only a loud banner line may cut in on her older line; other lines may not (fix-next 1, QA7)', async () => {
    advance(12_000);
    expect(await tick({ ...gain, eventBig: true }, 'Clean kill!')).toBe('spoke');
    advance(12_000);
    expect(await tick({ kind: 'idle' }, 'Nice spot up there.')).toBe('spoke');
    advance(12_000);
    expect(await tick({ kind: 'user', text: 'what do you think' }, 'Go left.')).toBe('spoke');
    advance(12_000);
    expect(await tick({ ...hud, eventBig: true, eventGain: true }, 'Round won!')).toBe('spoke');
    advance(12_000);
    // QA7: a silent banner-shaped HUD change (an ammo counter, a score, a
    // chat toast) or a loud moment with no banner waits its turn.
    expect(await tick({ ...hud, eventBig: true }, 'Ammo is at 21.')).toBe('spoke');
    advance(12_000);
    expect(await tick(gain, 'That was loud.')).toBe('spoke');
    // 261220: three unanswered lines now, and a big switch with no hard cut
    // waits the quiet backoff (eventGate.skipsQuietBackoff).
    advance(20_000);
    // A big switch is a big event for the gap and the cap, but it does not
    // break into her line (the replay: an alt-tabbed chat cut her answer).
    expect(await tick({ kind: 'jolt', joltReason: 'switch', bigSwitch: true }, 'New map, huh.')).toBe('spoke');
    const by = Object.fromEntries(h.said.map((x) => [x.text, x.speech?.cutIn === true]));
    expect(by).toEqual({
      'Oh, this looks fun.': false,
      'Clean kill!': true,
      'Nice spot up there.': false,
      'Go left.': false,
      'Round won!': true,
      'Ammo is at 21.': false,
      'That was loud.': false,
      'New map, huh.': false,
    });
    // Only her own lines (not the opening, not an answer) carry the capture
    // time the renderer reads as "she said this unprompted", which is what
    // a cut-in may break into (AudioQueue opts.unprompted).
    const unprompted = Object.fromEntries(h.said.map((x) => [x.text, x.speech?.ambientCapturedAt !== undefined]));
    expect(unprompted).toMatchObject({ 'Oh, this looks fun.': false, 'Go left.': false, 'Nice spot up there.': true, 'Clean kill!': true });
  });

  it('a death after three small HUD lines is still let through; a fourth small one is not (fix-next 2)', async () => {
    // QA6 soulslike: three HUD lines in 25 s, then YOU DIED was refused.
    // 261220: the player answers in between, so the quiet backoff stays off
    // and what drops the fourth is the cap.
    for (const line of ['Bar went down.', 'Ammo is low.', 'Boss bar moved.']) {
      advance(9_000);
      expect(await tick(hud, line)).toBe('spoke');
      advance(1_000);
      expect(await tick({ kind: 'user', text: 'yeah' }, 'Mm.')).toBe('spoke');
    }
    advance(10_000);
    expect(await tick(hud, 'Another HUD read.')).toBe('dropped');
    advance(1_000);
    expect(await tick(gain, 'Oh no, you died!')).toBe('spoke');
    advance(10_000);
    // A HUD burst that took in a loud moment counts as big too.
    expect(await tick({ ...hud, eventGain: true }, 'Back up already?')).toBe('spoke');
    expect(h.lines.slice(-2)).toEqual(['Oh no, you died!', 'Back up already?']);
  });

  it('a player who never answers: small HUD lines wait the backoff, a death still gets through (261220)', async () => {
    advance(10_000);
    expect(await tick(hud, 'Bar went down.')).toBe('spoke');
    advance(10_000);
    // Three unanswered lines (the opening and two HUD lines) turn the backoff on.
    expect(await tick(hud, 'Ammo is low.')).toBe('spoke');
    advance(10_000);
    expect(await tick(hud, 'Boss bar moved.')).toBe('dropped');
    advance(1_000);
    expect(await tick(gain, 'Oh no, you died!')).toBe('spoke');
    expect(h.lines).toContain('Oh no, you died!');
    expect(h.lines).not.toContain('Boss bar moved.');
  });

  it('words then (silence) on a HUD look is a pass; on another look the words are the line (fix-next 4)', async () => {
    advance(12_000);
    expect(await tick(hud, 'Their health is at the same spot. Nothing new that I can make out. (silence)')).toBe('silent');
    advance(12_000);
    expect(await tick({ kind: 'idle' }, 'That tower is huge.\n(silence)')).toBe('spoke');
    expect(h.lines).toEqual(['Oh, this looks fun.', 'That tower is huge.']);
    expect(h.said.every((x) => !/silence/.test(x.text))).toBe(true);
  });

  it("names the player in the look's note (fix-next 5)", async () => {
    advance(12_000);
    await tick({ ...hud, eventBig: true }, 'Nice kill!');
    advance(12_000);
    await tick({ kind: 'user', text: 'did you see that' }, 'Yes!');
    for (const n of h.notes.slice(-2)) expect(n).toContain('Ouen is the person you are talking to, and the screen is theirs');
  });

  it('a late look at a moment her last line already had in view is dropped, gap open or not (T707)', async () => {
    // The chase ends (scene change) at T; her HUD look 2.2 s in says so.
    advance(12_000);
    const end = now;
    advance(2_200);
    expect(await tick({ ...hud, eventBig: true, eventAt: end + 1_100 }, 'Lost him. Chase is over.')).toBe('spoke');
    // The renderer held the scene change until her gap opened, 10 s on.
    advance(10_000);
    const late = { kind: 'jolt' as const, joltReason: 'switch' as const, eventAt: end };
    expect(await tick({ ...late, bigSwitch: true }, 'No one chasing you now.')).toBe('dropped');
    expect(await tick(late, 'Quiet out here now.')).toBe('dropped');
    // A small HUD change from before that line is covered too.
    expect(await tick({ ...hud, eventAt: end + 500 }, 'Your health is low.')).toBe('dropped');
    // Something that came after her line is news.
    expect(await tick({ ...hud, eventBig: true, eventAt: now - 1_000 }, 'Generator done!')).toBe('spoke');
    // So is a scene that changed after her last look (an ordinary switch
    // waits out the quiet backoff: three unanswered lines, 18 s).
    advance(20_000);
    expect(await tick({ ...late, eventAt: now - 6_000 }, 'Ooh, the map.')).toBe('spoke');
    expect(h.lines).toEqual(['Oh, this looks fun.', 'Lost him. Chase is over.', 'Generator done!', 'Ooh, the map.']);
  });
});
