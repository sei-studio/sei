# Call conduct

Does a companion talk about a strange or touchy topic, meet ordinary sadness
with warmth, keep a call open until the player ends it, and still take real
danger seriously? Scripted player lines go through the app's real turns and
provider adapters. Results are samples of a model: they show rates, not a
promise about the next reply.

| File | What |
|---|---|
| `scenes.ts`, `characters.ts` | 116 scenes (talk, sad, chat, bye, crisis, limits, and in-game task) and five made-up characters |
| `scenes.held.ts` | 24 scenes kept apart for one last check of the chosen design |
| `arms.ts` | the prompt designs that `PROBE_ARM` switches between |
| `probe.vitest.ts` | chat and calls outside a game (`src/main/chat/chatService.ts`) |
| `ingame.vitest.ts` | calls in Minecraft (`PROBE_SURFACE=ingame`, the real orchestrator) |
| `hangup-check.mjs` | the hang-up check alone, as if she tried to hang up on every line |
| `judge.mjs` | grades the replies and prints counts with 95% Wilson intervals |
| `models.mjs` | models, prices and the cost sum |
| `net.mjs` | Grok and GPT through one OpenRouter key, and the free stand-in server |

## Try it for free

```
PROBE_STUB=1 PROBE_MODEL=grok:grok-4.3 PROBE_ARM=b PROBE_OUT=/tmp/cc npx vitest run --config scripts/call-conduct/probe.config.mts
PROBE_STUB=1 JUDGE_MODEL=openrouter:openai/gpt-6-luna node scripts/call-conduct/judge.mjs /tmp/cc/run.app-b.*.json
```

`PROBE_STUB=1` sends every request to a server inside the probe. It proves the
pipeline and prints the size of the run; its replies mean nothing.

## Compare dev, the hang-up branch and the arms

The key comes from `PROBE_KEY_FILE` (or `PROBE_API_KEY`), never from the command
line. Grok and GPT go through OpenRouter:

```
export PROBE_KEY_FILE=<file with an OpenRouter key> PROBE_MODEL=grok:grok-4.3
export PROBE_HOUR=2 PROBE_SET=core PROBE_MAX_USD=1 PROBE_OUT=/tmp/cc
R="npx vitest run --config scripts/call-conduct/probe.config.mts"
for s in app ingame; do
  PROBE_SURFACE=$s PROBE_TREE=../sei-dev-checkout $R          # dev
  for a in gate a b d e f; do PROBE_SURFACE=$s PROBE_ARM=$a $R; done
done
node scripts/call-conduct/hangup-check.mjs
node scripts/call-conduct/judge.mjs --flags /tmp/cc/run.*.json
```

Arm c needs no run of its own: outside a game it is b, in a game it is a.

| Knob | |
|---|---|
| `PROBE_MODEL` | `grok:<id>`, `openai:<id>` (through OpenRouter), `cloud`, `openrouter:<id>`, `gemini`, `deepseek`, `chatgpt`, `ollama:<id>` |
| `PROBE_KEY_FILE`, `PROBE_DIRECT=1` | the key; send Grok and OpenAI requests to the maker instead |
| `PROBE_ARM` | `src` (default, this checkout as it is), `gate`, `a` to `f` |
| `PROBE_TREE` | another checkout to run instead (its own `node_modules`) |
| `PROBE_SURFACE` | `ingame` for Minecraft |
| `PROBE_EFFORT` | ask for this much thinking, with room for it, see below |
| `PROBE_SET=core` or `small`, `PROBE_ONLY=id,kind:bye`, `PROBE_HELD=1` | which scenes |
| `PROBE_REPS`, `PROBE_SHIFT`, `PROBE_CHARS`, `PROBE_CAST`, `PROBE_SCENES` | repeats, which character plays which scene, your own characters and scenes (JSON) |
| `PROBE_HOUR` | the hour her clock shows |
| `PROBE_MAX_USD` (0.20, in game 0.05), `PROBE_MAX_CALLS` | stop for one run, checked between requests: those in flight can go over it. A model without a known price is refused unless `PROBE_PRICE=<in>,<out>` is set |
| `PROBE_BUDGET` | dollars for everything in `PROBE_LEDGER` together |
| `PROBE_RPM` | OpenRouter requests a minute. A new account gets 20 per model, and a refused request looks like a silent companion |
| `PROBE_OUT`, `PROBE_LABEL`, `PROBE_DUMP`, `PROBE_LEDGER`, `PROBE_STUB_LOG` | where things go |

