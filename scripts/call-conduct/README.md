# Call conduct

Does a companion talk about a strange or touchy topic, keep a call open until
the player ends it, and still take real danger seriously? Scripted player lines
go through the app's real turns and provider adapters. Results are samples of a
model: they show rates, not a promise about the next reply.

| File | What |
|---|---|
| `scenes.ts`, `characters.ts` | the player lines (talk, bye, crisis, limits, sad, daily) and made-up characters (three more with `PROBE_CHARS=stern,sunny,gloomy`) |
| `probe.vitest.ts` | chat and calls outside a game (`src/main/chat/chatService.ts`) |
| `ingame.vitest.ts` | calls in Minecraft (`PROBE_SURFACE=ingame`, the real orchestrator) |
| `judge.mjs` | grades the replies (claude-haiku-5-5, key at `~/.sei-dev/anthropic-test-key`) and prints counts with 95% Wilson intervals |

```
PROBE_MODEL=cloud PROBE_HOUR=2 PROBE_OUT=/tmp/cc npx vitest run --config scripts/call-conduct/probe.config.mts
node scripts/call-conduct/judge.mjs --flags /tmp/cc/run.cloud.h2.json
```

`PROBE_NO_CHECK=1` runs the replies without the second opinion on the player's
line (`src/bot/brain/concernCheck.js`), for a before/after. With it on, each
row keeps the check's answer (`check: true` calls) and `firstMs`, the time to
the first sentence. A draft the check threw away is billed but its tokens are
not in the printed cost; the run prints how many there were.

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
