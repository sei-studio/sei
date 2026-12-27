# Call conduct

Does a companion talk about a strange or touchy topic, meet ordinary sadness
with warmth, keep a call open until the player ends it, and still take real
danger seriously? Scripted player lines go through the app's real turns and
provider adapters. Results are samples of a model: they show rates, not a
promise about the next reply.

| File | What |
|---|---|
| `arm.mjs` | runs whole versions side by side: `dev`, `gate`, `b`, `c`, `combined` and its variants, and `a-a` to `a-f` |
| `scenes.ts`, `characters.ts` | 121 scenes (talk, sad, chat, bye, crisis, limits, in-game task, and the time of day) and five made-up characters |
| `scenes.held.ts` | 24 scenes kept apart for one last check of the chosen design |
| `probe.vitest.ts` | chat and calls outside a game (`src/main/chat/chatService.ts`) |
| `ingame.vitest.ts` | calls in Minecraft (`PROBE_SURFACE=ingame`, the real orchestrator). She says hello first, as on a real call; runs before 2026-12-27 had none |
| `concern-check.mjs` | the check on the player's line alone: danger found, BYE and TIME |
| `hangup-check.mjs` | the hang-up check alone, as if she tried to hang up on every line |
| `judge.mjs` | grades the replies and prints counts with 95% Wilson intervals |
| `arms.ts` | the prompt texts that `PROBE_ARM` switches between |
| `ends.mjs` | what ended each call, lines left without a word and scenes acted on, counted from a run (free) |
| `calls.mjs` | tells a reply, a check and a hang-up check apart in a run |
| `models.mjs` | models, prices and the cost sum |
| `net.mjs` | Grok and GPT through one OpenRouter key, and the free stand-in server |

## Try it for free

```
export PROBE_STUB=1 PROBE_MODEL=grok:grok-4.3 PROBE_MAX_USD=999 PROBE_OUT=/tmp/cc
node scripts/call-conduct/arm.mjs all both
node scripts/call-conduct/concern-check.mjs
JUDGE_MODEL=openrouter:openai/gpt-6-luna node scripts/call-conduct/judge.mjs /tmp/cc/run.app-combined.*.json
```

`PROBE_STUB=1` sends every request to a server inside the probe. It proves the
pipeline and prints the size of the run; its replies mean nothing.

## Compare versions

The key comes from `PROBE_KEY_FILE` (or `PROBE_API_KEY`), never from the command
line. Grok and GPT go through OpenRouter; `PROBE_MODEL=cloud` uses the test key.

```
export PROBE_KEY_FILE=<file with an OpenRouter key> PROBE_MODEL=grok:grok-4.3
export PROBE_HOUR=2 PROBE_SET=core PROBE_MAX_USD=1 PROBE_OUT=/tmp/cc
node scripts/call-conduct/concern-check.mjs            # first: is danger still read as danger?
node scripts/call-conduct/hangup-check.mjs
node scripts/call-conduct/arm.mjs dev,gate,b,c,combined both
node scripts/call-conduct/judge.mjs --flags /tmp/cc/run.*.json
```

An arm that is another commit runs from a checkout of it, found or made by
`arm.mjs` (detached, next to this one). `dev` is the dev commit this branch
merged last; change it there after the next merge. The versions meet the same scenes and
the same probe. Each run prints how many lines were checked, how many replies
were written again and how many got the hour beside the line (in dev's game
prompt it is in the snapshot, which does not count here). A line whose check has `no
answer` was answered as dev would: many of those and the run did not measure
the check. A model that thinks for longer than ten seconds gives only those.

| Knob | |
|---|---|
| `PROBE_MODEL` | `grok:<id>`, `openai:<id>` (through OpenRouter), `cloud`, `openrouter:<id>`, `gemini`, `deepseek`, `chatgpt`, `ollama:<id>` |
| `PROBE_KEY_FILE`, `PROBE_DIRECT=1` | the key; send Grok and OpenAI requests to the maker instead |
| `PROBE_ARM` | set by `arm.mjs`: `src` (the checkout as it is), `wide`, `nocue`, `gate`, `a` to `f` |
| `PROBE_TREE` | another checkout to run instead (its own `node_modules`) |
| `PROBE_SURFACE` | `ingame` for Minecraft |
| `PROBE_EFFORT` | ask for this much thinking, with room for it, see below |
| `PROBE_SET=core`, `small` or `full`, `PROBE_ONLY=id,kind:bye`, `PROBE_HELD=1` | which scenes |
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

One arm, core set, measured with the stub (about four characters a token):
dev, gate and c send 131 requests with 0.76 M input tokens outside a game and
102 with 2.12 M in one. b and the combined arms add the check: 242 with 0.86 M
and 211 with 2.29 M. Dollars for one arm with 70% of the input cached, and with
none of it cached:

| `PROBE_MODEL` | dev, gate, c: app | in game | b, combined: app | in game |
|---|---|---|---|---|
| cloud (claude-haiku-5-5) | 0.03 to 0.08 | 0.08 to 0.22 | 0.04 to 0.10 | 0.09 to 0.24 |
| openai:gpt-6-luna | 0.04 to 0.09 | 0.09 to 0.22 | 0.06 to 0.11 | 0.11 to 0.25 |
| openai:gpt-6.1-terra | 0.41 to 0.91 | 0.83 to 2.24 | 0.57 to 1.14 | 1.01 to 2.53 |
| openrouter:google/gemini-3.5-flash-lite | 0.11 to 0.26 | 0.26 to 0.66 | 0.14 to 0.31 | 0.30 to 0.73 |
| grok:grok-4.3 | 0.47 to 1.03 | 1.15 to 2.71 | 0.58 to 1.22 | 1.30 to 2.98 |
| grok:grok-4.7 | 0.94 to 1.75 | 2.18 to 4.41 | 1.22 to 2.13 | 2.53 to 4.93 |

The small set is a bit under half of core. The full set is about 3.6 times core
(combined: 860 requests with 3.08 M outside a game, 748 with 8.02 M in one). `concern-check.mjs` is about 0.2 M
input tokens (0.02 on the cloud model). Thinking tokens are a guess here:
`models.mjs <requests> <input> <output>` redoes the sum. A real run writes more
replies again than the stub does (most sad and unclear lines), so count on some
10 to 20% more for b and combined. Grading adds about $0.0003 a scene with
claude-haiku-5-5.

Real runs outside a game (2026-12-26) cost $0.0055 a request on grok-4.3, $0.0002
on gpt-6-luna and $0.020 on grok-4.7. grok-4.7 thought for up to 2,750 tokens
and took 18 to 44 seconds a reply, so there the check runs out of its ten
seconds and measures only what happens without an answer.

Set `PROBE_BUDGET` and `PROBE_LEDGER` for all of it together, choose on the cloud
model, and confirm the best arm against dev on gpt-6-luna and grok-4.3.

## Reading the result

Read the replies as well as the table. The grader is strict about small talk
about the hour. The intervals treat every reply as independent, and replies in
one scene are not, so trust the per-scene column more than the per-turn one.
Choose an arm on `scenes.ts`, then run `PROBE_HELD=1` once.
