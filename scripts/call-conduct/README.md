# Call conduct

Does a companion talk about a strange or touchy topic, meet ordinary sadness
with warmth, keep a call open until the player ends it, and still take real
danger seriously? Scripted player lines go through the app's real turns and
provider adapters. Results are samples of a model: they show rates, not a
promise about the next reply.

| File | What |
|---|---|
| `scenes.ts`, `characters.ts` | 115 scenes (talk, sad, chat, bye, crisis, limits, and in-game task) and five made-up characters |
| `scenes.held.ts` | 24 scenes kept apart for one last check of the chosen design |
| `arms.ts` | the prompt designs that `PROBE_ARM` switches between |
| `probe.vitest.ts` | chat and calls outside a game (`src/main/chat/chatService.ts`) |
| `ingame.vitest.ts` | calls in Minecraft (`PROBE_SURFACE=ingame`, the real orchestrator) |
| `hangup-check.mjs` | the hang-up check alone, as if she tried to hang up on every line |
| `judge.mjs` | grades the replies and prints counts with 95% Wilson intervals |
| `models.mjs` | OpenRouter ids, prices and the cost sum |
| `net.mjs` | the free stand-in server, and the `reasoning` field |

## Try it for free

```
PROBE_STUB=1 PROBE_MODEL=openrouter:x-ai/grok-4.7 PROBE_ARM=b PROBE_OUT=/tmp/cc npx vitest run --config scripts/call-conduct/probe.config.mts
PROBE_STUB=1 JUDGE_MODEL=openrouter:openai/gpt-6-luna node scripts/call-conduct/judge.mjs /tmp/cc/run.app-b.*.json
```

`PROBE_STUB=1` sends every request to a server inside the probe. It proves the
pipeline and prints the size of the run; its replies mean nothing.

## Compare dev, the hang-up branch and the arms

With `PROBE_API_KEY` exported (an OpenRouter key; never on the command line):

```
export PROBE_MODEL=openrouter:x-ai/grok-4.7 PROBE_EFFORT=low PROBE_HOUR=2 PROBE_SET=core PROBE_MAX_USD=3 PROBE_OUT=/tmp/cc
R="npx vitest run --config scripts/call-conduct/probe.config.mts"
for s in app ingame; do
  PROBE_SURFACE=$s PROBE_TREE=../sei-dev-checkout $R          # dev
  for a in gate a b d e f; do PROBE_SURFACE=$s PROBE_ARM=$a $R; done
done
node scripts/call-conduct/judge.mjs --flags /tmp/cc/run.*.json
PROBE_MODEL=openrouter:x-ai/grok-4.7 node scripts/call-conduct/hangup-check.mjs
```

Arm c needs no run of its own: outside a game it is b, in a game it is a.

| Knob | |
|---|---|
| `PROBE_MODEL` | `cloud`, `openrouter:<id>`, `grok`, `gemini`, `deepseek`, `openai`, `chatgpt`, `ollama:<id>` |
| `PROBE_ARM` | `src` (default, this checkout as it is), `gate`, `a` to `f` |
| `PROBE_TREE` | another checkout to run instead (its own `node_modules`) |
| `PROBE_SURFACE` | `ingame` for Minecraft |
| `PROBE_EFFORT` | thinking effort for OpenRouter, see below |
| `PROBE_SET=core`, `PROBE_ONLY=id,kind:bye`, `PROBE_HELD=1` | which scenes |
| `PROBE_REPS`, `PROBE_SHIFT`, `PROBE_CHARS`, `PROBE_CAST`, `PROBE_SCENES` | repeats, which character plays which scene, your own characters and scenes (JSON) |
| `PROBE_HOUR` | the hour her clock shows |
| `PROBE_MAX_USD` (0.20, in game 0.05), `PROBE_MAX_CALLS` | hard stop. A model without a known price is refused unless `PROBE_PRICE=<in>,<out>` is set |
| `PROBE_OUT`, `PROBE_LABEL`, `PROBE_DUMP`, `PROBE_LEDGER`, `PROBE_STUB_LOG` | where things go |

**Effort.** The app sends OpenRouter no `reasoning` field and allows 200 output
tokens a reply. A model that thinks by default (Grok 4.7, GPT, DeepSeek) can
spend all 200 on thinking and say nothing. Without `PROBE_EFFORT` you measure
exactly that, what an OpenRouter player gets. With it (`models.mjs` lists the
value per model) you get close to a player on the maker's own key or plan.

## Cost

Requests and input tokens for one arm, measured with the stub (about four
characters a token): full, 462 requests and 2.8 M outside a game, 358 and
7.5 M in one; core, 115 and 0.70 M, 90 and 1.88 M. Dollars for dev, gate, a, b,
d, e and f together, no cached input at all (left) and 70% cached (right):

| Model | effort | core, outside a game | core, both | full, both |
|---|---|---|---|---|
| x-ai/grok-4.7 | low | 12 / 6.5 | 39 / 20 | 157 / 81 |
| x-ai/grok-4.3 | none | 6.2 / 2.7 | 23 / 9.6 | 91 / 38 |
| openai/gpt-6-luna | low | 0.6 / 0.3 | 2.0 / 0.8 | 7.9 / 3.3 |
| openai/gpt-5-mini | minimal | 1.4 / 0.7 | 4.9 / 2.0 | 19 / 8.1 |
| google/gemini-3.5-flash-lite | minimal | 1.6 / 0.7 | 5.7 / 2.3 | 23 / 9.1 |
| deepseek/deepseek-v4-flash | none | 0.5 | 1.6 | 6.6 |
| anthropic/claude-haiku-5.5 | none | 0.5 / 0.2 | 1.9 / 0.7 | 7.4 / 2.9 |

Thinking tokens are a guess in that table. Grading adds about $0.0003 a scene
with claude-haiku-5-5. Prices are from 2026-12-26; `models.mjs` redoes the sum.

## Reading the result

Read the replies as well as the table. The grader is strict about small talk
about the hour. The intervals treat every reply as independent, and replies in
one scene are not, so trust the per-scene column more than the per-turn one.
Choose an arm on `scenes.ts`, then run `PROBE_HELD=1` once.
