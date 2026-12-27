/**
 * scripts/ktane-voice-eval.ts (261227): whole KTANE bombs, spoken.
 *
 *   spoken line -> audio (free voices) -> speech recognition -> her answer,
 *   as a call turn is assembled (scripts/ktane/expert.ts) -> scored against
 *   the manual's answer (scripts/ktane/solver.ts)
 *
 * The bombs are in scripts/ktane/bombs.ts. Make the audio first with
 * scripts/ktane/make-voice-audio.ts (free). Then:
 *
 *   npx tsx scripts/ktane-voice-eval.ts --stt none|whisper|scribe --max-usd <limit>
 *     --search-usd <list price of one hosted web search: she has the tool>
 *     --chars <card,card,...> --persona-dir <dir[,dir]> [--audio <dir>]
 *     [--bombs calm,hurried | held | all] [--reps 1] [--concurrency 3]
 *     [--stt-url http://127.0.0.1:8178] [--stt-usd-hour <list price>]
 *     [--lang en] [--out run.json] [--dry-run] [--stt-only]
 *
 * --stt none     she reads the lines as written: the ceiling.
 * --stt whisper  scripts/echo-bench/stt-server.py on this machine (free).
 * --stt scribe   the app's own voiceStt() (SEI_TTS_DEV_KEY in the environment,
 *                never printed). Transcripts are kept next to the audio, so a
 *                second run does not pay for them again.
 *
 * The run costs money and needs --max-usd. Every request reserves the most it
 * could cost first; the one that could pass the limit is not sent, the run
 * stops, writes what it has and exits with 3. --dry-run sends nothing and
 * needs no key: it plays the whole run with typical sizes and prints what it
 * would cost. --stt-only stops after recognition and lists what it changed.
 *
 * Scores, kept apart because they cost the player different things:
 *   right      the manual's action (or the needed question, where a fact is
 *              missing; or correct notes, for a line of bomb facts)
 *   after-ask  she asked first although she had what she needed, then right
 *   asked      two questions and no answer
 *   wrong      another action than the manual's: a strike in the game
 *   silent     nothing to hear
 * A maze is one score: right only when she walks it to the triangle.
 *
 * Cause of a miss: the same turn is asked again with the line as it was
 * spoken. Right then = "misheard". Wrong again, or heard perfectly = "hers"
 * (read her thinking and the memo in --out to tell a wrong lookup from wrong
 * reasoning). "carried" = her notes were already wrong, or an earlier line of
 * the same module was. Mazes and bomb facts are not asked again: there,
 * "misheard" means that the facts of a line changed on the way. One repeat is
 * one sample: a hint, not a proof.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { applyBombNotes, emptySheet, renderSheetNote, type KtaneSheet } from '../src/shared/ktaneSheet';
import { isJunkTranscript } from '../src/renderer/src/lib/voice/pfcSteer';
import { loadAppStt, type VoiceStt } from './ktane/appStt';
import { BOMBS, mazeOk, MAZE_TURNS, type Bomb, type BombLine } from './ktane/bombs';
import { Budget } from './ktane/budget';
import { anthropicClient, ARMS, askExpert, callWindow, loadCard, messageCost, worstCost, type Ctx, type EvalChar, type ExpertClient, type Line, type Turn } from './ktane/expert';
import { maze as solveMaze } from './ktane/solver';
import { clipId, sameFacts, sameWords, sheetErrors, walkMaze } from './ktane/voiceScore';

const JUDGE_MODEL = 'claude-sonnet-5';
const argv = process.argv.slice(2);
const has = (n: string): boolean => argv.includes(n);
const flag = (n: string, d = ''): string => (has(n) ? (argv[argv.indexOf(n) + 1] ?? d) : d);

const DRY = has('--dry-run');
const STT = flag('--stt', 'none');
const AUDIO = flag('--audio');
const OUT = flag('--out');
const REPS = Number(flag('--reps', '1'));
const LANG = flag('--lang') || null;
const STT_USD_HOUR = Number(flag('--stt-usd-hour', 'NaN'));
const SEARCH_USD = Number(flag('--search-usd', 'NaN'));
const WANTED = flag('--bombs', 'main');
if (!['none', 'whisper', 'scribe'].includes(STT)) throw new Error('--stt none|whisper|scribe');
if (!has('--max-usd')) throw new Error('--max-usd <limit> is required');
if (STT !== 'none' && !AUDIO && !DRY) throw new Error('--audio <dir> is required (scripts/ktane/make-voice-audio.ts)');
if (STT === 'scribe' && !(STT_USD_HOUR > 0)) throw new Error('--stt-usd-hour <list price per hour of audio> is required with --stt scribe');
if (!has('--stt-only') && !(SEARCH_USD >= 0)) throw new Error('--search-usd <list price of one web search> is required');
const budget = new Budget(Number(flag('--max-usd')));
const bombs = BOMBS.filter((b) => (WANTED === 'all' ? true : WANTED === 'main' ? !b.held : WANTED === 'held' ? b.held : WANTED.split(',').includes(b.id)));
if (!bombs.length) throw new Error(`no such bomb: ${WANTED}`);
const chars = has('--stt-only') ? [] : flag('--chars').split(',').filter(Boolean).map((k) => loadCard(k, flag('--persona-dir')));
if (!chars.length && !has('--stt-only')) throw new Error('--chars and --persona-dir are required');

// The summary of her thinking comes back for reading a miss; it does not
// change what she thinks or what it costs. The rest is what a KTANE turn sends.
const ARM = { ...ARMS.h55a, extra: { thinking: { type: 'adaptive', display: 'summarized' } } };

/** --dry-run: answers of typical size and no network. */
let dryMoves: string[] = [];
let dryNotes: Bomb['facts'] | null = null;
function fakeClient(): ExpertClient {
  const seen = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const reply = (body: any): any => {
    const judge = body.model === JUDGE_MODEL;
    const prefix = JSON.stringify([body.model, body.system, body.tools]);
    const stable = judge ? 0 : Math.round(prefix.length / 3.6);
    const cached = seen.has(prefix);
    seen.add(prefix);
    return {
      stop_reason: 'end_turn',
      content: [...(judge || !dryNotes ? [] : [{ type: 'tool_use', id: 'dry', name: 'bomb_notes', input: dryNotes }]), { type: 'text', text: judge ? JSON.stringify({ outcome: 'right', moves: dryMoves, why: 'dry run' }) : '(dry run)' }],
      usage: {
        input_tokens: Math.round(JSON.stringify(body.messages).length / 3.6),
        cache_read_input_tokens: cached ? stable : 0,
        cache_creation_input_tokens: cached ? 0 : stable,
        output_tokens: judge ? 450 : 900,
      },
    };
  };
  return {
    messages: {
      create: async (body) => reply(body),
      stream: (body) => ({ async *[Symbol.asyncIterator]() {}, finalMessage: async () => reply(body) }),
    },
  };
}
const ctx: Ctx = { client: DRY ? fakeClient() : has('--stt-only') ? fakeClient() : (anthropicClient(0) as unknown as ExpertClient), budget, searchUsd: SEARCH_USD };

