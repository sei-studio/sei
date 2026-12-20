import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../shared/ipc';
import {
  PENDING_MAX,
  ROW_CHARS,
  SAID_MAX,
  SCENES_MAX,
  cleanFoldText,
  createSessionNotes,
  evictRows,
  foldDue,
  noteScene,
  prependSessionNotes,
  runSessionFold,
  sessionFoldRequest,
  sessionNotesBlock,
  shareMinuteNote,
} from './sessionNotes';

const T0 = 1_000_000;
const row = (role: ChatMessage['role'], text: string, ts: number): ChatMessage => ({ id: `${role}${ts}`, role, text, ts });

describe('sessionNotes', () => {
  it('adds nothing to a short share that showed one window', () => {
    const n = createSessionNotes(T0);
    noteScene(n, 'Hollow Knight', T0);
    noteScene(n, 'Hollow Knight', T0 + 5000);
    expect(n.scenes).toHaveLength(1);
    expect(sessionNotesBlock(n, 'Ren')).toBe('');
  });

  it('keeps the window-title timeline and marks the current one', () => {
    const n = createSessionNotes(T0);
    noteScene(n, 'Hollow Knight', T0);
    noteScene(n, '  Celeste  ', T0 + 5 * 60_000);
    expect(noteScene(n, '', T0 + 6 * 60_000)).toBe(false);
    const b = sessionNotesBlock(n, 'Ren');
    expect(b).toContain('minute 0: "Hollow Knight"; minute 5: "Celeste" (current)');
    expect(b).toContain('The screen right now wins over the notes');
  });

  it('caps the timeline but keeps the first title', () => {
    const n = createSessionNotes(T0);
    for (let i = 0; i < SCENES_MAX + 4; i++) noteScene(n, `tab ${i}`, T0 + i * 1000);
    expect(n.scenes).toHaveLength(SCENES_MAX);
    expect(n.scenes[0].label).toBe('tab 0');
    expect(n.scenes[n.scenes.length - 1].label).toBe(`tab ${SCENES_MAX + 3}`);
  });

  it("takes only this share's spoken rows, once each", () => {
    const n = createSessionNotes(T0);
    const rows = [
      row('companion', 'from yesterday', T0 - 10),
      row('user', 'my brother bet me ten bucks', T0 + 1000),
      row('system', 'joined', T0 + 1500),
      row('companion', 'he will lose that bet', T0 + 2000),
    ];
    expect(evictRows(n, rows)).toBe(2);
    expect(evictRows(n, rows)).toBe(0);
    expect(n.pending.map((r) => r.who)).toEqual(['player', 'you']);
    expect(n.said.map((r) => r.text)).toEqual(['my brother bet me ten bucks']);
    noteScene(n, 'Elden Ring', T0);
    const b = sessionNotesBlock(n, 'Ren');
    expect(b).toContain('What Ren said earlier, in their words:\nminute 0, on "Elden Ring", Ren: my brother bet me ten bucks');
    expect(b).toContain('Your lines from earlier:\nminute 0, on "Elden Ring", You: he will lose that bet');
    expect(b).not.toContain('yesterday');
  });

  it('shortens long rows and caps how many are kept', () => {
    const n = createSessionNotes(T0);
    const long = 'x'.repeat(ROW_CHARS * 2);
    evictRows(n, Array.from({ length: PENDING_MAX + 5 }, (_, i) => row('companion', i === PENDING_MAX + 4 ? long : `line ${i}`, T0 + i)));
    evictRows(n, Array.from({ length: SAID_MAX + 3 }, (_, i) => row('user', `said ${i}`, T0 + 100 + i)));
    expect(n.pending).toHaveLength(PENDING_MAX);
    expect(n.said).toHaveLength(SAID_MAX);
    expect(n.said[0].text).toBe('said 3');
    const b = sessionNotesBlock(n, '');
    expect(b).toContain('What the player said earlier');
    expect(b).toContain('The player: said 12');
    expect(b).not.toContain('line 0\n');
    expect(b).toContain(`${'x'.repeat(ROW_CHARS - 3)}...`);
  });

  it('folds pending rows into the summary and keeps rows that came in during the fold', async () => {
    const n = createSessionNotes(T0);
    evictRows(n, [row('user', 'I named my save Biscuit', T0 + 1000), row('companion', 'Biscuit is a good name', T0 + 2000)]);
    expect(foldDue(n)).toBe(true);
    const call = vi.fn(async (req: { system: string; user: string; maxTokens: number }) => {
      expect(req.user).toContain('minute 0, Ren: I named my save Biscuit');
      expect(req.user).toContain("Ren's own words are kept separately");
      expect(req.user).toContain('Notes so far:\n(none yet)');
      expect(req.system).toContain('Never add a detail that is not in them');
      // A row lands while the fold runs.
      evictRows(n, [row('companion', 'later line', T0 + 3000)]);
      expect(foldDue(n)).toBe(false);
      return { text: 'Names: the save is Biscuit (from Ren).\nAlready said: Biscuit is a good name.' };
    });
    expect(await runSessionFold(n, { name: 'Fen', playerName: 'Ren' }, call)).toBe(true);
    expect(call).toHaveBeenCalledOnce();
    expect(n.summary).toContain('Biscuit');
    expect(n.pending.map((r) => r.text)).toEqual(['later line']);
    expect(n.folding).toBe(false);
    const b = sessionNotesBlock(n, 'Ren');
    // The player's words stay verbatim after the fold.
    expect(b).toContain('Ren: I named my save Biscuit');
    expect(b).toContain('Notes:\nNames: the save is Biscuit (from Ren).');
    expect(b).toContain('Your lines not in the notes yet:\nminute 0, You: later line');
  });

  it('leaves rows pending when the fold fails or comes back empty', async () => {
    const n = createSessionNotes(T0);
    evictRows(n, [row('user', 'hello', T0 + 1)]);
    expect(await runSessionFold(n, { name: 'Fen', playerName: 'Ren' }, async () => Promise.reject(new Error('timeout')))).toBe(false);
    expect(await runSessionFold(n, { name: 'Fen', playerName: 'Ren' }, async () => ({ text: '   ' }))).toBe(false);
    expect(n.pending).toHaveLength(1);
    expect(n.summary).toBe('');
    expect(n.folding).toBe(false);
  });

  it('passes the old notes to the next fold', () => {
    const n = createSessionNotes(T0);
    n.summary = 'Names: the horse is Torrent.';
    noteScene(n, 'Elden Ring', T0);
    const req = sessionFoldRequest(n, { name: 'Fen', playerName: 'Ren', rows: [{ ts: T0 + 120_000, who: 'you', text: 'nice jump' }] });
    expect(req.user).toContain('Notes so far:\nNames: the horse is Torrent.');
    expect(req.user).toContain('minute 2, on "Elden Ring", You: nice jump');
  });

  it('cleans fold text: code fences and an over-long summary', () => {
    expect(cleanFoldText('```\nRen: hi\n```')).toBe('Ren: hi');
    expect(cleanFoldText('Names: a\nHappened: b, then c wh', true)).toBe('Names: a');
    expect(cleanFoldText('Names: a\nHappened: b, then c wh')).toBe('Names: a\nHappened: b, then c wh');
    const long = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n');
    const out = cleanFoldText(long);
    expect(out.length).toBeLessThanOrEqual(900);
    expect(out.endsWith('\n')).toBe(false);
    expect(out.split('\n').every((l) => /^line \d+$/.test(l))).toBe(true);
  });

  it('leads the first user message of the window without breaking alternation', () => {
    const msgs: Array<{ role: 'user' | 'assistant'; content: unknown }> = [
      { role: 'user', content: '[Session transcript begins here.]' },
      { role: 'assistant', content: [{ type: 'text', text: 'hi' }] },
    ];
    prependSessionNotes(msgs, 'NOTES');
    expect(msgs).toHaveLength(2);
    expect(msgs[0].content).toEqual([
      { type: 'text', text: 'NOTES\n\n' },
      { type: 'text', text: '[Session transcript begins here.]' },
    ]);
    const asst: Array<{ role: 'user' | 'assistant'; content: unknown }> = [{ role: 'assistant', content: 'x' }];
    prependSessionNotes(asst, 'NOTES');
    expect(asst[0].role).toBe('user');
    const none: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];
    prependSessionNotes(none, '');
    expect(none).toHaveLength(0);
  });

  it('says which minute of the share it is', () => {
    const n = createSessionNotes(T0);
    expect(shareMinuteNote(n, T0 + 7 * 60_000 + 59_000)).toBe('This is minute 7 of the screen share.');
  });
});
