/**
 * scripts/voice-ttft-probe.ts — time to first text token on a scripted voice
 * call, with the prompt-cache usage of each turn (261221, T764, O5).
 *
 * Builds every turn through the REAL chat-surface assembly, the same way
 * call-cache-probe.ts does (buildSystemBlocks with clockInTail, the stepped
 * voice window, toMessages, the shared tool list, markLastMessageCached +
 * appendUncachedTail(clockTailNote())), then STREAMS the request the way
 * chatService does (Haiku 5.5, thinking disabled, max_tokens 200) and logs
 * the first text delta's arrival, the stream end, and the usage counts.
 *
 * Arms (run side by side, each with its own persona nonce so neither reads
 * the other's cache past block 0):
 *   app      the shipped assembly, cache_control breakpoints as the app sends
 *   nocache  the same request with every cache_control stripped (what the
 *            model costs in time to first token when nothing is cached)
 *
 * The proxy's work (auth, rate-limit buckets, reservation) is not in these
 * numbers: this talks to api.anthropic.com directly with the dev key.
 *
 * All content is synthetic. Key (dev-only): ANTHROPIC_API_KEY env wins, else
 * ~/.sei-dev/anthropic-test-key; never printed.
 *
 * Usage: npx tsx scripts/voice-ttft-probe.ts [--turns 12] [--gap 6] [--arms app,nocache] [--out file.json]
 */
import Anthropic from '@anthropic-ai/sdk';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  buildSystemBlocks,
  chatSurfaceTools,
  markLastMessageCached,
  appendUncachedTail,
  clockTailNote,
} from '../src/main/chat/chatPrompts';
import { toMessages, voiceWindowStart } from '../src/main/chat/transcript';
import { webToolsFor } from '../src/bot/web/webTools.js';
import { callGreetingNote } from '../src/bot/brain/promptLibrary.js';
import { isSilenceFiller } from '../src/bot/brain/silenceFiller.js';
import type { ChatMessage } from '../src/shared/ipc';
import { STOP, CAP, STEP, F1, PERSONA_EXPANDED, MEMORY, PLAYER_LINES } from './call-fixture';

const argv = process.argv.slice(2);
const opt = (n: string, d: string): string => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const TURNS = Number(opt('--turns', '12'));
const GAP_MS = Number(opt('--gap', '6')) * 1000;
type Arm = 'app' | 'nocache';
const ARMS = opt('--arms', 'app,nocache').split(',') as Arm[];
const OUT = opt('--out', '');
const MODEL = 'claude-haiku-5-5';
function key(): string {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  return readFileSync(join(homedir(), '.sei-dev', 'anthropic-test-key'), 'utf8').trim();
}
const client = new Anthropic({ apiKey: key(), maxRetries: 2 });

interface TurnLog {
  turn: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  ttftMs: number | null;
  totalMs: number;
  reply: string;
}