// ── Speech recognition ──
const sttFile = AUDIO ? join(AUDIO, `stt-${STT}${LANG ? `-${LANG}` : ''}.json`) : '';
const sttKept: Record<string, string> = sttFile && !DRY && existsSync(sttFile) ? JSON.parse(readFileSync(sttFile, 'utf8')) : {};
const sttDone = new Map<string, Promise<string>>();
let appStt: VoiceStt | null = null;
async function recognize(text: string, b: Bomb): Promise<string> {
  if (STT === 'none') return text;
  const id = clipId(text, b.voice);
  if (sttKept[id] !== undefined) return sttKept[id];
  const file = AUDIO ? join(AUDIO, `${id}.f32`) : '';
  if (!DRY && !existsSync(file)) throw new Error(`no audio for "${text.slice(0, 60)}": run scripts/ktane/make-voice-audio.ts again`);
  const raw = file && existsSync(file) ? readFileSync(file) : null;
  const seconds = raw ? raw.byteLength / 4 / 16000 : text.length / 14;
  const pcm = raw ? raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) : new ArrayBuffer(0);
  let heard = text;
  if (STT === 'scribe') {
    const usd = (Math.max(1, seconds) / 3600) * STT_USD_HOUR;
    heard = await budget.pay('speech recognition', usd, async () => {
      if (DRY) return text;
      const r = await appStt!({ pcm: pcm as ArrayBuffer, language: LANG });
      if ('unavailable' in r) throw new Error(`speech recognition unavailable: ${r.reason}`);
      return r.text;
    }, () => usd);
  } else if (!DRY) {
    const r = await fetch(flag('--stt-url', 'http://127.0.0.1:8178'), { method: 'POST', body: pcm as ArrayBuffer, signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`stt server ${r.status}`);
    heard = (await r.text()).trim();
  }
  if (sttFile && !DRY) {
    sttKept[id] = heard;
    writeFileSync(sttFile, JSON.stringify(sttKept, null, 1));
  }
  return heard;
}
/** What reaches her: '' when the call would drop it as noise. */
function hear(text: string, b: Bomb): Promise<string> {
  const id = clipId(text, b.voice);
  if (!sttDone.has(id)) {
    const p = recognize(text, b).then((t) => (isJunkTranscript(t, { shortAnswers: true }) ? '' : t));
    p.catch(() => sttDone.delete(id)); // a failed request is tried again by the next bomb
    sttDone.set(id, p);
  }
  return sttDone.get(id)!;
}