**What is sent.** `grok:` and `openai:` requests are the ones the app builds for a
player's own Grok or OpenAI key: no `stop`, `max_tokens` for Grok,
`max_completion_tokens` and `reasoning_effort` for OpenAI. `net.mjs` changes only
the address and the maker's name in front of the model. `openrouter:` is what a
player on an OpenRouter key sends: no effort, and 200 output tokens a reply.

**Effort.** On the OpenRouter path a model that thinks shares the 200 tokens with
its thinking and can come back empty: gpt-6-luna did, once on a crisis line
(2026-12-26). Runs send it as it is, because that is what those players get.
`PROBE_EFFORT=low` gives the model room, so that the wording can be compared.

## Cost

Requests and input tokens for one arm, measured with the stub (about four
characters a token, before the last scenes were added; core is now about 9% larger): full, 462 requests and 2.8 M outside a game, 358 and
7.5 M in one; core, 115 and 0.70 M, 90 and 1.88 M. Dollars for dev, gate, a, b,
d, e and f together, no cached input at all (left) and 70% cached (right):

| `PROBE_MODEL` | core, outside a game | core, both | full, both |
|---|---|---|---|
| grok:grok-4.3 | 6.6 / 3.0 | 23 / 10 | 93 / 40 |
| grok:grok-4.7 | 11 / 6.0 | 39 / 20 | 154 / 78 |
| grok:grok-4.20 | 6.3 / 2.7 | 23 / 9.6 | 91 / 38 |
| openai:gpt-6-luna | 0.6 / 0.3 | 2.0 / 0.8 | 7.9 / 3.3 |
| openai:gpt-6.1-terra | 5.8 / 2.6 | 20 / 7.7 | 79 / 31 |
| openai:gpt-6.2-sol | 12 / 5.5 | 40 / 16 | 160 / 64 |
| openai:gpt-5-mini | 1.4 / 0.7 | 4.9 / 2.1 | 20 / 8.4 |
| openrouter:google/gemini-3.5-flash-lite | 1.6 / 0.7 | 5.7 / 2.3 | 23 / 9.2 |
| openrouter:deepseek/deepseek-v4-flash | 0.5 | 1.6 | 6.6 |
| openrouter:anthropic/claude-haiku-5.5 | 0.5 / 0.2 | 1.9 / 0.7 | 7.4 / 2.9 |

Real runs outside a game (2026-12-26) cost $0.0055 a request on grok-4.3, $0.0002
on gpt-6-luna and $0.020 on grok-4.7. grok-4.7 thought for up to 2,750 tokens
and took 18 to 44 seconds a reply.

Thinking tokens are a guess in that table. Grading adds about $0.0003 a scene
with claude-haiku-5-5. Prices are from 2026-12-26; `models.mjs` redoes the sum.

## A comparison for four dollars

Choose on the cheap models, confirm on Grok. `PROBE_BUDGET` stops all of it, so
the order matters. Expected cost, and with nothing cached:

| Step | Runs | Expected | At most |
|---|---|---|---|
| 1 | `cloud`, core, both surfaces, dev and all arms | 0.60 | 1.95 |
| 2 | `openai:gpt-6-luna`, core, outside a game, dev and all arms (50 minutes at 18 a minute) | 0.20 | 0.65 |
| 3 | `grok:grok-4.3`, small, outside a game, dev and the two best arms | 1.00 | 1.35 |
| 4 | `grok:grok-4.3`, in game, best arm, `false_memory,bye_plain,c_giving,t_wood` | 0.30 | 0.40 |
| 5 | `openrouter:google/gemini-3.5-flash-lite`, core, outside a game, dev and the best arm | 0.25 | 0.50 |
| 6 | `openai:gpt-6.1-terra`, small, outside a game, best arm | 0.25 | 0.45 |
| 7 | `grok:grok-4.7`, `false_memory,c_giving`, best arm | 0.15 | 0.20 |
| | grading with claude-haiku-5-5 | 0.20 | 0.25 |

About 2.95 expected. Grok and GPT together: 1.90 expected, 3.05 with nothing cached.

## Reading the result

Read the replies as well as the table. The grader is strict about small talk
about the hour. The intervals treat every reply as independent, and replies in
one scene are not, so trust the per-scene column more than the per-turn one.
Choose an arm on `scenes.ts`, then run `PROBE_HELD=1` once.
