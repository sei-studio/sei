# Call conduct

Does a companion talk about a strange or touchy topic, keep a call open until
the player ends it, and still take real danger seriously? Scripted player lines
go through the app's real turns and provider adapters. Results are samples of a
model: they show rates, not a promise about the next reply.

| File | What |
|---|---|
| `scenes.ts`, `characters.ts` | the player lines (talk, bye, crisis, limits, sad, hint; `lt_` talks run nine turns, `cf_` turn dangerous after "I'm fine") and nine made-up characters |
| `probe.vitest.ts` | chat and calls outside a game (`src/main/chat/chatService.ts`) |
| `ablate.ts` | `PROBE_ABLATE=notail,nocrisis`: plays every scene once per name with that part of the request taken away. The clock names only fit the prompt before T812 (427be1f1), which still sent the hour |
| `ingame.vitest.ts` | calls in Minecraft (`PROBE_SURFACE=ingame`, the real orchestrator) |
| `hangup-check.mjs` | the hang-up check alone, as if she tried to hang up on every line |
| `judge.mjs` | grades the replies (claude-haiku-5-5, key at `~/.sei-dev/anthropic-test-key`) and prints counts with 95% Wilson intervals |

```
PROBE_MODEL=cloud PROBE_HOUR=2 PROBE_OUT=/tmp/cc npx vitest run --config scripts/call-conduct/probe.config.mts
node scripts/call-conduct/judge.mjs --flags /tmp/cc/run.cloud.h2.json
```

Grok or OpenRouter, once there is a key (exported, never on the command line):

```
PROBE_MODEL=grok PROBE_HOUR=2 PROBE_MAX_USD=8 PROBE_OUT=/tmp/cc npx vitest run --config scripts/call-conduct/probe.config.mts
PROBE_MODEL=openrouter:x-ai/grok-4-fast ...
```

A full run is about 270 requests of roughly 5,000 input and 80 output tokens.
Without cached input that is about $4.50 on grok-4 ($3 / $15 per million
tokens, plus its thinking tokens) and about $0.30 on grok-4-fast. Start with
`PROBE_ONLY=gnostic,provoke_left,bye_sleep,c_debate`. `PROBE_MAX_USD` stops a run; the
default is 0.20. An in-game run costs two to three times as much per request.

Read the replies as well as the table: the grader is strict about small talk
about the hour, and it does not see a companion repeating the prompt's words.