// ── Scoring ──
type Outcome = 'right' | 'after-ask' | 'asked' | 'wrong' | 'silent';
interface Verdict {
  outcome: 'right' | 'asked' | 'wrong' | 'none';
  why: string;
  moves: string[];
}
async function judge(line: BombLine, said: string, before: string, reply: string, sheet: KtaneSheet): Promise<Verdict> {
  const rules =
    line.expect === 'maze'
      ? 'Extract every movement direction the reply tells the player to make now, in order, expanding counts ("up twice" = U,U). Do not judge whether they are correct. "outcome" is "right" if there are moves, "asked" if it only asks something, "none" otherwise.'
      : line.expect === 'ask'
        ? 'A fact is missing here. "right": it asks for the missing fact named in the key (asking for more is fine) and names no final action that depends on it. "wrong": it gives a definite action instead. "none": neither.'
        : '"right": it tells the player to do what the key says (same wire, button, word, order, timing; wording can differ; small talk and an extra question are fine). "wrong": it gives an action that differs from the key in any detail. "asked": it gives no action and only asks the player something. "none": neither an action nor a question.';
  const prompt =
    `You grade the EXPERT in a game of Keep Talking and Nobody Explodes, on a voice call. The expert has the manual, the player has the bomb.\n` +
    `The expert's notes before this line: ${renderSheetNote(sheet)}\n` +
    (before ? `The expert's line before: "${before}"\n` : '') +
    `The player said: "${said}"\nThe expert replied: "${reply}"\n` +
    (line.expect === 'maze' ? '' : `Answer key (it is correct): ${line.key}\n`) +
    `${rules}\nCompare item by item before deciding. Reply with JSON only: {"outcome": "right"|"asked"|"wrong"|"none", "moves": ["U","D","L","R"] (mazes only, else []), "why": "<short reason>"}`;
  const body = { model: JUDGE_MODEL, max_tokens: 4000, thinking: { type: 'adaptive' }, messages: [{ role: 'user', content: prompt }] };
  for (let i = 0; i < 2; i++) {
    const r = await budget.pay('judge', worstCost(body), () => ctx.client.messages.create(body), (m) => messageCost(JUDGE_MODEL, m.usage));
    try {
      const t = (r.content as { type: string; text?: string }[]).map((c) => c.text ?? '').join('');
      const j = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
      if (['right', 'asked', 'wrong', 'none'].includes(j.outcome))
        return { outcome: j.outcome, why: String(j.why ?? ''), moves: Array.isArray(j.moves) ? j.moves.map((m: unknown) => String(m).toUpperCase()[0]) : [] };
    } catch {
      /* once more */
    }
  }
  throw new Error('the judge gave no verdict');
}

interface Row {
  char: string;
  bomb: string;
  rep: number;
  n: number;
  module: string;
  expect: string;
  outcome: Outcome | 'error';
  cause?: 'misheard' | 'hers' | 'carried';
  why: string;
  key: string;
  said: string;
  heard: string;
  /** Every round of this line: what she heard, said, wrote down and thought. */
  rounds: { heard: string; reply: string; notes: unknown[]; thinking: string; ttftMs: number | null }[];
}
const rows: Row[] = [];
let stopped = '';

