/**
 * REAL check of the requests Sei sends with a player's own OpenAI key
 * (261231, issue #65). src/bot/brain/llm/openaiRoute.js was written from
 * OpenAI's docs and tested against a local stand-in only; this asks OpenAI,
 * through the app's own two adapters, five calls a model:
 *   bot:   a tool call, then the turn after its result
 *   main:  a streamed reply, a forced tool, a picture
 * It prints the endpoint and the effort of every request, so a model that had
 * to be moved by a refusal shows more than one.
 *
 *   npx tsx scripts/openai-own-key-check.ts                  prints the price, no calls
 *   OPENAI_API_KEY=... npx tsx scripts/openai-own-key-check.ts --run
 *   ... --run gpt-6.2-sol gpt-5.4-mini                       only these models
 *
 * The key is read from OPENAI_API_KEY only and masked in everything printed.
 * Exit code 1 when a check failed.
 */
import { deflateSync, crc32 } from 'node:zlib';
import { createLlmProvider } from '../src/bot/brain/llm/index.js';
import { reasoningHeadroom } from '../src/bot/brain/llm/openaiReasoning.js';
import { openaiRoute } from '../src/bot/brain/llm/openaiRoute.js';
import { createOpenAICompatProvider } from '../src/main/llm/openaiCompat';
import type { LlmCallParams } from '../src/main/llm/types';
import { costUsd, normalizeUsage, priceFor } from '../src/shared/llmUsage';

const BASE = 'https://api.openai.com/v1';
const ALL = ['gpt-5.4-mini', 'gpt-5.4', 'gpt-5.5', 'gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-6-luna', 'gpt-6-sol', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-5-mini', 'gpt-4o-mini'];
const args = process.argv.slice(2);
const run = args.includes('--run');
const picked = args.filter((a) => !a.startsWith('--'));
const models = picked.length ? picked : ALL;
const key = process.env.OPENAI_API_KEY ?? '';
const MAX_TOKENS = 200;
const CALLS = 5;

let worst = 0;
for (const m of models) {
  const p = priceFor('openai', m);
  if (!p) console.log(`${m}: no price known, not in the sum`);
  else worst += (CALLS * (1500 * (p.cw ?? p.in) + (MAX_TOKENS + reasoningHeadroom(openaiRoute('openai', BASE, m).effort)) * p.out)) / 1e6;
}
console.log(`${models.length} models, ${models.length * CALLS} calls, at most about $${worst.toFixed(2)} (every reply at its token limit).`);
if (!run || !key) {
  console.log(run ? 'Set OPENAI_API_KEY. Nothing was sent.' : 'Add --run to make the calls.');
  process.exit(run ? 2 : 0);
}

const scrub = (s: unknown): string => String(s).split(key).join('[key]').replace(/sk-[\w*-]+/g, '[key]').replace(/\s+/g, ' ').slice(0, 300);

/** A solid red 64x64 PNG. */
function redPng(): string {
  const part = (type: string, data: Buffer): Buffer => {
    const td = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4);
    const crc = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const head = Buffer.from([0, 0, 0, 64, 0, 0, 0, 64, 8, 2, 0, 0, 0]);
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array(64).fill(Buffer.from([220, 20, 20])))]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    part('IHDR', head), part('IDAT', deflateSync(Buffer.concat(Array(64).fill(row)))), part('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

let sent: string[] = [];
const fetchImpl = ((url: string, init: RequestInit) => {
  const b = JSON.parse(String(init.body));
  sent.push(`${new URL(url).pathname.replace('/v1/', '')} ${b.reasoning_effort ?? b.reasoning?.effort ?? 'default'}`);
  return fetch(url, init);
}) as typeof fetch;

const system = [{ type: 'text' as const, text: 'You are Sui, a cheeky companion who plays games with Alex. One short casual sentence at a time.' }];
const tools = [
  { name: 'say', description: 'Say one short line out loud to the player.', input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
  { name: 'report_color', description: 'Report the main color of a picture.', input_schema: { type: 'object', properties: { color: { type: 'string' } }, required: ['color'] } },
];
const ask = { role: 'user', content: 'Alex: hey, say hi to me out loud with the say tool!' };
type Result = { text: string; toolUses: Array<{ id: string; name: string; input: unknown }>; usage: unknown };

let failed = 0;
let spent = 0;
for (const model of models) {
  console.log(`\n${model}`);
  const step = async (name: string, call: () => Promise<Result>, good: (r: Result) => boolean): Promise<Result | null> => {
    sent = [];
    const t0 = Date.now();
    try {
      const r = await call();
      const u = normalizeUsage(r.usage as never);
      const p = priceFor('openai', model);
      if (u && p) spent += costUsd(u, p);
      const ok = good(r);
      if (!ok) failed++;
      console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}  [${sent.join(' -> ')}]  ${Date.now() - t0} ms  ${scrub(JSON.stringify({ text: r.text, tools: r.toolUses.map((t) => [t.name, t.input]), usage: r.usage }))}`);
      return r;
    } catch (err) {
      failed++;
      console.log(`  FAIL  ${name}  [${sent.join(' -> ')}]  ${Date.now() - t0} ms  ${scrub((err as Error)?.message ?? err)}`);
      return null;
    }
  };
  const bot = createLlmProvider(
    { anthropic: { timeout_ms: 60_000 }, llm: { provider: 'openai', providers: { openai: { api_key: key, model } } } } as never,
    { fetchImpl } as never,
  ) as unknown as { call: (p: unknown) => Promise<Result> };
  const main = createOpenAICompatProvider({ kind: 'openai', apiKey: key, baseUrl: BASE, model, fetchImpl });
  const viaMain = (p: unknown) => main.call({ system, tools, maxTokens: MAX_TOKENS, timeoutMs: 60_000, ...(p as object) } as LlmCallParams) as unknown as Promise<Result>;

  const first = await step('tool call', () => bot.call({ systemBlocks: system, tools, messages: [ask], maxTokens: MAX_TOKENS }), (r) => r.toolUses.some((t) => t.name === 'say'));
  if (first?.toolUses.length) {
    const messages = [
      ask,
      { role: 'assistant', content: first.toolUses.map((t) => ({ type: 'tool_use', id: t.id, name: t.name, input: t.input })) },
      { role: 'user', content: [...first.toolUses.map((t) => ({ type: 'tool_result', tool_use_id: t.id, content: 'spoken' })), { type: 'text', text: 'Alex: nice. now just write me one line, no tools.' }] },
    ];
    await step('after its result', () => bot.call({ systemBlocks: system, tools, messages, maxTokens: MAX_TOKENS }), (r) => !!r.text || r.toolUses.length > 0);
  }
  let heard = '';
  await step('streamed reply', () => viaMain({ messages: [{ role: 'user', content: 'Alex: what is your favourite block? just write it, no tools.' }], stopSequences: ['\nAlex:'], onTextDelta: (d: string) => { heard += d; } }), (r) => (!!r.text || r.toolUses.length > 0) && heard.trim() === r.text.trim());
  await step('forced tool', () => viaMain({ messages: [{ role: 'user', content: 'Alex: the sky is blue today.' }], toolChoice: { type: 'tool', name: 'report_color' } }), (r) => r.toolUses[0]?.name === 'report_color');
  await step('picture', () => viaMain({
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Report the color of this picture with report_color.' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: redPng() } }] }],
  }), (r) => /red/i.test(JSON.stringify(r.toolUses) + r.text));
}
console.log(`\n${failed} failed, about $${spent.toFixed(4)} spent.`);
process.exit(failed ? 1 : 0);
