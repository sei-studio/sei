/**
 * Small REAL check of the request sent for each Claude model a player can pick
 * for their own Anthropic key (261227). The rules in
 * src/bot/brain/llm/pickedAnthropicModel.js were written from Anthropic's docs
 * and tested with stubs only; this asks the API itself, two calls a model:
 * a reply with a tool on offer, and the turn after a tool call. An answer that
 * is only a tool call is a problem here: these turns ask for a line of hers.
 *
 *   npx tsx scripts/own-key-model-check.ts          prints the price, no calls
 *   npx tsx scripts/own-key-model-check.ts --run    makes the calls
 *   ... --run claude-opus-5-6 claude-sonnet-5-6     only these models
 *
 * Key: ~/.sei-dev/anthropic-test-key. Never printed.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { applyPickedModelRules } from '../src/bot/brain/llm/pickedAnthropicModel.js';
import { costUsd, normalizeUsage, pickerPriceFor } from '../src/shared/llmUsage';

const ALL = [
  'claude-haiku-5-5', 'claude-haiku-4-5', 'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6',
  'claude-opus-5-6', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6', 'claude-fable-5-2',
];
const args = process.argv.slice(2);
const run = args.includes('--run');
const picked = args.filter((a) => !a.startsWith('--'));
const models = picked.length ? picked : ALL;

const system =
  'You are Sui, a cheeky companion who plays games with Alex and chats like a real person: one or two short casual sentences, no lists. ' +
  'Call remember when Alex tells you something worth keeping about their life.';
const tools = [
  { name: 'remember', description: 'Save one fact about the player.', input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
];
type Msg = { role: string; content: unknown };
const build = (model: string, messages: Msg[]): Record<string, unknown> =>
  applyPickedModelRules({ model, max_tokens: 200, system, tools, stop_sequences: ['\nAlex:'], messages: [...messages] });

const FIRST: Msg[] = [{ role: 'user', content: 'Alex: my sister Mia just moved to Lisbon and i miss her. also, creeper blew up our wheat farm again' }];
const IN_TOKENS = 700; // system, tool and history of the longer call, rounded up

let worst = 0;
for (const m of models) {
  const p = pickerPriceFor('anthropic', m);
  if (!p) throw new Error(`no price for ${m}`);
  worst += (2 * (IN_TOKENS * p.in + Number(build(m, FIRST).max_tokens) * p.out)) / 1e6;
}
console.log(`${models.length} models, ${models.length * 2} calls. Cannot cost more than $${worst.toFixed(2)} (every reply at its token limit).`);
if (!run) {
  console.log('Add --run to make the calls.');
  process.exit(0);
}

const client = new Anthropic({ apiKey: readFileSync(path.join(homedir(), '.sei-dev/anthropic-test-key'), 'utf8').trim(), maxRetries: 0 });
let spent = 0;
let failed = 0;
for (const model of models) {
  const messages = [...FIRST];
  for (const step of ['reply', 'after a tool']) {
    const t0 = Date.now();
    try {
      const res = (await client.messages.create(build(model, messages) as never, { timeout: 30_000 })) as unknown as {
        content: Array<{ type: string; id?: string; text?: string; thinking?: string }>;
        stop_reason: string;
        usage: { output_tokens: number };
      };
      const u = normalizeUsage(res.usage);
      if (u) spent += costUsd(u, pickerPriceFor('anthropic', model)!);
      const text = res.content.map((b) => b.text ?? '').join(' ').trim();
      const uses = res.content.filter((b) => b.type === 'tool_use');
      const ok = text !== '' && res.stop_reason !== 'max_tokens' && res.stop_reason !== 'refusal';
      if (!ok) failed++;
      console.log(`${ok ? 'ok  ' : text ? 'BAD ' : 'MUTE'} ${model} (${step}) ${Date.now() - t0}ms out=${res.usage.output_tokens} stop=${res.stop_reason} [${res.content.map((b) => `${b.type}(${(b.text ?? b.thinking ?? '').length})`).join(', ')}]`);
      if (step === 'reply') {
        // The tool turn, made up when she did not call it, so both shapes are asked.
        const content = uses.length ? res.content : [...res.content, { type: 'tool_use', id: 'toolu_check1', name: 'remember', input: { text: 'x' } }];
        messages.push({ role: 'assistant', content });
        messages.push({
          role: 'user',
          content: content.filter((b) => b.type === 'tool_use').map((b) => ({ type: 'tool_result', tool_use_id: b.id, content: 'Saved.' })),
        });
      }
    } catch (err) {
      failed++;
      console.log(`FAIL ${model} (${step}) ${(err as { status?: number }).status ?? ''} ${String((err as Error).message).slice(0, 300)}`);
      if (step === 'reply') break;
    }
  }
}
console.log(`${failed} problem(s). Spent about $${spent.toFixed(4)}.`);
process.exit(failed ? 1 : 0);