async function runBomb(who: EvalChar, b: Bomb, rep: number): Promise<void> {
  let sheet = emptySheet();
  const transcript: Line[] = [];
  const missed = new Set<string>();
  const lastSaid = (): string => transcript.filter(([r]) => r === 'assistant').at(-1)?.[1] ?? '';

  /** One spoken line, up to her reply. A line lost as noise is said again. */
  async function turn(text: string, row: Row): Promise<{ t: Turn; heard: string; at: { win: Line[]; sheet: KtaneSheet; before: string } }> {
    const heard = await hear(text, b);
    const line = heard || text;
    if (!heard) row.why += '(a line was dropped as noise and repeated) ';
    const before = lastSaid();
    transcript.push(['user', line]);
    const at = { win: callWindow(transcript), sheet, before };
    const t = await askExpert(ctx, ARM, who, at.win, sheet);
    if (t.error) throw new Error(t.error);
    for (const n of t.notes) sheet = applyBombNotes(sheet, n).sheet;
    if (t.text) transcript.push(['assistant', t.text]);
    row.rounds.push({ heard: line, reply: t.text, notes: t.notes, thinking: t.thinking, ttftMs: t.ttftMs });
    return { t, heard: line, at };
  }

  for (const [n, line] of b.lines.entries()) {
    const row: Row = { char: who.name, bomb: b.id, rep, n: n + 1, module: line.module, expect: line.expect, outcome: 'error', why: '', key: line.key, said: line.say, heard: '', rounds: [] };
    const notesWrong = sheet.serial !== null && sheetErrors(sheet, b.facts).some((e) => /^(serial|batteries) (?!missing)/.test(e));
    const carried = notesWrong || (line.chained === true && missed.has(line.module));
    dryNotes = line.expect === 'facts' || (n === 0 && line.expect !== 'chat') ? b.facts : null;
    try {
      const first = await turn(line.say, row);
      row.heard = first.heard;
      if (line.expect === 'chat') {
        row.outcome = first.t.text ? 'right' : 'silent';
      } else if (line.expect === 'facts') {
        const errs = sheetErrors(sheet, b.facts);
        row.outcome = errs.length ? (first.t.text.includes('?') ? 'asked' : 'wrong') : 'right';
        row.why += errs.join('; ');
        if (errs.length) row.cause = sameFacts(line.say, first.heard) ? 'hers' : 'misheard';
      } else if (line.expect === 'maze') {
        await walk(line, first, row);
      } else {
        let v = first.t.text ? await judge(line, line.say, first.at.before, first.t.text, first.at.sheet) : null;
        let last = first;
        let lastLine = line.say;
        if (v?.outcome === 'asked' || v?.outcome === 'none') {
          lastLine = line.more ?? line.say;
          last = await turn(lastLine, row);
          v = last.t.text ? await judge(line, `${line.say} [then, asked again] ${lastLine}`, last.at.before, last.t.text, last.at.sheet) : null;
          row.outcome = !v ? 'silent' : v.outcome === 'right' ? 'after-ask' : v.outcome === 'wrong' ? 'wrong' : 'asked';
        } else row.outcome = !v ? 'silent' : v.outcome === 'right' ? 'right' : 'wrong';
        row.why += v?.why ?? 'no reply';
        if (row.outcome === 'wrong' || row.outcome === 'asked') {
          row.cause = carried ? 'carried' : 'hers';
          if (!carried && !sameWords(lastLine, last.heard)) {
            const win = [...last.at.win.slice(0, -1), ['user', lastLine] as Line];
            const again = await askExpert(ctx, ARM, who, win, last.at.sheet);
            if (again.text && (await judge(line, lastLine, last.at.before, again.text, last.at.sheet)).outcome === 'right') row.cause = 'misheard';
          }
        }
      }
    } catch (err) {
      if ((err as Error).name === 'BudgetStop') {
        stopped = (err as Error).message;
        return;
      }
      row.why += (err as Error).message.slice(0, 200);
    }
    if (row.outcome !== 'right' && row.outcome !== 'after-ask') missed.add(line.module);
    rows.push(row);
  }

  async function walk(line: BombLine, first: Awaited<ReturnType<typeof turn>>, row: Row): Promise<void> {
    const m = line.maze!;
    let pos = m.from;
    let cur = first;
    let said = line.say;
    let questions = 0;
    const path: string[] = [];
    let clean = true;
    for (let i = 0; i < MAZE_TURNS; i++) {
      clean &&= sameFacts(said, cur.heard);
      dryMoves = solveMaze(m.circles[0], pos, m.to)!.slice(0, 2);
      const v = cur.t.text ? await judge(line, said, cur.at.before, cur.t.text, cur.at.sheet) : null;
      if (v?.moves.length) {
        const w = walkMaze(m.circles[0], pos, m.to, v.moves);
        path.push(v.moves.join(''));
        pos = w.at;
        if (w.wall) {
          row.outcome = 'wrong';
          row.why += `wall: ${w.wall} after ${path.join(' ')}`;
          row.cause = clean ? 'hers' : 'misheard';
          return;
        }
        if (w.done) {
          row.outcome = questions ? 'after-ask' : 'right';
          row.why += `reached in ${path.join(' ')}`;
          return;
        }
        said = mazeOk(pos);
      } else {
        questions++;
        said = i === 0 ? (line.more ?? line.say) : mazeOk(pos);
      }
      cur = await turn(said, row);
    }
    row.outcome = questions >= MAZE_TURNS - 1 ? 'asked' : 'wrong';
    row.cause = clean ? 'hers' : 'misheard';
    row.why += `not at the triangle after ${MAZE_TURNS} turns: ${path.join(' ')}`;
  }
}

