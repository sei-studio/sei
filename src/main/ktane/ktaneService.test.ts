/**
 * KTANE expert mode session (261115): lifecycle, analytics shape, play row,
 * idle end, and the account-switch guard. The turn wiring is pinned in
 * chat/chatService.ktane.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  captures: [] as Array<[string, Record<string, unknown> | undefined]>,
  rows: [] as Array<{ text: string; event?: unknown }>,
  folds: 0,
  onGetCharacter: null as null | (() => void),
}));

vi.mock('../analytics', () => ({
  capture: (e: string, p?: Record<string, unknown>) => h.captures.push([e, p]),
}));
vi.mock('../configStore', () => ({ loadConfig: async () => ({}) }));
vi.mock('../characterStore', () => ({
  getCharacter: async () => {
    const hook = h.onGetCharacter;
    h.onGetCharacter = null;
    hook?.();
    return { id: 'sui', name: 'Sui', persona: { expanded: 'Sui persona' }, metadata: {} };
  },
}));
vi.mock('../chat/continuity', () => ({
  foldIfDue: async () => {
    h.folds += 1;
  },
}));
vi.mock('../chat/chatStore', () => ({
  appendMessage: async (_id: string, row: { text: string; event?: unknown }) => {
    await new Promise((r) => setTimeout(r, 10));
    h.rows.push(row);
  },
}));

import {
  KTANE_HANGUP_IDLE_MS,
  KTANE_IDLE_MS,
  __resetKtaneForTests,
  applyKtaneNotes,
  applyKtaneNotesFromContent,
  endAllKtane,
  endKtaneSession,
  getKtaneState,
  initKtaneService,
  isBombOnCall,
  isKtaneActive,
  ktaneLlmOptions,
  ktaneStableFor,
  ktaneToolFor,
  ktaneTurnNote,
  newKtaneBomb,
  noteKtaneCallState,
  noteKtanePanelOpened,
  noteKtaneWindowGone,
  noteKtaneTurn,
  startKtaneSession,
} from './ktaneService';
import { BOMB_NOTES_TOOL, KTANE_CONTRACT, KTANE_TURN_CUE } from './ktanePrompts';
import { KTANE_ERR_SHARING, type KtaneState } from '../../shared/ktaneIpc';
import { isAnyKtaneLive } from './ktaneLive';
import { ACCOUNT_SWITCHING, _resetScopeBarrierForTests, beginScopeSwitch, pendingScopedWrites } from '../profile/scopeBarrier';

const CLAUDE = { kind: 'anthropic', model: 'claude-haiku-5-5' };
const flush = () => new Promise((r) => setTimeout(r, 15));
const events = (name: string) => h.captures.filter(([e]) => e === name).map(([, p]) => p ?? {});
let pushed: KtaneState[] = [];

beforeEach(() => {
  h.captures.length = 0;
  h.rows.length = 0;
  h.folds = 0;
  pushed = [];
  _resetScopeBarrierForTests();
  __resetKtaneForTests();
  initKtaneService({ pushState: (s) => pushed.push(s), pushChatMessage: () => {} });
});
afterEach(() => {
  vi.useRealTimers();
  __resetKtaneForTests();
});

describe('ktane contract', () => {
  it('says the manual only fits the English game and what to do when the words do not match', () => {
    expect(KTANE_CONTRACT).toContain('only fits the English version of the game');
    expect(KTANE_CONTRACT).toContain('switch the game to English');
  });

  it('has the serial number read back, and asks for each indicator with its light', () => {
    expect(KTANE_CONTRACT).toContain('say it back to them once');
    const items = BOMB_NOTES_TOOL.input_schema.properties.indicators.items;
    expect(items).toMatchObject({ type: 'object', required: ['label', 'lit'], properties: { lit: { type: 'boolean' } } });
  });

  it('fits typed play too, and says what to do about a note that got lost', () => {
    expect(KTANE_CONTRACT).not.toContain('This is a voice call');
    expect(KTANE_CONTRACT).toContain('On a call each reply is a spoken line');
    expect(KTANE_CONTRACT).toContain('in chat it is a short message');
    expect(KTANE_CONTRACT).toContain('missing something the player already told you');
  });

  it('says a lone "you" can be an answer or noise', () => {
    expect(KTANE_CONTRACT).toContain('If you just asked for a word and get only "you", take it as the word.');
  });
});

describe('ktane session', () => {
  it('nothing rides a turn without a session', () => {
    expect(isKtaneActive('sui')).toBe(false);
    expect(ktaneStableFor('sui')).toBeUndefined();
    expect(ktaneTurnNote('sui')).toBe('');
    expect(ktaneToolFor('sui')).toBeNull();
    expect(ktaneLlmOptions('sui', CLAUDE)).toBeNull();
    expect(applyKtaneNotes('sui', { serial: 'AB1CD2' })).toMatch(/no bomb session/);
  });

  it('a session adds the manual, the tool, the note, and thinking', async () => {
    await startKtaneSession('sui', { onCall: true });
    expect(ktaneStableFor('sui')).toContain('# BOMB DEFUSAL SESSION');
    expect(ktaneStableFor('sui')).toContain('# BOMB DEFUSAL MANUAL');
    expect(ktaneToolFor('sui')?.name).toBe('bomb_notes');
    expect(ktaneTurnNote('sui')).toContain('[your bomb notes, bomb 1]');
    // The character leads (product call 261115): the voice cue rides last in
    // the turn note, and the contract sits after the manual in the cache.
    expect(ktaneTurnNote('sui').endsWith(KTANE_TURN_CUE)).toBe(true);
    const stable = ktaneStableFor('sui')!;
    expect(stable.indexOf('# BOMB DEFUSAL SESSION')).toBeGreaterThan(stable.indexOf('# BOMB DEFUSAL MANUAL'));
    expect(`${KTANE_CONTRACT}\n${KTANE_TURN_CUE}`).not.toMatch(/[\u2013\u2014]/);
    expect(ktaneLlmOptions('sui', CLAUDE)).toMatchObject({ maxTokens: 3000, anthropicExtra: { thinking: { type: 'adaptive' } } });
    expect(ktaneLlmOptions('lyra', CLAUDE)).toBeNull();
    expect(ktaneToolFor('lyra')).toBeNull();
    await flush();
    expect(events('ktane_session_started')).toEqual([{ character_id: 'sui', on_call: true }]);
    expect(pushed.at(-1)?.active).toBe(true);
  });

  it('tells the panel when the model answers without thinking, and follows a model switch (261227)', async () => {
    initKtaneService({ pushState: (s) => pushed.push(s), pushChatMessage: () => {}, activeModel: async () => ({ kind: 'ollama', model: 'llama3.1' }) });
    expect((await startKtaneSession('sui')).modelThinks).toBe(false);
    pushed.length = 0;
    ktaneLlmOptions('sui', { kind: 'ollama', model: 'llama3.1' });
    expect(pushed).toHaveLength(0);
    ktaneLlmOptions('sui', CLAUDE);
    expect(pushed.at(-1)?.modelThinks).toBe(true);
  });

  it('starts even when the model cannot be read', async () => {
    initKtaneService({ pushState: () => {}, pushChatMessage: () => {}, activeModel: async () => { throw new Error('no config'); } });
    expect((await startKtaneSession('sui')).modelThinks).toBe(true);
  });

  it('does not start while the screen is shared, and says it is on while it runs (261227)', async () => {
    let sharing = true;
    initKtaneService({ pushState: (s) => pushed.push(s), pushChatMessage: () => {}, isSharing: () => sharing });
    await expect(startKtaneSession('sui')).rejects.toThrow(KTANE_ERR_SHARING);
    expect(isAnyKtaneLive()).toBe(false);
    sharing = false;
    await startKtaneSession('sui');
    expect(isAnyKtaneLive()).toBe(true);
  });

  it('a second start returns the live session', async () => {
    const a = await startKtaneSession('sui');
    applyKtaneNotes('sui', { serial: 'AB1CD2' });
    const b = await startKtaneSession('sui');
    expect(b.startedAt).toBe(a.startedAt);
    expect(b.sheet.serial).toBe('AB1CD2');
    await flush();
    expect(events('ktane_session_started')).toHaveLength(1);
  });

  it('notes update the sheet and the totals, and a finished bomb is captured', async () => {
    await startKtaneSession('sui');
    applyKtaneNotes('sui', { serial: 'AB1CD2', module: 'wires' });
    applyKtaneNotes('sui', { solved: true, strikes: 1 });
    applyKtaneNotesFromContent('sui', [
      { type: 'text' },
      { type: 'tool_use', name: 'remember', input: { serial: 'ZZ' } },
      { type: 'tool_use', name: 'bomb_notes', input: { bomb: 'defused' } },
    ]);
    const st = getKtaneState('sui')!;
    expect(st.sheet.serial).toBe('AB1CD2');
    expect(st.sheet.solved).toEqual(['wires']);
    expect(st.totals).toMatchObject({ bombs: 1, defused: 1, modulesSolved: 1, strikes: 1 });
    expect(pushed.at(-1)?.totals.defused).toBe(1);

    const next = newKtaneBomb('sui')!;
    expect(next.sheet.bomb).toBe(2);
    expect(next.sheet.serial).toBeNull();
    expect(next.totals.bombs).toBe(2);
    await flush();
    const [bomb] = events('ktane_bomb_ended');
    expect(bomb).toMatchObject({ character_id: 'sui', outcome: 'defused', bomb: 1, modules_solved: 1, strikes: 1 });
    expect(typeof bomb.bomb_ms).toBe('number');
  });

  it('a bomb that is over: one outcome event, a clean next bomb, and the counts follow (261227)', async () => {
    await startKtaneSession('sui');
    applyKtaneNotes('sui', { serial: 'AB3CD4', strikes: 2 });
    applyKtaneNotes('sui', { bomb: 'exploded' });
    applyKtaneNotes('sui', { bomb: 'exploded' });
    expect(ktaneTurnNote('sui')).not.toContain('AB3CD4');
    // The player starts another without pressing "New bomb".
    applyKtaneNotes('sui', { serial: 'KX7ZQ2' });
    applyKtaneNotes('sui', { bomb: 'new' }); // late, and must not wipe it
    applyKtaneNotes('sui', { strikes: 1 });
    let st = getKtaneState('sui')!;
    expect(st.sheet).toMatchObject({ bomb: 2, serial: 'KX7ZQ2', strikes: 1, ended: null });
    expect(st.totals).toMatchObject({ bombs: 2, exploded: 1, defused: 0, strikes: 3 });
    // The button always starts a clean one.
    st = newKtaneBomb('sui')!;
    expect(st.sheet).toMatchObject({ bomb: 3, serial: null });
    await flush();
    expect(events('ktane_bomb_ended')).toHaveLength(1);
    expect(events('ktane_bomb_ended')[0]).toMatchObject({ outcome: 'exploded', bomb: 1, strikes: 2 });
  });

  it('the same ending twice is one bomb with its facts, and two when a bomb was played in between', async () => {
    vi.useFakeTimers();
    await startKtaneSession('sui');
    applyKtaneNotes('sui', { serial: 'AB3CD4' });
    vi.advanceTimersByTime(240_000);
    applyKtaneNotes('sui', { bomb: 'defused', batteries: 2, strikes: 1 });
    applyKtaneNotes('sui', { bomb: 'defused', batteries: 2, strikes: 1 });
    expect(getKtaneState('sui')!.sheet).toMatchObject({ bomb: 1, ended: 'defused' });
    expect(getKtaneState('sui')!.totals).toMatchObject({ bombs: 1, defused: 1, strikes: 1 });
    applyKtaneNotes('sui', { serial: 'KX7ZQ2' });
    vi.advanceTimersByTime(180_000);
    applyKtaneNotes('sui', { bomb: 'defused' });
    expect(getKtaneState('sui')!.totals).toMatchObject({ bombs: 2, defused: 2 });
    vi.useRealTimers();
    await flush();
    expect(events('ktane_bomb_ended').map((e) => [e.bomb, e.bomb_ms])).toEqual([[1, 240_000], [2, 180_000]]);
  });

  it('correcting the outcome moves the count and sends no second event', async () => {
    await startKtaneSession('sui');
    applyKtaneNotes('sui', { serial: 'AB3CD4', bomb: 'defused' });
    applyKtaneNotes('sui', { bomb: 'exploded' });
    expect(getKtaneState('sui')!.totals).toMatchObject({ bombs: 1, defused: 0, exploded: 1 });
    await flush();
    expect(events('ktane_bomb_ended')).toHaveLength(1);
  });

  it('the end event carries duration and shape only; a played session writes one play row', async () => {
    await startKtaneSession('sui');
    applyKtaneNotes('sui', { serial: 'AB1CD2' });
    noteKtaneTurn('sui', { voice: true, firstLineMs: 1800, thinking: true });
    noteKtaneTurn('sui', { voice: true, firstLineMs: 2600, thinking: true });
    noteKtaneTurn('sui', { voice: false, firstLineMs: null, thinking: true });
    noteKtaneTurn('sui', { voice: true, firstLineMs: null, thinking: true, errorClass: 'timeout' });
    const ending = endKtaneSession('sui', 'user_end');
    expect(pendingScopedWrites()).toBe(1);
    await ending;
    await flush();
    expect(isKtaneActive('sui')).toBe(false);
    expect(isAnyKtaneLive()).toBe(false); // the screen can be shared again
    expect(pushed.at(-1)?.active).toBe(false);
    const [ended] = events('ktane_session_ended');
    expect(ended).toMatchObject({
      character_id: 'sui',
      reason: 'user_end',
      bombs: 1,
      turns: 4,
      voice_turns: 3,
      thinking_turns: 4,
      notes_calls: 1,
      silent_turns: 1,
      failed_turns: 1,
      last_error_class: 'timeout',
      first_line_p50_ms: 2600,
      first_line_p90_ms: 2600,
    });
    expect(typeof ended.duration_ms).toBe('number');
    // 261107: every session end says whether the next-step check ran.
    await vi.waitFor(() => expect(events('next_step_checked')).toHaveLength(1), { timeout: 30_000 }); // cold import
    expect(events('next_step_checked')[0]).toMatchObject({ surface: 'ktane', outcome: 'not_covered', end_reason: 'user_end', reached_model: false });
    // Shape only: nothing the player or the companion said.
    expect(JSON.stringify(ended)).not.toContain('AB1CD2');
    expect(events('ktane_first_reply')).toEqual([{ character_id: 'sui', first_line_ms: 1800, voice: true }]);
    expect(h.rows).toHaveLength(1);
    expect(h.rows[0].event).toMatchObject({ kind: 'play', game: 'Keep Talking and Nobody Explodes' });
    expect(h.folds).toBe(1);

    // Idempotent: the renderer's late end finds nothing.
    await endKtaneSession('sui', 'user_end');
    await flush();
    expect(events('ktane_session_ended')).toHaveLength(1);
  }, 60_000);

  it('a session with no turns writes no play row', async () => {
    await startKtaneSession('sui');
    await endKtaneSession('sui', 'user_end');
    await flush();
    expect(events('ktane_session_ended')).toHaveLength(1);
    expect(h.rows).toHaveLength(0);
  });

  it('ends itself after the idle window, timed to the last turn', async () => {
    vi.useFakeTimers();
    await startKtaneSession('sui');
    vi.advanceTimersByTime(60_000);
    noteKtaneTurn('sui', { voice: true, firstLineMs: 2000, thinking: true });
    vi.advanceTimersByTime(KTANE_IDLE_MS - 1);
    expect(isKtaneActive('sui')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isKtaneActive('sui')).toBe(false);
    vi.useRealTimers();
    await flush();
    const [ended] = events('ktane_session_ended');
    expect(ended).toMatchObject({ reason: 'idle', duration_ms: 60_000 });
  });
});

describe('after the call hangs up (261227)', () => {
  it('ends much sooner than an open panel, unless they call again', async () => {
    vi.useFakeTimers();
    await startKtaneSession('sui');
    noteKtaneTurn('sui', { voice: true, firstLineMs: 2000, thinking: true });
    noteKtaneCallState('sui', false);
    vi.advanceTimersByTime(KTANE_HANGUP_IDLE_MS - 1);
    expect(isKtaneActive('sui')).toBe(true);
    // Typed chat afterwards does not bring the long window back; a new call does.
    noteKtaneTurn('sui', { voice: false, firstLineMs: 2000, thinking: true });
    vi.advanceTimersByTime(KTANE_HANGUP_IDLE_MS - 1);
    // From the moment it opens, before anyone has said anything on it.
    noteKtaneCallState('sui', true);
    vi.advanceTimersByTime(KTANE_IDLE_MS - 1);
    expect(isKtaneActive('sui')).toBe(true);
    noteKtaneCallState('sui', false);
    vi.advanceTimersByTime(KTANE_HANGUP_IDLE_MS);
    expect(isKtaneActive('sui')).toBe(false);
  });

  it('a reply she was still thinking about at the hang-up does not bring the long window back', async () => {
    vi.useFakeTimers();
    await startKtaneSession('sui', { onCall: true });
    noteKtaneTurn('sui', { voice: true, firstLineMs: 2000, thinking: true });
    noteKtaneCallState('sui', false);
    vi.advanceTimersByTime(20_000);
    noteKtaneTurn('sui', { voice: true, firstLineMs: 21_000, thinking: true });
    vi.advanceTimersByTime(KTANE_HANGUP_IDLE_MS - 1);
    expect(isKtaneActive('sui')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isKtaneActive('sui')).toBe(false);
  });

  it('the window closing, reloading or crashing counts as a hang-up, until the panel is open again', async () => {
    vi.useFakeTimers();
    await startKtaneSession('sui', { onCall: true });
    noteKtaneWindowGone();
    vi.advanceTimersByTime(KTANE_HANGUP_IDLE_MS - 1);
    expect(isKtaneActive('sui')).toBe(true);
    noteKtanePanelOpened('sui');
    vi.advanceTimersByTime(KTANE_IDLE_MS - 1);
    expect(isKtaneActive('sui')).toBe(true);
    noteKtaneWindowGone();
    vi.advanceTimersByTime(KTANE_HANGUP_IDLE_MS);
    expect(isKtaneActive('sui')).toBe(false);
    expect(() => noteKtaneWindowGone()).not.toThrow();
  });

  it('index.ts reports every way the window can go', async () => {
    const { readFile } = await import('node:fs/promises');
    const src = await readFile(new URL('../index.ts', import.meta.url), 'utf8');
    const sweep = src.slice(src.indexOf('function sweepVoiceCalls('));
    expect(sweep.slice(0, sweep.indexOf('\n}\n'))).toContain('noteKtaneWindowGone()');
    for (const why of ['window_closed', 'renderer_reload', 'renderer_gone']) expect(src).toContain(`sweepVoiceCalls('${why}')`);
  });

  it('a hang-up without a session does nothing', () => {
    expect(() => noteKtaneCallState('sui', false)).not.toThrow();
  });
});

describe('small lifecycle gaps (261227, second review)', () => {
  it('"New bomb" gives the full window again', async () => {
    vi.useFakeTimers();
    await startKtaneSession('sui');
    vi.advanceTimersByTime(KTANE_IDLE_MS - 1_000);
    newKtaneBomb('sui');
    vi.advanceTimersByTime(KTANE_IDLE_MS - 1);
    expect(isKtaneActive('sui')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isKtaneActive('sui')).toBe(false);
  });

  it('between two bombs she may start a topic again; on a running one she may not', async () => {
    await startKtaneSession('sui');
    expect(isBombOnCall('sui')).toBe(true);
    applyKtaneNotes('sui', { serial: 'AB3CD4' });
    applyKtaneNotes('sui', { bomb: 'defused' });
    expect(isBombOnCall('sui')).toBe(false);
    expect(isBombOnCall('marv', ['Sui'])).toBe(false);
    applyKtaneNotes('sui', { serial: 'KX7ZQ2' });
    expect(isBombOnCall('sui')).toBe(true);
    expect(isBombOnCall('marv', ['Sui'])).toBe(true);
  });

  it('a deleted character: the session ends, and no play row is written to a thread that goes away', async () => {
    await startKtaneSession('sui');
    noteKtaneTurn('sui', { voice: false, firstLineMs: 2000, thinking: true });
    await endKtaneSession('sui', 'character_deleted');
    await flush();
    expect(isKtaneActive('sui')).toBe(false);
    expect(events('ktane_session_ended')[0]).toMatchObject({ reason: 'character_deleted', turns: 1 });
    expect(h.rows).toHaveLength(0);
    const { readFile } = await import('node:fs/promises');
    const src = await readFile(new URL('../ipc.ts', import.meta.url), 'utf8');
    const del = src.slice(src.indexOf('IpcChannel.chars.delete,'), src.indexOf('IpcChannel.chars.restoreDefault,'));
    expect(del.indexOf("endKtaneSession(id, 'character_deleted')")).toBeGreaterThan(0);
    expect(del.indexOf("endKtaneSession(id, 'character_deleted')")).toBeLessThan(del.indexOf('await deleteCharacter(id)'));
  });
});

describe('a group call (261227)', () => {
  it('a companion on the call with the expert is told who has the manual; nobody else is', async () => {
    await startKtaneSession('sui'); // getCharacter names everyone Sui here
    const note = ktaneTurnNote('marv', ['Sui']);
    expect(note).toContain('Sui has the bomb manual and you do not');
    expect(note).not.toContain('[your bomb notes');
    expect(ktaneTurnNote('marv', ['Lyra'])).toBe('');
    expect(ktaneTurnNote('marv')).toBe('');
    expect(ktaneTurnNote('sui', ['Marv'])).toContain('[your bomb notes, bomb 1]');
    // Only the expert gets the manual and the notepad.
    expect(ktaneStableFor('marv')).toBeUndefined();
    expect(ktaneToolFor('marv')).toBeNull();
    expect(isBombOnCall('marv', ['Sui'])).toBe(true);
    expect(isBombOnCall('marv', ['Lyra'])).toBe(false);
    await endKtaneSession('sui', 'user_end');
    expect(ktaneTurnNote('marv', ['Sui'])).toBe('');
  });

  it('starting with someone else ends the first session: one bomb, one expert', async () => {
    await startKtaneSession('sui');
    await startKtaneSession('lyra');
    expect(isKtaneActive('sui')).toBe(false);
    expect(isKtaneActive('lyra')).toBe(true);
    await flush();
    expect(events('ktane_session_ended').map((p) => [p.character_id, p.reason])).toEqual([['sui', 'replaced']]);
  });
});

describe('ktane across an account switch', () => {
  it('endAllKtane ends every session with the reason and tracks the rows', async () => {
    await startKtaneSession('sui');
    noteKtaneTurn('sui', { voice: true, firstLineMs: 1000, thinking: true });
    const ending = endAllKtane('account_switch');
    expect(pendingScopedWrites()).toBe(1);
    await ending;
    await flush();
    expect(h.rows).toHaveLength(1);
    expect(events('ktane_session_ended').map((p) => p.reason)).toEqual(['account_switch']);
  });

  it('refuses a start while a switch runs, and unwinds one that straddles it', async () => {
    const release = beginScopeSwitch();
    await expect(startKtaneSession('sui')).rejects.toMatchObject({ code: ACCOUNT_SWITCHING });
    release();

    let late: (() => void) | null = null;
    h.onGetCharacter = () => {
      late = beginScopeSwitch();
    };
    await expect(startKtaneSession('sui')).rejects.toMatchObject({ code: ACCOUNT_SWITCHING });
    (late as (() => void) | null)?.();
    expect(isKtaneActive('sui')).toBe(false);
  });
});
