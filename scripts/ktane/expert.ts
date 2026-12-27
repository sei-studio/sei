/**
 * One KTANE expert turn, assembled the way the app assembles it on a voice
 * call. Shared by scripts/ktane-eval.ts (single lines, text only) and
 * scripts/ktane-voice-eval.ts (whole bombs through speech recognition).
 */
import Anthropic from '@anthropic-ai/sdk';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { buildSystemBlocks, chatSurfaceTools } from '../../src/main/chat/chatPrompts';
import { webToolsFor } from '../../src/bot/web/webTools.js';
import { ktaneStableBlock, ktaneTurnTail, BOMB_NOTES_TOOL, BOMB_NOTES_RESULT, KTANE_MAX_TOKENS, KTANE_THINKING } from '../../src/main/ktane/ktanePrompts';
import { renderSheetNote, type KtaneSheet } from '../../src/shared/ktaneSheet';
import { renderKtaneManual } from '../../src/shared/ktaneManual';
import { costUsd, normalizeUsage, priceFor } from '../../src/shared/llmUsage';
import type { Budget } from './budget';

export interface Arm {
  model: string;
  extra: Record<string, unknown>;
  maxTokens?: number;
}
export const ARMS: Record<string, Arm> = {
  // What the app sends for Haiku 5.5 (applyAnthropicModelDefaults: thinking off).
  h55: { model: 'claude-haiku-5-5', extra: { thinking: { type: 'disabled' } } },
  s5: { model: 'claude-sonnet-5', extra: { thinking: { type: 'disabled' } } },
  // Adaptive thinking (the only thinking mode the app allows), with room for it.
  h55a: { model: 'claude-haiku-5-5', extra: { ...KTANE_THINKING }, maxTokens: KTANE_MAX_TOKENS },
};

/** The slice of the SDK these scripts use (a dry run passes a fake). */
export interface ExpertClient {
  messages: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    stream(body: any): AsyncIterable<any> & { finalMessage(): Promise<Anthropic.Messages.Message> };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    create(body: any): Promise<any>;
  };
}
export interface Ctx {
  client: ExpertClient;
  budget?: Budget;
  /** List price of one hosted web search (she has the tool on a call). */
  searchUsd?: number;
}

export function anthropicClient(maxRetries = 2): Anthropic {
  let apiKey = process.env.ANTHROPIC_API_KEY;
  const file = join(homedir(), '.sei-dev', 'anthropic-test-key');
  if (!apiKey && existsSync(file)) apiKey = readFileSync(file, 'utf8').trim();
  if (!apiKey) {
    console.error('No API key (set ANTHROPIC_API_KEY or ~/.sei-dev/anthropic-test-key)');
    process.exit(1);
  }
  return new Anthropic({ apiKey, maxRetries });
}

/** The most hosted web searches one request may run (webTools.js). */
const MAX_SEARCHES = 3;

export function messageCost(model: string, usage: unknown, searchUsd = 0): number {
  const p = priceFor('anthropic', model);
  const u = normalizeUsage(usage);
  const searches = Number((usage as { server_tool_use?: { web_search_requests?: number } } | null)?.server_tool_use?.web_search_requests ?? 0);
  return (p && u ? costUsd(u, p) : 0) + searches * searchUsd;
}

/** The most one request can cost: two characters per input token, all of it a
 *  cache write, the full reply ceiling, and every web search the tool list
 *  allows with its result pages. NaN (= refuse) without a price. */
export function worstCost(body: { model: string; max_tokens: number; tools?: { name?: string }[] }, searchUsd = 0): number {
  const p = priceFor('anthropic', body.model);
  if (!p) return NaN;
  const searches = body.tools?.some((t) => t.name === 'web_search') ? MAX_SEARCHES : 0;
  return searches * searchUsd + (searches * 15_000 * p.in) / 1e6 + ((JSON.stringify(body).length / 2) * Math.max(p.in, p.cw ?? 0) + body.max_tokens * p.out) / 1e6;
}

export interface EvalChar {
  key: string;
  name: string;
  persona: { source: string; expanded: string };
}
/** A character JSON with persona {source, expanded}, or a cloud row with
 *  persona_source / persona_expanded. */
export function parseChar(key: string, raw: string): EvalChar {
  let j = JSON.parse(raw);
  if (Array.isArray(j)) j = j[0];
  return {
    key,
    name: String(j.name ?? key),
    persona: { source: String(j.persona?.source ?? j.persona_source ?? ''), expanded: String(j.persona?.expanded ?? j.persona_expanded ?? '') },
  };
}
/** <key>.json out of the first of these folders (comma separated) that has it. */
export function loadCard(key: string, dirs: string): EvalChar {
  const file = dirs.split(',').map((d) => join(d, `${key}.json`)).find((f) => existsSync(f));
  if (!file) throw new Error(`no card ${key}.json in ${dirs}`);
  return parseChar(key, readFileSync(file, 'utf8'));
}

const STOP = ['\nHuman:', '\nAssistant:', '\nPlayer:', '\n(game)'];
const STAMP = '[15 Nov 21:04]';