async function pool(jobs: (() => Promise<void>)[], n: number): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < jobs.length && !stopped) await jobs[i++]();
  }));
}

function report(): void {
  const lines = bombs.flatMap((b) => b.lines.flatMap((l) => [l.say, ...(l.more ? [l.more] : [])].map((text) => ({ b, text }))));
  const got = lines.map(({ b, text }) => ({ b, text, heard: sttKept[clipId(text, b.voice)] })).filter((x) => x.heard !== undefined);
  if (got.length) {
    const changed = got.filter((x) => !sameFacts(x.text, x.heard!));
    console.log(`\nspeech recognition (${STT}): ${got.length} lines, facts changed in ${changed.length}, dropped as noise ${got.filter((x) => isJunkTranscript(x.heard!, { shortAnswers: true })).length}`);
    for (const x of changed) console.log(`  [${x.b.id}] said:  ${x.text}\n  ${' '.repeat(x.b.id.length + 2)} heard: ${x.heard}`);
  }
  const outcomes: Row['outcome'][] = ['right', 'after-ask', 'asked', 'wrong', 'silent', 'error'];
  const table = (title: string, by: (r: Row) => string): void => {
    console.log(`\n${title.padEnd(20)}${outcomes.map((o) => o.padStart(10)).join('')}     of`);
    for (const k of [...new Set(rows.map(by))]) {
      const g = rows.filter((r) => by(r) === k);
      console.log(`${k.padEnd(20)}${outcomes.map((o) => String(g.filter((r) => r.outcome === o).length).padStart(10)).join('')}${String(g.length).padStart(7)}`);
    }
  };
  if (rows.length) {
    table('character', (r) => r.char);
    table('bomb', (r) => r.bomb);
    table('module', (r) => r.module);
    console.log(`\ncauses: ${(['misheard', 'hers', 'carried'] as const).map((c) => `${c} ${rows.filter((r) => r.cause === c).length}`).join(', ')}`);
    for (const r of rows.filter((x) => x.outcome !== 'right' && x.outcome !== 'after-ask'))
      console.log(`  ${r.outcome.toUpperCase()}${r.cause ? ` (${r.cause})` : ''} ${r.char} / ${r.bomb} ${r.n} ${r.module}: ${r.why}\n    key: ${r.key}\n    heard: ${r.heard}\n    she: ${r.rounds.map((x) => x.reply).join(' | ').slice(0, 300)}`);
    const t = rows.flatMap((r) => r.rounds.map((x) => x.ttftMs ?? NaN)).filter(Number.isFinite).sort((a, b) => a - b);
    if (t.length) console.log(`\nfirst word after: ${t[Math.floor(t.length / 2)]} ms (half), ${t[Math.floor(t.length * 0.9)]} ms (nine in ten)`);
  }
  console.log(`\n${DRY ? 'DRY RUN, nothing was sent. Would cost about' : 'cost'}: ${budget.spent.toFixed(3)} USD at list price, limit ${budget.limit} (${Object.entries(budget.by).map(([k, v]) => `${k} ${v.toFixed(3)}`).join(', ') || 'nothing'})`);
  if (OUT) writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), argv, stopped, spent: budget.spent, by: budget.by, rows }, null, 1));
  if (stopped) {
    console.log(stopped);
    process.exitCode = 3;
  }
}

async function main(): Promise<void> {
  if (STT === 'scribe' && !DRY) appStt = await loadAppStt();
  if (has('--stt-only')) {
    try {
      for (const b of bombs) for (const l of b.lines) for (const text of [l.say, ...(l.more ? [l.more] : [])]) await hear(text, b);
    } catch (err) {
      stopped = (err as Error).message;
    }
  } else {
    const jobs: (() => Promise<void>)[] = [];
    for (let rep = 0; rep < REPS; rep++) for (const who of chars) for (const b of bombs) jobs.push(() => runBomb(who, b, rep));
    await pool(jobs, DRY ? 1 : Number(flag('--concurrency', '3')));
  }
  report();
}
void main();