/** Deep copy with every cache_control removed (the nocache arm). */
function stripCache<T>(v: T): T {
  return JSON.parse(JSON.stringify(v, (k, x) => (k === 'cache_control' ? undefined : x)));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function runArm(arm: Arm, nonce: string): Promise<TurnLog[]> {
  const t0 = Date.now();
  const lastMin = F1.messages[F1.messages.length - 1].min as number;
  const history: ChatMessage[] = F1.messages.slice(-30).map((m: { role: 'user' | 'companion'; text: string; min: number }, i: number) => ({
    id: `pre-${i}`,
    role: m.role,
    text: m.text,
    ts: t0 - 3 * 3600_000 - (lastMin - m.min) * 60_000,
  }));
  const tools = chatSurfaceTools(true, webToolsFor({ serverWebSearch: true }) as any[]) as any[];
  const logs: TurnLog[] = [];
  let p = 0;
  for (let turn = 0; turn <= TURNS; turn++) {
    const due = t0 + turn * GAP_MS;
    if (Date.now() < due) await sleep(due - Date.now());
    let note = '';
    if (turn === 0) note = callGreetingNote({ peers: [], plan: null });
    else history.push({ id: `u-${turn}`, role: 'user', text: PLAYER_LINES[p++ % PLAYER_LINES.length], ts: Date.now(), voice: true });
    const system = buildSystemBlocks({
      persona: { source: 'x', expanded: `${PERSONA_EXPANDED}\n\n(probe ${nonce}-${arm})` } as any,
      name: 'Sui',
      preferredName: 'Ren',
      proactiveness: 1,
      punctuation: 'casual',
      memory: MEMORY,
      summary: String(F1.existingSummary),
      openWorldDetected: false,
      inGame: false,
      voiceCall: true,
      language: 'en',
      memoryGuide: true,
      searchGuide: true,
      clockInTail: true,
    } as any);
    const window = history.slice(voiceWindowStart(history, 0, CAP, STEP));
    const messages = toMessages(window);
    markLastMessageCached(messages);
    appendUncachedTail(messages, note, clockTailNote());
    const body: Record<string, unknown> = {
      model: MODEL,
      max_tokens: 200,
      system,
      tools,
      stop_sequences: STOP,
      messages,
      thinking: { type: 'disabled' },
    };
    const req = arm === 'nocache' ? stripCache(body) : body;
    const tq = performance.now();
    let ttft: number | null = null;
    const stream = client.messages.stream(req as any);
    for await (const ev of stream as AsyncIterable<any>) {
      if (ttft === null && ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) {
        ttft = performance.now() - tq;
      }
    }
    const res = await stream.finalMessage();
    const totalMs = performance.now() - tq;
    const u = res.usage as any;
    const text = res.content
      .map((b: any) => (b.type === 'text' ? b.text : ''))
      .join(' ')
      .trim();
    for (const line of text.split(/\n+/).map((l) => l.trim()).filter((l) => l && !isSilenceFiller(l))) {
      history.push({ id: `c-${turn}-${Math.random()}`, role: 'companion', text: line, ts: Date.now(), voice: true });
    }
    const log: TurnLog = {
      turn,
      input: u.input_tokens,
      cacheRead: u.cache_read_input_tokens ?? 0,
      cacheWrite: u.cache_creation_input_tokens ?? 0,
      output: u.output_tokens,
      ttftMs: ttft === null ? null : Math.round(ttft),
      totalMs: Math.round(totalMs),
      reply: text.slice(0, 60),
    };
    logs.push(log);
    console.log(
      `${arm.padEnd(7)} t${String(turn).padStart(2)} in=${String(log.input).padStart(5)} read=${String(log.cacheRead).padStart(5)} ` +
        `write=${String(log.cacheWrite).padStart(5)} out=${String(log.output).padStart(3)} ttft=${log.ttftMs ?? '-'}ms total=${log.totalMs}ms ${JSON.stringify(log.reply)}`,
    );
  }
  return logs;
}

const pct = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN;
};

function summarize(arm: string, logs: TurnLog[]): void {
  const steady = logs.slice(1).filter((l) => l.ttftMs !== null);
  const tt = steady.map((l) => l.ttftMs as number);
  const tot = steady.reduce((n, l) => n + l.input + l.cacheRead + l.cacheWrite, 0);
  const rd = steady.reduce((n, l) => n + l.cacheRead, 0);
  console.log(
    `${arm.padEnd(7)} steady n=${steady.length} ttft p50=${pct(tt, 0.5)}ms p90=${pct(tt, 0.9)}ms ` +
      `read share=${tot ? ((100 * rd) / tot).toFixed(1) : '-'}% avg prompt=${steady.length ? Math.round(tot / steady.length) : '-'} tok`,
  );
}

async function main(): Promise<void> {
  const nonce = Math.random().toString(36).slice(2, 8);
  const results = await Promise.all(ARMS.map((a) => runArm(a, nonce)));
  console.log('');
  ARMS.forEach((a, i) => summarize(a, results[i]));
  if (OUT) writeFileSync(OUT, JSON.stringify(Object.fromEntries(ARMS.map((a, i) => [a, results[i]])), null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