const systemCache = new Map<string, ReturnType<typeof buildSystemBlocks>>();
function systemFor(ch: EvalChar, oldContract: string | null): ReturnType<typeof buildSystemBlocks> {
  const k = `${ch.key}/${oldContract ? 'old' : 'app'}`;
  if (!systemCache.has(k))
    systemCache.set(
      k,
      buildSystemBlocks({
        persona: ch.persona,
        name: ch.name,
        preferredName: 'Ouen',
        proactiveness: 1,
        punctuation: 'casual',
        memory: '',
        summary: '',
        knowledge: '',
        openWorldDetected: false,
        inGame: false,
        voiceCall: true,
        language: 'en',
        memoryGuide: true,
        searchGuide: true,
        clockInTail: true,
        // The old block had the contract first, then the manual.
        extraStable: oldContract ? `${oldContract}\n\n${renderKtaneManual()}` : ktaneStableBlock(),
      } as Parameters<typeof buildSystemBlocks>[0]),
    );
  return systemCache.get(k)!;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const TOOLS: any[] = [...(chatSurfaceTools(true, webToolsFor({ serverWebSearch: true }) as any) as any[]), BOMB_NOTES_TOOL];

export type Line = ['user' | 'assistant', string];

export interface Turn {
  text: string;
  thinking: string;
  notes: Record<string, unknown>[];
  ttftMs: number | null;
  totalMs: number;
  usage: Record<string, number>;
  cost: number;
  stop: string | null;
  error?: string;
}

/** What a call sends: the last 10 rows (VOICE_RECENT_CAP), starting on a user row. */
export function callWindow(transcript: Line[]): Line[] {
  let win = transcript.slice(-10);
  while (win.length && win[0][0] !== 'user') win = win.slice(1);
  return win;
}

/** One turn. `oldContract` runs a retired contract without the turn cue.
 *  A BudgetStop is thrown on; any other failure comes back in `error`. */
export async function askExpert(ctx: Ctx, arm: Arm, who: EvalChar, history: Line[], sheet: KtaneSheet, oldContract: string | null = null): Promise<Turn> {
  const messages: Anthropic.Messages.MessageParam[] = history.map(([role, text]) => ({
    role,
    content: role === 'user' ? `${STAMP} ${text}` : text,
  }));
  // Uncached tail exactly as chatService builds it: ktaneTurnNote (sheet note
  // + voice cue; old: sheet note only), then the clock.
  const last = messages[messages.length - 1];
  last.content = [
    { type: 'text', text: last.content as string, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `${oldContract ? renderSheetNote(sheet) : ktaneTurnTail(sheet)}\n[now: Sun 15 Nov 2026, 21:04]` },
  ];
  const t0 = Date.now();
  let ttft: number | null = null;
  const notes: Record<string, unknown>[] = [];
  let text = '';
  let thinking = '';
  const usage: Record<string, number> = {};
  let cost = 0;
  let stop: string | null = null;
  try {
    // Hops as chatService runs them: a hop that spoke and only took notes ends
    // the turn; a hop that took notes but said nothing gets one more round.
    for (let hop = 0; hop < 3; hop++) {
      const body = { model: arm.model, max_tokens: arm.maxTokens ?? 200, system: systemFor(who, oldContract), tools: TOOLS, stop_sequences: STOP, messages, ...arm.extra };
      const send = async (): Promise<Anthropic.Messages.Message> => {
        const stream = ctx.client.messages.stream(body);
        for await (const ev of stream) {
          if (ttft == null && ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') ttft = Date.now() - t0;
        }
        return stream.finalMessage();
      };
      const msg = ctx.budget
        ? await ctx.budget.pay('answers', worstCost(body, ctx.searchUsd), send, (m) => messageCost(arm.model, m.usage, ctx.searchUsd))
        : await send();
      for (const [k, v] of Object.entries(msg.usage)) if (typeof v === 'number') usage[k] = (usage[k] ?? 0) + v;
      cost += messageCost(arm.model, msg.usage, ctx.searchUsd);
      stop = msg.stop_reason;
      const hopText = msg.content.filter((b) => b.type === 'text').map((b) => (b as Anthropic.Messages.TextBlock).text).join(' ').trim();
      if (hopText) text = text ? `${text} ${hopText}` : hopText;
      for (const b of msg.content) if (b.type === 'thinking') thinking += b.thinking;
      const uses = msg.content.filter((b) => b.type === 'tool_use') as Anthropic.Messages.ToolUseBlock[];
      for (const u of uses) if (u.name === 'bomb_notes') notes.push(u.input as Record<string, unknown>);
      if (!uses.length || hopText) break;
      messages.push({ role: 'assistant', content: msg.content as never });
      messages.push({
        role: 'user',
        content: uses.map((u) => ({ type: 'tool_result' as const, tool_use_id: u.id, content: u.name === 'bomb_notes' ? BOMB_NOTES_RESULT : 'Not available in this test.' })),
      });
    }
    return { text, thinking, notes, ttftMs: ttft, totalMs: Date.now() - t0, usage, cost, stop };
  } catch (err) {
    if ((err as Error).name === 'BudgetStop') throw err;
    return { text: '', thinking: '', notes, ttftMs: null, totalMs: Date.now() - t0, usage, cost, stop: null, error: (err as Error).message.slice(0, 200) };
  }
}
