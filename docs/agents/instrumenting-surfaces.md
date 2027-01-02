# Instrumenting a game or timed surface (REQUIRED)

**Every new game, minigame, or timed surface MUST emit analytics before it
ships.** This is not optional polish. Chess shipped in v0.5.0 with zero
instrumentation and voice calls shipped in v0.4.x the same way, so for three
weeks the dashboard's "minutes" meant *Minecraft only* and the question "is
anyone playing chess?" had no answer from any source: PostHog had no chess
event, and `ledger_consumption` records spend with no surface column, so the
cost could not be attributed either. Fixed 260728.

The contract is two events per surface:

- **`<surface>_started`** — fired when the surface actually opens, with the
  parameters that shape the session (for chess: `player_color`, `ai_elo`,
  `profile_source`).
- **`<surface>_ended`** — fired at the single lifecycle choke point, carrying
  **`duration_ms`**. That key name is load-bearing: the analytics dashboard
  sums playtime with one query across every event in its `SESSION_EVENTS` list
  (`analytics/server.mjs`), so a surface that names its duration field anything
  else is invisible in playtime. Also send `character_id` and an outcome.

Rules that follow from the existing implementations:

- Fire `_ended` on **abandoned/aborted** sessions too, with a `reason` — that
  time was still spent. `chessService.endSession` is the choke point precisely
  because every exit path (resign, draw, checkmate, abandon, engine failure)
  routes through it.
- Emit only **shape, never content**: no board state, no chat text, no persona.
- Use a **lazy `await import('../analytics')` inside a fire-and-forget block**,
  so the module graph and the tests never depend on analytics being
  initialized. `capture()` is already a no-op when uninitialized or opted out.
  260926: chess, Draw! and backseat go through `loadAnalytics()`
  (`src/main/lazyAnalytics.ts`), one cached lazy import. Two separate
  `import('../analytics')` calls in the same tick can resolve to different
  instances under vitest mocking, so a mocked `capture` silently misses the
  second event. Prefer it for new capture sites.
- Then add the new `_ended` name to `SESSION_EVENTS` in the analytics repo
  (`~/slop/sei-studio/analytics/server.mjs`) and a label in `SURFACE_LABEL`
  (`public/app.js`). That is the only dashboard change needed.

Current members: `bot_session_ended` (Minecraft), `chess_game_ended`,
`voice_call_ended`, `draw_game_ended`, `backseat_ended`, `chat_session_ended`.

**`bot_session_ended` says why (260929).** It used to carry no reason, so a
player pressing Stop looked exactly like a kick loop, and 10 of 36 Minecraft
users in a month had sub-minute sessions nobody could explain. It now carries
`reason` (`user_stop`, `companion_quit`, `app_quit`, `account_switch`,
`kicked`, `world_closed`, `disconnected`, `credits_depleted`, `rate_limited`,
`crash`, `error`, `bot_exit`, `unknown`), plus `error_class` when it ended on
an error, `kick_code` for a kick, and `duration_s` beside `duration_ms`. The
supervisor stamps `endReason` (and `kickCode`) on the terminal BotStatus:
`supervisor.stop(id, reason)` for stops, the bot's `summon-stopped` reason for
a companion quit(), and the Minecraft runtime's `fail(message, {endReason,
kickCode})` for post-spawn drops. `src/main/sessionEnd.ts` maps a status to
props (pinned in `sessionEnd.test.ts`). `kick_code` comes from
`kickReasonCode()` in `connect.js`: a vanilla `disconnect.*` key or a fixed
code, never the host's kick text. A session that ended on an error also
fires **`bot_session_failed`** (same props, `duration_s` only, not a playtime
event), the post-join counterpart of `summon_failed`. One overlap is kept on
purpose (dashboards read it): a mid-session crash exit (nonzero exit code
after summon-ready) fires BOTH `summon_failed` with `summon_phase:
'mid_session'` AND `bot_session_failed` with `reason: 'crash'`. A query that
adds the two to count failures must drop one of them, e.g. exclude
`summon_phase = 'mid_session'` from `summon_failed`. Other post-join failures
(kick loops, lifecycle errors) fire only `bot_session_failed`. App quit closes live
sessions in `before-quit` BEFORE the analytics flush (`app_quit`); the
drain's own idle statuses come after the flush and used to be lost. That
flush runs before `supervisor.shutdown()`, so it is bounded
(`ANALYTICS_SHUTDOWN_TIMEOUT_MS`, 2.5s): posthog-node's own default is 30s,
and with PostHog unreachable quit hung that long with the bot still in the
world.

**Why a bot process died (T915).** `bot_session_ended`, `bot_session_failed`
and `summon_failed` carry `crash_code`, `crash_class` and `crash_stage` when the
bot process ended in an error. All three are closed lists
(`src/main/crashCause.ts`), never a message, path or name: an errno (`EBUSY`,
`EPERM`, `EADDRINUSE`, ...) or a kind (`module_load`, `config_parse`,
`json_parse`, `code_error`, `out_of_memory`, `native_crash`, `no_error_output`),
the error's class, and the last boot phase reached (`start` = none, `in_world` =
after the join). The bot sends the raw `{kind, name, code}` with its BOT_CRASH
lifecycle error (`src/bot/crashFacts.js`); main validates it, and reads the exit
code and the output only when the bot could not speak. The player's own bot log
gets the same three values as its last line.

- `exit_code: 1` with Chromium's reason `killed` is NOT an outside kill. Our own
  crash handler exits with 1, and Windows calls every exit code 1 "killed".
  `no_error_output` is the one that points outside the app.
- `character_summoned` is sent after the join, so "died 0.5 s after
  `character_summoned`" is 0.5 s into the world, not into the process start.
- `error_class` of a dead process is decided on the line that names the error.
  The whole tail used to be matched: a bug thrown from a timer became
  BOT_START_TIMEOUT (`Timeout.run` in its stack) until T915, so do not read older
  `mid_session` / `fork` classes as what happened.
- A throw inside a timer or event callback of the body ends the whole bot. New
  watchers catch and log, as `startAutoArmor` does.

**World wait (261130).** A summon into a game whose world is not open waits
for it (BotStatus `connecting` / `stage: 'waiting_world'`, "Waiting for your
world...") instead of failing with LAN_NOT_OPEN / GAME_WORLD_NOT_OPEN, and a
live session whose world closed (`isWorldClosedError`: endReason
`world_closed` on those classes) goes back to waiting and summons again.
Pure loop + cap in `src/main/worldWait.ts`; the supervisor owns the status,
the rejoin (exit handler) and cancellation (Stop aborts the wait via the
summon's `ctl.cancel`). The cap gives up with the old error, `summon_failed`
`pre_gate`, but does not arm the summonGuard block. Events:
`world_wait_started` (`trigger`: summon / world_closed) and one
`world_wait_ended` (`outcome`: joined / gave_up / cancelled / join_failed,
`world_opened`, `wait_ms`, `wait_bucket`, `error_class` on join_failed). The
closed session itself ends as `bot_session_ended` reason `world_closed` with
`rejoin_wait: true` and no `bot_session_failed`. Kicks and other
`LAN_NOT_OPEN` ends are unchanged. Tests set `worldWaitMs: 0` for the old
immediate refusal.

**Minecraft skins made per launch (261227).** `skin_generation`
(`skinGeneration.ts`) is sent once per image REQUEST that went out. A launch
that needed no skin, was refused, or had nothing to send (signed out, no
portrait, not the owner) sends nothing. Props: `character_id`, `trigger`
(`launch` / `button`), `image_made` (the proxy answered with an image, used or
not: count this for paid skins), `outcome` (`generated`, `failed`,
`insufficient_credits`, `daily_limit`, or `superseded` = the player changed
the skin meanwhile and the image was dropped), `gen_ms`, `game_client`. An
image lost on the way back to the app reads `failed` with `image_made: false`.

- **Skins per launch attempt** = `skin_generation` with `trigger = 'launch'`
  and `image_made`, over the player's own Minecraft launches. Those are
  `character_summoned` + `summon_failed` (without `summon_phase =
  'mid_session'`) + `world_wait_ended` with `trigger = 'summon'` and
  `outcome = 'cancelled'`, minus every not-cancelled `world_wait_ended` with
  `trigger = 'world_closed'` (automatic rejoins, which fire the first two
  again). Not in it: an app quit while the setup window or the wait is open.
- **Skins nobody used** = the same events with no Minecraft
  `character_summoned` for that `character_id` within the hour.
- **Was the skin there at the join** = `character_summoned.skin_at_join`
  (Minecraft only): `final`, `making`, `simple` (painted placeholder, nothing
  running) or `none`. A painted skin whose image could not be used reads
  `final` later: its marker is cleared so it is not sent again.
- **What became of `making`** = that run's `game_client`: `waiting` = the
  game's skin request was held and got the result (with `outcome: generated`
  her real skin came seconds after she did); `gave_up` = the hold ran out and
  she wears the painted skin until Minecraft restarts; `none` = the game had no
  request open when the run ended. That is NOT "no skin": the game asked a
  moment after the run ended and got the finished skin, or it never asks (the
  world's host has no skin mod), or it left while waiting.

Two more on a Minecraft `world_wait_ended` (T813, `worldWaitCauseProps` in
`src/main/launcherSeen.ts`), for the players who never open a world:
- `launcher_seen`: launchers running at some point of the wait, as ids from
  a fixed list, sorted and comma-joined (`official`, `curseforge`, `lunar`,
  `prism`, `multimc`, `modrinth`, `atlauncher`, `dawn` (was Feather),
  `badlion`, `gdlauncher`, `ftb`, `technic`, `labymod`, `tlauncher`,
  `sklauncher`), `unrecognised` (only Java ran), or `none`. Match with
  "contains", not "equals". Never a process name or a path. It reads the
  `tasklist` output Sei already takes and starts no listing of its own, so
  it is Windows only, and missing when nothing was read during the wait
  (netstat finds worlds by itself in that session). Seen is not used: some
  launchers start with Windows and sit in the tray. The process names were
  not checked on Windows; a wrong one reads `unrecognised`.
- `discovery`: main's reason for finding no world at the moment the wait
  ended, the same classes as `lan_wait` below. Only when no world opened.

**Why a Minecraft body dropped (261111, 261205).** `mc_session_actions`
counts post-spawn drops: `body_drops`, `body_rejoins`, `drop_<class>`
(`dropClassFor` in connect.js: kick / keepalive / socket / reset / other;
`reset` = a socket error ECONNRESET / ECONNABORTED / EPIPE before nmp's bare
`socketClosed` end), `drop_ping_failed` plus how the 3 liveness pings failed
(`drop_ping_refused` = the LAN port closed, `drop_ping_timeout` = the host
hung), `drop_kick_code` (latest kicked drop, `kickReasonCode`), and
`rejoin_ms_total` / `rejoin_ms_max` (drop to re-spawn of in-process
rejoins). Main adds `host_process` (alive / gone / unknown: is the Java
process that hosted the world still running, `lastLanWorldPid` +
`hostProcessState` in lanWatcher.ts) to `bot_session_ended` reason
`world_closed`, and `host_restarted` (the world came back in a different
process) to `world_wait_ended` trigger `world_closed` when both pids are
known. In 14 days to 261205 every drop without a kick was followed by a
dead ping and the world stayed away 17 s or more, so these fields are what
tells a player leaving the world from a Minecraft crash or hang.

**A model on the player's own computer (261231, T891).** Only on
`provider_kind = ollama`; how it works is in bot-llm-internals.md ("Ollama in
a game"). Every field is Ollama's own number (`/api/ps`, `/api/version`, the
timings in each answer), and one it did not report is absent, never 0.
- `mc_session_actions`: `ollama_num_ctx` (context of the session),
  `ollama_ctx_grows` (each one reloaded the model), `ollama_ctx_over` (requests
  that could not fit and were not answered), `ollama_vram_pct` (share of the
  model in graphics memory), `ollama_model_mb` (in memory, context included),
  `ollama_params_m` (millions of parameters), `ollama_version`,
  `ollama_warmup` (`ok|timeout|error|cancelled|too_small`; absent = the session
  ended before it did), `ollama_warmup_ms`, `ollama_load_ms`,
  `ollama_read_tps`, `ollama_write_tps`, `ollama_turn_est_ms`, `ollama_slow`
  (`no|once|yes|unknown`; `yes` = the player was told, unless they already
  had been about this model), `ollama_unfinished` (lines with no finished
  model call after 45 s), `ollama_late_replies` (answered 20 s or more after
  the line: missed the `unanswered` window, still reached the player).
- `reply_latency`, bot samples: `ollama_load_ms`, `ollama_prompt_tokens`,
  `ollama_cached_tokens` (not read again; needs an Ollama of 2026-09 or
  newer), `ollama_prompt_ms`, `ollama_output_tokens`, `ollama_output_ms`, all
  of the one call that carried the reply. Silent lines have none.
- `ollama_game_notice` `{character_id, reason: slow|unfinished|too_small|loading,
  seconds}`: the player was told. Then `no_key_back_to_sei` with reason
  `ollama_<reason>` = they switched.
- Did it help: `unanswered / player_msgs` and `ollama_late_replies` on ollama
  sessions, split by `ollama_slow`; `ollama_load_ms` on the first replies of a
  session should be near 0. Stardew and DST have the warm-up and the notices
  but no `mc_session_actions`, so only `ollama_game_notice` there.

**Trend counters for the repeat complaint classes (261216, T701).** Three
complaint classes kept coming back after "fixed" ("she doesn't answer",
"she ignores what I ask", "she says she did it but didn't"), so each now has
a per-session number on `mc_session_actions` that can be compared across
releases. Integers only, all present (0) on every event from a bot that has
them, and absent from older bots. No new events, no text, no item or player
names. The old `replied` / `unanswered` counters are unchanged so the series
stays comparable; the new ones sit beside them.
- No reply, strict rule (`brain/actionStats.js`). Under the old rule any
  say() or any started world action answers every waiting line, so a queued
  action from before the line, or a say() held back as a repeat, counted as
  a reply. Under the strict rule a line is answered only by a say() that
  reached chat, or by a world action from the model response that picked the
  line up (the first LLM call started at or after the line's dispatch that
  came back OK, and no later OK call yet). Both must happen within
  `UNANSWERED_MS` (20 s). `replied_strict` / `unanswered_strict` count LINES
  (note `replied` counts answering events, one per say/action that cleared
  any waiting line, so use `player_msgs - unanswered` for an old per-line
  rate). `pending_strict` = lines with no strict reply yet when the snapshot
  was taken (a terminal snapshot: still waiting at the end, like
  `pending_chats`). Strict no-reply rate =
  `unanswered_strict / (player_msgs - pending_strict)`.
- Line mix, computed on the device (`brain/lineShape.js`,
  `lineAudience` in `adapter/minecraft/behaviors/chat.js`):
  `msgs_question` / `msgs_short_ack` / `msgs_yes_no` (line shape, below),
  `msgs_unaddressed` (not named while another companion of this app was
  within 20 blocks), `msgs_other_humans` (another human player was online
  when the line came). `msgs_core` = lines that want an answer: not a bare
  acknowledgement, and named, a routed Sei chat, or unnamed with her the only
  companion near and no other human online (unknown addressing counts).
  `unanswered_core` / `unanswered_strict_core` are the old and strict misses
  among them. Core strict rate = `unanswered_strict_core / msgs_core`; this
  is the number to quote for "she doesn't answer".
- Ignored orders (orchestrator hooks on `setGoal for_player` / `clearGoal` /
  action starts). A player task is a heartbeat goal she wrote with
  `for_player` (the same `(player task)` tag the prompt uses).
  `player_tasks_set` (new task keys; the same task set again is not
  counted). Ends, each task once: `player_tasks_done` (cleared after an
  action for it started: its things in the args, or aimed at the player,
  `tasksOfAction` / `aimsAtPlayer`), `player_tasks_cancelled` (cleared with
  no such action, by the turn that answered a player line: they called it
  off), `player_tasks_dropped` (cleared with no such action on her own turn).
  `player_tasks_open_at_end` = still on the list at the snapshot.
  `player_tasks_superseded` = tasks with no action for them yet when she set
  a goal of her own (once per task; it is also counted when it ends).
  `player_tasks_no_action_60s` = no world action of any kind started in the
  60 s after the asking line; `player_tasks_not_started_60s` = no action for
  this task in those 60 s. A task that ended inside the 60 s is not counted
  in either. Blind spots: an order she never wrote down with setGoal is not
  seen here (it shows up only in the strict reply numbers), and `done` means
  worked on, not verified finished.
- Action honesty proxy (`adapter/minecraft/observers/resultCheck.js`, called
  from executeAction's finally; behaviour and result strings untouched).
  After a success claim from `placeBlock` ("placed X"), `craft` ("crafted N
  X") or `give` ("gave N X ...; you have L X left"), her bag is compared with
  the bag at the action's start: place must leave fewer X (skipped in
  creative, and when no X was in the bag at the start), craft at least N
  more X, give at most L X once slot updates settle (up to 1.5 s, skipped
  if another action starts first). `action_result_checked_{place,craft,give}`
  = claims checked, `action_result_mismatch_{place,craft,give}` = claims the
  bag contradicted. Rate = mismatch / checked. Noise: picking up an item of
  the same name during the action can hide or invent a mismatch.

**Goodbyes can set up the next session (261008, retention fix 2(c)).** Every
goodbye tool (bot `quit_game` / `end_call`, chat-surface `quit_game` /
`end_call`) takes an optional `next_time` field (prompt text in
promptLibrary `NEXT_TIME_FIELD` / `NEXT_TIME_GOODBYE` / `NEXT_TIME_SPOKEN`).
The model works the step into its own goodbye; the host only saves the
field to MEMORY.md as `Plan for next time: <step>` (`src/bot/brain/nextStep.js`,
bot `saveNextStep`, chat `honorNextStep`), and the next greeting (bot FIRST
CONTACT, voice-call greeting note) is told it may bring it up
(`NEXT_TIME_GREETING`). No extra LLM call. Analytics are booleans only:
`bot_session_ended.next_step_hook`, `voice_call_ended.next_step_hook` and
`ended_by_companion`. The goodbye and the end event come from different
processes, so `src/main/sessionGoodbye.ts` holds a short-lived note between
them. A player Stop, player hang-up or world close has no companion goodbye
and reports `false`; a hook set by the goodbye adds `next_step_source:
'companion'`.
In a game she leaves some seconds after `quit_game` (`brain/leaving.js`, see
bot-llm-internals.md). A world that closes in that time is still her goodbye;
a goodbye the player talks her out of saves no plan and is counted in
`bot_session_ended.goodbyes_held` (0 for most sessions; a closing "thanks!"
after which she leaves is not counted). Quitting Sei in that
time ends the session as `companion_quit` (`takeGoodbyeAtQuit`), with no check
for a plan kept for the next launch; the plan is tagged once the bot has saved
it (`tagGoodbyesAfterQuit`).

**Player-ended sessions get the same hook (261011).** Most sessions end with
the player (Stop, closing the world, hanging up), so main runs ONE small
background call after teardown (`src/main/playerEndNextStep.ts`, system text
promptLibrary `PLAYER_END_NEXT_STEP_SYSTEM`) on the session's own provider:
max 150 output tokens, input = the last 16 conversation lines, the game's
goals (`HEARTBEAT[.game].md`) and the MEMORY.md tail; it answers a few-word
plan or `none`, saved with the same `Plan for next time:` line. Covered:
every bot game (closePlaySession on `user_stop` / `world_closed` /
`disconnected`; the bot posts a `{type:'session-digest'}` port message,
`src/bot/brain/sessionDigest.js`, fed by convoMemory's `onLine` tap), an
out-of-game call the player hung up (voice rows of the chat transcript), and
a backseat the player ended (`endBackseat(..., { playerEnded: true })` from
the IPC End handler only). Rules: skipped under 2 min or with fewer than two
player lines and no goal, when offline (remote models), or when
`cloudOverLimit()` (never raises the wall); time-boxed at 15 s
(`providerTimeoutMs` floor for local models); single-flight per character
with a 60 s dedupe; a new session aborts a check running on Ollama; runs as a
scoped turn so an account switch drops the write. Never awaited by teardown.
Analytics are shape only: `next_step_checked {source:'player_end', surface,
game?, saved, outcome}` and `next_step_saved {source:'player_end', surface,
game?}` as follow-ups (the `_ended` event has already gone out). Live check:
`npx tsx scripts/player-end-next-step-probe.ts --reps 3`.

**Game session recaps and saved facts (261113, v0.7 consistency).** A bot
game's play row carries the session-end call's recap (D1), and that call and
every fold also save the durable facts memory does not have yet (D2,
`chat/memoryFacts.ts`). Shape only, never text: `play_recap {character_id,
game, saved, source: 'recap'|'lines'|'none', recap_chars, recap_words, lines,
check_outcome, facts_returned, facts_saved, fact_dupes}` once per bot-game
play row (`playRecap.ts playRecapProps`), and `fold_facts {character_id,
batch, session_rows, returned, saved, dupes}` once per successful fold
(`continuity.ts foldIntoSummary`). `dupes` counts lines memory already had
(normalized text against every entry).

**The Home "up next" strip reads those plans back (261013, T119).** One
strip above the party wall: the first Home companion (wall order) with an
unconsumed `Plan for next time:` under 7 days old, else the first with an
active goal (`HEARTBEAT[.game].md`, also under 7 days), with one button that
reuses the tile launch paths (bot game: gate + `openGame`; backseat game: its
modal; call: `startOrOpenCall`; unknown: the games picker). No plan and no
goal renders nothing. Companions in a game or call are skipped; the x hides a
card for the app session. Rules: `src/main/homeNextStep.ts` (pure +
tested). MEMORY.md does not say where a plan came from and is model-facing,
so main keeps a sidecar `NEXT_STEP.json` in the memory dir: tags (plan text
key -> surface/game, written right after a goodbye plan or a player-end save)
and a `consumedAt` watermark set when a bot session goes online or a call
greeting runs (both greetings are told about the plan). 261107: a text chat
session starting (its first message, `chat/chatSession.ts`) sets it too, but
only for a newest plan tagged `chat` with no game (`consumeNextStep`
`onlySurface: 'chat'`); a game, call, backseat or untagged plan stays until
its own surface runs. No consume event exists for any surface. Only the NEWEST plan
counts: a consumed or expired newest plan never falls back to an older one.
IPC `home:next-steps` + push `home:next-step-changed`; renderer
`lib/homeNextStep.ts`, `useHomeNextStepStore` (cleared on account switch),
`HomeNextStepCard`. Events (shape only): `home_next_step_shown` (once per
card per app session) and `home_next_step_clicked`, both `{character_id,
source: plan|goal, age_hours, surface: game|call|backseat|unknown, game?}`.
Verify with `?dashshot=home&step=plan|call|untagged|goal|long|none`.

**Strip text addressed to the player, and greetings that raise the plan
(261014).** The saved plan is the companion's private note ("ask Alex what
the vet says about Pepper's leg on Thursday"); shown verbatim on the strip it
talked about the player in the third person and kept stale days
("tomorrow"). So every plan writer also produces a short line written TO the
player ("Tell Roger what the vet said about Pepper"): the player-end check
answers two labeled lines, `note:` and `player:` (`PLAYER_END_NEXT_STEP_SYSTEM`,
parsed by `parsePlayerEndReply`; an unlabeled reply still reads as the note
alone), and every goodbye tool has an optional `next_time_for_player` field
(`NEXT_TIME_FOR_PLAYER_FIELD`). The line never goes into MEMORY.md (the model
would read it as a second plan): it rides to main (bot: `nextStepLine` on
`summon-stopped` / `call-end`; chat: `honorNextStep`'s result) through the
goodbye note in `sessionGoodbye.ts` (never analytics) and is stored as `line`
on the plan's tag in `NEXT_STEP.json`. `nextStep.js normalizePlayerLine`
cleans it (drops tomorrow/tonight anywhere and next time/later/today at the
edges, cuts past 60 chars at a clause break, hard cap 90 with an ellipsis;
idempotent, since main runs it again, and a possessive like "tonight's
stream" is left alone). Before storing, `tagLatestPlan` checks it with
`acceptPlayerLine` / `playerLineProblem` against the companion and player
names (`playerLineNames.ts`): a line that opens like a note to self ("ask
how...", "remember to...", "find out..." not followed by the companion's
name), names the player in the third person, or uses I/me/we is dropped.
The card shows the tag's line, else the note as before (old plans, a goodbye
that left the field out, a dropped line). The player-end prompt names the companion with
`nameInSentence` (`src/shared/homeNextStep.ts`), which the card also uses for
"Up next with Red" / "Call Red": an all-lowercase name gets its first letter
raised in those sentences only (the party tile caption keeps it as typed).
Greetings: main reads the OPEN plan (`readPendingPlan`: newest, under 7 days,
unconsumed) before marking it used and hands it over, as init `nextStepPlan`
-> `config._seiNextStepPlan` -> `FIRST_CONTACT({ plan })` for a game, and as
`sendVoiceGreetingTurn(id, peers, { plan })` -> `callGreetingNote` for a
call. With a plan, `nextTimeGreeting(plan)` quotes it and asks for it to be
the main thing the greeting is about (the "only a hint" escape is left out);
`null` means none open and drops the hint entirely, so an old raised plan
still in MEMORY.md is not raised again; `undefined` (CLI, or the supervisor's 1s
plan read timing out) keeps the old soft hint. Two wording traps found live: the cue must not say "the last thing
said" (the call primer's `(silence)` rule keys on it), and must not call the
plan a "note" (collides with the call's "Do not mention this note"); both
made calls answer with `(silence)`. The call greeting now also says it is
never `(silence)`. Probe: `npx tsx scripts/next-step-examples.ts` (10 scripted
sessions, plan reps + greetings, `--greet-only <results.json> --greet-reps 4`)
and `scripts/next-step-examples-strips.ts` (renders the strips via
`?dashshot=home&name=&text=&surface=`). 261014 run: greetings raised the plan
36 of 36 (was 26 of 36; Marv 0 of 4 and Roger 1 of 4 before).

**Plans and goals belong to a game (261020).** Live on v0.6.9-beta.3: a
Minecraft build (a copper bulb lighthouse, discussed in a text chat) showed on
Home as "Get copper for ouen's copper bulb lighthouse" with Play Stardew
Valley. Chat memories had been filed under the last world's header (a Stardew
farm), nothing in a game's seed said memories span games, so the Stardew
session greeted with the plan, setGoal'd it into `HEARTBEAT.stardew.md`, and
the player-end check tagged its plan with the session's game. Now:
- MEMORY.md sections name their game (`## World 2 — Sui Farm (Stardew
  Valley)`, `noteWorld(..., game)`), and app-side writers (chat, voice,
  chess, Draw!, backseat, an out-of-game player-end plan) pass
  `appendMemory(..., { section: 'app' })`, which opens
  `APP_SECTION_HEADER` when the last section is a world. Seed truncation, the
  compactor and the dedupe guard split on any `## ` header.
- Plan lines carry their game: `Plan for next time in Minecraft: ...`
  (`nextStepMemoryLine(step, gameName)`, read back by `parsePlanLine`). The
  player-end check answers a third line, `game:` (a game or `none`), decided
  from the step, not the session (`resolvePlanPlace`); its memories are
  grouped under their section headers (`memoryEntries`), which is what lets
  it tell Minecraft copper from Stardew copper (live probe: 0 of 4 right
  without the headers, every labeled answer right with them).
- `readPendingPlan` / `consumeNextStep` take `{ game }`: a game session
  neither greets with nor consumes a plan for another game.
- Game seeds say memories span games and another game's plans stay there
  (`memoryGameScope`, `chatContinuityGameScope`, heartbeat header names the
  game); setGoal's description says a goal is for the current game and to
  start with a headline that leaves the player's name out. Prompt only, no
  matcher. Unverified live in Stardew. Old data is not migrated: an existing
  wrong goal in `HEARTBEAT.stardew.md` still shows until cleared.
- Goodbye plans name their game too: quit_game, end_call (bot) and the chat
  end_call take `next_time_game` (`NEXT_TIME_GAME_FIELD`, static text),
  parsed by `parsePlanGameField` (a whole id, name, leading part of a name
  or short name like MC/DST; a short answer starting with none is `none`;
  "craft" or "Minecraft Dungeons" is no game). Main tags the ledger with
  `goodbyePlanPlace`: a named game wins; `none` drops the game (Home shows
  the picker); a missing field keeps the in-game session's game and leaves a
  call plan unscoped. The memory line's label follows the same rule (bot
  end_call `saveNextStep(..., { call: true })`, chat quit_game `liveGame`
  from main's `sessionGame`). A game session
  that loads an unscoped or other-surface plan (`readPendingPlanFor`,
  `notForGame`) greets with it as something to talk about, not a task to
  start (`nextTimeGreeting(plan, { notForGame })`). The player-end parser only
  splits a run-on reply at a later label in order (`note`, `player`, `game`),
  and at `game:` only when the rest is an exact game or `none`, so a step
  like "play the board game: Catan" stays whole. Live Haiku probe of the
  field (forced tool, 16 runs: MC plan quit from Stardew, Stardew plan, MC
  plan on a call, non-game call plan): 16 of 16 right.

**Sessions an app quit ended get the check on the next launch (261013,
T120).** Quit (window close on Windows, Cmd-Q, app quit with a bot or call
live) has no time for an LLM call, so it never ran the player-end check
(live 0.6.8: 3 of 73 session ends had a hook). `src/main/quitNextStep.ts`
splits it across the quit. In before-quit, `closePlaySession` with reason
`app_quit` (skipped when a goodbye already ended it) and `persistCallsForQuit`
(out-of-game calls that connected, `callState.liveCallsNow`) write
`PENDING_NEXT_STEP.json` to the character's memory dir: synchronous
mkdir + write + rename of a few KB, try/catch, no network or await, so it
cannot delay or break quit. A game keeps its session digest (refreshed by
the final digest the bot posts while `supervisor.shutdown()` drains it,
`refreshQuitDigest`); a call keeps only its window (its lines are voice rows
in the transcript). Sessions under 2 min write nothing. On the next launch
(`LAUNCH_DELAY_MS` 10 s after bootstrap, and after every scope switch via
`initProfileScope({ onScopeSwitched })`) each pending file in the active
profile runs through `startPlayerEndNextStep` (same gates: trivial, offline,
over limit, local time box, scoped turn; plus a cloud backend needs a
signed-in session first, else the file waits), saves + tags the plan and
notifies Home. Deleted after any answer; kept for up to 3 launches when the
check failed (offline / error / timeout), kept as is when busy or cancelled.
Dropped unrun after 7 days, or when a newer session with the character
started (game online / call greeting this run, `noteNewSessionForQuit`, or a
later bot-game play / call row in the transcript); such a check in flight is
aborted on any provider (`yieldAlways`). Events: the same
`next_step_checked` / `next_step_saved` with `source: 'app_quit'` and
`late_hours`. Not covered: a crash or force-kill (nothing runs at exit), and
on macOS a call whose window was closed earlier still counts as live at the
later Cmd-Q (its duration is overstated; the lines are right).

**Every session end reports its next step (261107, O2 reach).** Only 12% of
10-05..10-27 installs had a `next_step_saved`, mostly because the check
shipped in stable 0.6.9 (10-24): earlier installs never ran it. On 0.6.9+
the gaps were Stardew/DST (closing the game arrived as `error` /
GAME_WORLD_NOT_OPEN, never `world_closed`), calls ended by closing the
window (main closes them in `sweepVoiceCalls`; on Windows the window's
`closed` fires before before-quit, so `persistCallsForQuit` found no live
call either), and every skip being invisible (the event only fired when the
model was called). Now:
- The Stardew and DST runtimes pass `{ endReason: 'world_closed' }` for a
  live world that closed (as Minecraft does), so the check runs.
- `src/main/nextStepReach.ts` (pure, tested) routes each end:
  `gameEndRoute` (check / persist for the next launch / goodbye /
  not_covered) and `mainClosedCallRoute` (window close: check now on macOS,
  persist elsewhere; app quit: already persisted; account switch, renderer
  gone or reload: not_covered). `endCallsForAccountSwitch` hands each closed
  call to `onClosed` for this.
- `next_step_checked` goes out once per session end on every surface, with
  `reached_model` and `duration_s`. Check outcomes: saved, none, trivial,
  offline, over_limit, busy (dedupe), timeout, error, no_character
  (cancelled still sends nothing). Ends that ran no check
  (`reportNextStepNotRun`): goodbye (`saved` = it left a plan), in_game (a
  call during a game), deferred / trivial (app quit, run or not on the next
  launch), not_covered + `end_reason` (backseat ends other than the player's
  End, game kicks / crashes / credit stops, chat idle / quit, chess, Draw!).
  Count checks with `reached_model = true` to compare with older data.
- A companion goodbye plan also sends `next_step_saved {source:'companion'}`,
  so `next_step_saved` counts every plan source.
Not covered, by choice: chess and Draw! (a check there would be a new LLM
call for free users), DST final death, companion goodbyes without a plan, and
calls lost to an account switch or a renderer crash.

**Text chat gets the check when it costs Sei nothing (261107, O2).** The chat
memory fold (`continuity.ts`) is not a session-end call: it runs per 50-message
batch and never sees the newest 50, so it cannot carry the plan. Instead
`src/main/chatNextStep.ts` runs the same player-end check on a chat end, with
`surface: 'chat'`, activity `a text chat`, lines = the typed transcript rows
in the session window (`chatDigestFromRows`), and two extra input gates:
`minPlayerLines` 4 (`CHAT_MIN_PLAYER_MESSAGES`) and `skipOnFreeCloud`. The
gate (`PlayerEndDeps.freeCloud`) passes BYOK, Ollama and other local models,
the ChatGPT plan, and paid plans (quest / party spend their own allowance);
the cloud free plan, signed out, or a plan read that fails or takes over 5 s
is skipped and reported as `outcome: 'not_covered', skip_reason:
'free_cloud'`. Routing (`chatEndRoute`): idle end = check in the background
(endChatSession never waits on it); quit = `PENDING_NEXT_STEP.json` with
surface `chat`, checked on the next launch through the same gate; account
switch = not_covered. A new chat session yields a local-model check. Plans
about a game are tagged with that game; others are tagged `chat`, and the
Home card's button is "Message {name}" (opens the chat). Probe:
`npx tsx scripts/chat-next-step-probe.ts --reps 3` (16 chats, 261107: saved
17 of 24 on chats with a plan, 0 of 24 on small talk; misses were "ask how X
went" chats). Not done: a chat plan is not marked used by the next chat.

**Forge/NeoForge hosts are blocked before summon (260929).** Only on STRONG
evidence: the status ping's forgeData/modinfo (`forgeModCount != null`) or an
explicit launch target on the host command line (`LanHost.forgeLaunchTarget`,
`hasForgeLaunchTarget()` in hostClient.ts). Forge classified from a weak
cmdline substring alone gets the soft `'modded'` warning so a misread never
locks anyone out. The one check is `forgeHostBlock()` in `src/shared/ipc.ts`,
used by all three entry points: the Summon button (`lanHostWarning() ===
'forge'` opens the blocking `LanHostWarningModal`, no "Summon anyway"), the
chat `launch()` tool (`resolveLaunch` returns a relayable note and never
summons) and the supervisor pre-gate (error `FORGE_HOST_BLOCKED`, backstop for
the voice launch honors; `SEI_FORGE_HANDSHAKE=1` bypasses it). Each refused
attempt is counted exactly once. The button and the `launch()` tool fire
**`summon_blocked`** (`character_id`, `game`, `reason: 'FORGE_HOST_BLOCKED'`,
`loader`, `host_client`, `path`: `button` / `chat` / `voice`, props built by
`summonBlockedProps()` in shared/ipc.ts; the tool fires at most one per turn),
and neither reaches the supervisor. A refusal at the supervisor pre-gate (the
voice idle/react launch honors, or a stale renderer host) fires only the
existing `summon_failed` with `summon_phase: 'pre_gate'` and `reason:
'FORGE_HOST_BLOCKED'`. All Forge attempts = `summon_blocked` + that
`summon_failed` slice. The retry guard
block for that class is released as soon as the LAN host stops being a blocked
Forge host. Quilt and Fabric with foreign mods keep the soft `'modded'`
warning. A join TIMEOUT (ready phase, or the bot's connect guard) on a
Forge-family host (`isForgeFamilyLanHost()`: Forge/NeoForge on any evidence,
or an unclassified host with Forge ping data) is reported as
`MODDED_HOST_REJECTED` with `reclassified_from: 'BOT_START_TIMEOUT'` on
`summon_failed`, so the player gets ModdedHostModal instead of generic timeout
copy. Timeouts on Fabric with foreign mods and on Quilt stay plain
`BOT_START_TIMEOUT`: those hosts often do let a vanilla client in. `character_summoned` carries `host_client`.

**Online-mode and Fabric kicks (261007).** A plain Open to LAN world lets
an offline client in (the integrated server logs "Failed to verify username
but will let them in anyway"), so a `multiplayer.disconnect.unverified_username`
kick means a server with online-mode on or a mod that enforces it. connect.js
`isOnlineModeRejection` flags it, and runtime.js fails on the FIRST kick as
`ONLINE_MODE_REJECTED` (kick_code `unverified_username`), routed to the
generic game-error popup with the server.properties / LAN-mod fix. It used to
retry three times and end as LAN_NOT_OPEN. The Fabric API registry-sync kick
("requires Fabric Loader and Fabric API ... namespaces may be related") is
humanized as Fabric, not Forge, and names the mods (`fabricKickNamespaces`);
ModdedHostModal reads both back from the status message. Xaero's Minimap and
World Map were the named mods in both 0.6.7 cases. Since T615
(`fabricRegistrySync.js`, 0.7.2) the bot answers that sync, so those worlds and
most Fabric content mods let it in, and the copy no longer names map mods as a
cause (261231, T860). Still refused: a Fabric world whose mods move vanilla ids
(Sei hangs up itself, and the names in its message are the world's mods, not
the cause), mods with their own client check, and Forge/NeoForge. Quilt is
untested.

**Text chat counts too (260801).** Chat was the last surface with no
instrumentation at all, so playtime meant "everything except the thing people
do most" and a user who only ever texted had an empty character list on the
dashboard. `src/main/chat/chatSession.ts` models a session as a run of messages
closed by a 5 minute idle gap, NOT as ChatScreen mount/unmount: a chat window
left open in the background is not playtime, and the chat screen HOSTS the
other surfaces, so mounted time would double-count every chess game, Draw!
round and call against the chat clock. The overlap is excluded structurally —
`noteChatMessage` is called from exactly one place in the `chat:send` handler,
past the point where chess and Draw! have declined the message and with
`inCall` false, so a line typed into a live game or spoken on a call is only
ever counted by that surface. `duration_ms` spans first message to LAST
message, never the idle tail, so a one-message session honestly reports 0 ms
and `messages` carries the shape. `endAllChatSessions()` runs on `before-quit`
BEFORE `shutdownAnalytics()`, because quitting mid-conversation is the normal
way a chat ends.

**`reply_latency`: how long the player waits for a reply (261106, retention
O2 item 6).** One event per SAMPLED player turn, props `{surface: chat|voice|
minecraft, path: app|in_game, ms, outcome: replied|silent|error|aborted,
turn_index_bucket: first|2-5|6+, sample_rate: 1|10, via?: say|action}`
(`via` on minecraft only; `backend` / `ai_provider` come from commonProps).
`ms` is raw, like every other duration. Sampling lives in ONE place,
`src/main/replyLatency.ts`: turns 1-5 of a session always, then only every
tenth turn (10, 20, ...) with `sample_rate: 10`, so each bucket has a single
rate and per-bucket percentiles need no weighting. Sampled per turn rather
than rolled up per session on purpose: percentiles do not merge across
sessions, and a roll-up is lost when a session never closes cleanly. Clocks:
- chat (main, `chat:send` in ipc.ts, at the `noteChatMessage` choke point,
  turn = the chat session's message number): handler entry to the first
  companion bubble handed to the renderer (the early line before a web lookup
  via `emitReply`, else the returned reply). Empty replies = silent,
  `CHAT_ABORTED` = aborted, a rejection = error. Realistic-typing pacing is
  not included. A routed send records nothing here; the bot times it.
  Chat phases (261125, O5), app path only, integer ms from the same handler
  entry, each absent when the turn never got there (`CHAT_PHASE_KEYS` in
  replyLatency.ts, stamped through `ChatDeps.markPhase`): `prompt_start_ms`
  (routing checks, character + config read, the player's row written),
  `lan_check_ms` (the fresh world-detection pass finished; it runs alongside
  the prompt build, `ChatDeps.lanReady`), `prompt_built_ms`,
  `provider_ready_ms` (session read, SDK client, the ChatGPT plan's model
  lookup), `llm_request_ms`, `llm_first_token_ms` (streaming transports only:
  typed chat streams only on the ChatGPT plan, so it is absent on cloud and
  BYOK, where `llm_response_ms - llm_request_ms` is the whole model round
  trip), `llm_response_ms` (the response that carried the first shown
  bubble) and `llm_calls` (a COUNT of LLM round trips before it: tool hops).
  `ms - llm_response_ms` is our post-processing. The llm_* keys mean the same
  as on voice, but `ms` does NOT: chat ends when the whole reply is back
  (typed chat never streams its bubbles), voice at the first audible sample
  of the first streamed sentence, after TTS. Compare llm_* phases across
  surfaces, never `ms`. Samples from before 261125 also waited for the whole
  LAN pass up front, and a no-world pass usually held 700 ms on a ping
  timeout (mcPing now fails fast on a closed socket), so chat `ms` drops
  across that build. Through 0.7.3 a Windows no-world pass still held
  ~700 ms on a listener that never answers (lan_check_ms p50 740 ms); since
  261213 the chat pass skips known silent listeners (lanWatcher.ts), so
  lan_check_ms drops again across that build. 261226 (T810): what was left
  on the 0.7.5 betas was slow port listings (some machines a steady
  350-450 ms) and ports the silent memory never held on to (one machine
  alternating 60 / 770 ms), so the pass now waits only for what could be a
  world (lanWatcher.ts `checkForChat`) and `lan_check_reason` (`LAN_WAITS`,
  app path only) says why it took its time: `quick` (within 150 ms),
  `no_java` (cut off at 150 ms, Windows has no Java process), `slow_listing`,
  `port_silent`, `world_host`, `list_failed`, `other`. Offline measurement:
  `SEI_LATENCY_HARNESS=1 npx vitest run src/main/chat/chatLatency.harness.test.ts`
  (add `HARNESS_KEEPALIVE=1` for the connection-reuse case).
- voice (renderer, `lib/voice/replyClock.ts`, wired in `useVoiceStore`):
  `dispatchUserTurn` (the STT final) to the audio queue's `onAudible`. Turn =
  utterance number in the call. A new utterance or hang-up before audio =
  aborted; all off-game sends returned with nothing queued (plus a 1.5 s IPC
  grace) = silent; the director exhausting its retries, or a queued line that
  never played by the 45 s give-up timer = error; nothing at all by then =
  silent. Sent via `sei.track('reply_latency', ...)`; main's analytics:track
  handler rebuilds it from closed enums (`sanitizeRendererReplyLatency`) and
  samples it. Typed mid-call messages are not timed on any surface.
  Voice phases (261123, O5): the voice sample also carries where the wait
  went, integer ms from the same dispatch, each absent when the turn never
  got there: `speech_end_to_final_ms` (the player's last voiced mic frame to
  the dispatch: end-of-speech silence + STT + echo gate, the wait BEFORE
  `ms` starts; from the dictation span's `speechEnd`), `llm_request_ms` and
  `llm_first_token_ms` (main's wall-clock stamps, sent once on the first
  streamed line as `SpokenLineContext.replyTiming`), `line_queued_ms` (first
  line handed to TTS) and `tts_first_chunk_ms` (its first audio bytes in the
  renderer; not on Kokoro). `ms - tts_first_chunk_ms` is decode and playback
  start. In-game turns have no llm_* phases. A bad phase is dropped alone,
  never the sample. The client's own share can be measured offline with
  `SEI_LATENCY_HARNESS=1 npx vitest run src/main/chat/voiceLatency.harness.test.ts`
  (real main pipeline, local proxy stand-in with fixed delays).
  Group calls (261230, T871), only with two or more companions on:
  `companions` (how many) and `asked_first` (`named` = one companion's name in
  the line decided the order, so the others were asked after her; `everyone` =
  all at once). A line nobody answered is `outcome: silent` with these set; it
  is known only once the turns of those who waited are over. Neither says
  which name or what was said.
  Backseat split (261215, T696; same scale, ms from the dispatch, absent when
  not reached): `frames_ms` (the renderer's grid composite for the line came
  back), `tick_sent_ms` (tick handed to IPC once the composite and the
  screen-audio flush, which run side by side, are both done),
  `tick_received_ms` (main got it), `llm_request_ms`, `llm_response_ms` (the
  reply arrived; Backseat does not stream its text, so this is the whole
  reply generated and there is no `llm_first_token_ms`), `line_sent_ms`
  (main pushed the first line, after its chat row was written; also on the
  app path, where `line_sent_ms - llm_first_token_ms` is the first sentence).
  Counts on Backseat (`VOICE_COUNT_KEYS`, integers, never clamped):
  `image_count`, `image_bytes_total` (base64 characters of the request's
  images, i.e. the upload), `input_tokens` (uncached), `cache_read_tokens`,
  `output_tokens`. Main's stamps ride on the first line's
  `SpokenLineContext.replyTiming` (`SpokenReplyTiming`), only for a spoken
  player line (a tick with `mic`), matched on the turn tag
  (`takeLineTiming` in backseatService.ts); the renderer's two come from
  `sendUserTick`'s `onStage` into `replyClock.stage`.
  Since 261220 Backseat streams its reply (sentence by sentence after the
  private look note), so a streamed turn has `llm_first_token_ms` and its
  first line can go out before `llm_response_ms` (then absent).
  Backseat split, part 2 (261225, T796): `ms` on `path: 'backseat'` is the
  same clock as every voice path: `dispatchUserTurn` (the player's STT final
  dispatched) to the first AUDIBLE sample of any non-ambient companion clip
  on the call. Every sample is a player's spoken line by construction (her
  own screen lines never start or stop it), so no trigger field is needed;
  instead: `line_from` (every voice path; `backseat` | `app` | `none`: whose
  main stamps the first queued line carried. `app` on a backseat sample =
  another companion on the call answered first, and the llm_* phases are
  its own; `none` = no stamps, e.g. an in-game line, the opening look, an
  older turn's line). Before 0.7.5-beta Backseat stamped nothing, so the few
  0.7.3/0.7.4 backseat samples with an `llm_request_ms` of ~25 ms were that
  `app` case, not Backseat's request. `turn_in_flight` (`none` | `screen` |
  `player`): what Backseat's loop was running when main got the tick (a
  running turn is preempted). `seen_note_ms` (offset; streamed turns): the
  private look note closed in the stream, so `seen_note_ms -
  llm_first_token_ms` is the note and `line_sent_ms - seen_note_ms` the first
  sentence. `llm_model_ms` (DURATION) and count `llm_calls`: LLM requests of
  the turn (its own call, a web lookup's follow-up, the control intent
  check) and their in-flight time between the tick reaching main and the
  first line's push, as on the bot and typed chat (`timeModelCall` in
  backseatService.ts). `screen_stt_flush` (`skipped` | `settled` |
  `timeout`) and `screen_stt_flush_ms` (DURATION): the screen-audio
  transcript flush that runs beside the composite and holds the tick
  (USER_STT_FLUSH_WAIT_MS, 400 ms); `tick_sent_ms - frames_ms` > 0 is that
  flush outlasting the composite. `screen_stt_lead_ms` (261228, T843;
  DURATION): how long before the tick the pass covering the player's speech
  had started, absent when none had; `timeout` with a flush of ~0 ms means
  that pass had used up its wait, so the tick left without it.
  `own_voice_wait_ms` (261228, T843; every voice path; DURATION, 0 = none):
  the turn's first line had its audio and waited in the queue behind another
  clip; `own_voice_wait_on` (`answer` | `comment` | `other`): what was playing
  then (her answer to an earlier line or her opening, a line she said on her
  own, another companion). It is time she was talking, not silence, and it is
  inside `ms` when `line_queued_ms` is there. An answered sample WITHOUT
  `line_queued_ms` ended on the next sentence of an older answer, so its `ms`
  is too short; it still gets the wait of its own answer (and is sent then,
  so `timestamp - ms` is not its dispatch). Offline:
  `SEI_LATENCY_HARNESS=1 npx vitest run src/main/backseat/backseatLatency.harness.test.ts --reporter=verbose`
  (the real turn and reply clock against a streaming stub model; prints
  main's share and a sample event).
  End-of-speech split (261218, T715; every voice path, app, in_game and
  backseat; DURATIONS, not offsets; `lib/voice/sttTiming.ts`): the
  utterance carries a `SpeechTiming` from dictation.ts on its span.
  `endpoint_wait_ms` (silence hang to the end-of-utterance decision) +
  `stt_wait_ms` (transcript wait after it; 0 when an eager pass already
  answered) + `continue_hold_ms` (slow-speaker hold) + `echo_gate_ms` +
  `filler_hold_ms` (store filler hold and bookkeeping) add up exactly to
  `speech_end_to_final_ms`; a stage never stamped is absent and the next
  carries its time. Not summed: `stt_request_ms` (the raced pass),
  `stt_eager_lead_ms` (sent this long before the endpoint), `stt_local_ms`,
  `stt_cloud_ms`, main's `stt_cloud_encode_ms` / `stt_cloud_setup_ms` /
  `stt_cloud_upstream_ms` (voice:stt `timing`), `stt_audio_ms`, counts
  `stt_upload_bytes` and `stt_local_queued`, and `stt_provider`
  (`STT_PROVIDERS` in shared/ipc.ts); since 261222 (T774) also
  `stt_upload_format` (flac | wav, the cloud leg's body) and
  `stt_flac_fallback` (a FLAC route sent this clip as WAV). A barge-committed turn has no
  `speech_end_to_final_ms`, so no split either.
- minecraft (bot, `brain/actionStats.js`, minecraft sessions only): a timed
  player line (`notePlayerChat`) to the say() or started world action that
  answers it (same events as the existing `reply_ms_total`, decision time,
  not the paced send). Unanswered after `UNANSWERED_MS` (20 s) = silent, or
  error when an LLM error came after the line; a line still waiting at a
  terminal lifecycle = aborted (`abandonPending`). Posted per turn as
  `{type:'reply-latency', origin, turn, ms, outcome, via}`; botSupervisor
  re-validates it (`parseBotReplyLatency`). `origin: 'app'` (a Sei chat
  routed in by `deliverSeiChat`) is reported as surface `chat`, path
  `in_game`; voice lines reaching the bot are not timed there (the voice
  clock owns calls).
  Minecraft phases (261126, O5), on every bot sample (game and routed app
  lines; `BOT_PHASE_KEYS` in replyLatency.ts), integer ms from the line, each
  absent when the turn never got there: `dispatch_ms` (the brain picked the
  line up: handleDispatch, or handlePreempt's claim of a line arriving
  mid-turn), `llm_request_ms` (first model call started at or after the
  line), `llm_last_request_ms` (the last one before the answer: with
  `llm_calls` > 1 the reply came after tool hops or a preempt restart),
  `llm_response_ms` (that last call came back; absent when the reply was a
  say() sent mid-call or the call was aborted/failed) and `llm_model_ms`
  (total time any call was in flight inside [line, answer], so
  `ms - llm_model_ms` is client time: snapshot/prompt build, dispatch, action
  waits). Counts, always present: `llm_calls`, `llm_aborted` (calls cut off by
  a preempt or the 12 s cloud timeout; on an `error` line this is the
  timeout-and-retry path) and `llm_rate_limited` (personality calls dropped
  by the 30/min bucket, which ends the turn with no reply; also a session
  counter on `mc_session_actions`). `busy_at_line` (`idle|llm|action|turn`)
  is what the brain was doing when the line arrived. On voice turns that end
  `aborted`, `abort_cause` (`next_utterance|call_reset|call_end|interrupt_button`) and
  `abort_stage` (`before_line|line_queued`) say why (261213). Read these on
  `outcome = 'replied'`: silent and error lines are >= 20 s by construction
  (the lazy sweep reports them at 20-34 s) and set the all-outcome p90 by
  themselves, so track the non-reply rate separately from the replied p90.
  Reply kind and audience (261216, T701), minecraft and routed-app bot
  samples only, each absent when unknown: `reply_kind` (replied only; the
  event that answered under the old rule): `say`, `say_suppressed` (a
  say() held back as a repeat or by the idle-chatter floor: nothing new
  reached chat), `action_same_turn` (a world action from the response that
  picked the line up), `action_later` (any other world action: queued from
  before, or a later turn). The sample still goes out at the old answer, so
  `ms` keeps its meaning; a later strict reply is counted only on
  `mc_session_actions` (`replied_strict`). `addressed`: `named` (her name
  in the line), `only_companion` (unnamed, no other companion within 20
  blocks), `no` (unnamed, another companion near), `direct` (a routed Sei
  chat). `other_humans` (boolean, game lines): another human was online.
  `line_shape`: `question` (ends in `?`, or opens with a question word or
  auxiliary verb), `short_ack` (at most four words, all acknowledgement or
  laughter, or no words), `yes_no` (at most three words opening with yes or
  no), `other`. English word lists; other languages are `question` with a
  question mark, else `other`.
  Early say (261224, T789), bot samples: every game turn on a streaming
  provider (Sei cloud, own Anthropic key, ChatGPT plan) sends the say()
  line when its tool block closes in the stream, not after the whole
  response. `say_ready_ms` (a phase, ms from the line) is when the reply's
  say() input was complete in the stream; absent on providers that do not
  stream (Gemini, Ollama, OpenAI-compatible). `say_emit` (replied say()
  answers only): `stream` (went out right then; `ms`, `llm_model_ms` end
  there and `llm_response_ms` is absent) or `response` (after the whole
  response). `say_early_skip` (with `response` only) is why a line that was
  ready mid-stream still waited: `death`, `line_before` (a say() or
  search() line came first in the response), `no_text`, `settled` (the
  action it was written about finished meanwhile, pass 84), `stale` (a
  fight tool before it was already stale, pass 51). Success signal: the
  `stream` share of replied say() samples on cloud/anthropic; compare `ms`
  before and after the release, since `llm_model_ms` changes meaning for
  `stream` samples (it now ends at the say).
  Typing wait (261227, T820), bot samples, only on answers that were shown in
  the game's own chat (never a call or the app): `typing_sent` is how the line
  got there: `waited` (the whole realistic typing wait, the calm chat),
  `at_once` (no wait, she was busy), `released` (it was waiting and something
  made it go out early) or `off` (the player switched realistic typing off).
  `typing_reason` (`at_once` and `released` only; closed set, BUSY_REASONS in
  brain/typingPolicy.js): `action`, `errand` (this turn or its loop started
  something), `threat`, `just_acted`, `low_health`, `player_low_health`,
  `following`, `dying`, `player_line` (`released` only: they typed again),
  `unknown`. An answer streamed ahead of its own action reads `released` +
  `errand` after a few hundred ms. `typing_wait_ms` is a DURATION from her
  decision to the first message in chat and is NOT part of `ms`: what the
  player waited is `ms + typing_wait_ms`. The sample goes out when the line is
  shown; one still waiting when the session ends has none of the three. The
  signal: the share of `waited` among samples that are not `off` (does calm
  typing still happen), and `typing_wait_ms` of `at_once` (should be ~0).
  Lines she starts herself are not player turns and carry nothing.
  Owed lines (261227, T820), bot samples: `attempts` (count, on every
  sample, at least 1) is the tries at the line that failed or were cut by a
  hit, plus the one that got through if one did (a timed-out call and its retry in the same turn count as two; a call
  restarted because the player spoke again does not count, that is
  `llm_aborted`; the client's own quick 5xx retries do not either).
  `owed_end` (closed set, only when `outcome` is not `replied`; absent when
  nothing is known) is why no answer came: `declined` (a whole turn ran on
  the line and she said nothing: her choice), `acted` (she started or
  stopped an action on it without a word and the call that should have added
  the word failed; not tried again, or she would do it twice), `replaced`
  (they said something newer first, answered together with it), `attempts`
  (three failed calls, or cut by a hit or refused with a 429 four times),
  `expired` (older than 45 s when the next try was due, 120 s after a 429),
  `terminal` (an error no later try can change: bad key, no credit, own
  quota, refused request), `refused` (261230: the model refused the line and
  its one retry), `stopped` (session ended or paused),
  `still_trying` (a try failed and the next one was due when the sample went
  out at 20 s, so she may have answered later). A failed call used to be
  plain `silent` / `error`; for the fault itself watch `attempts > 1`
  samples: the share with `outcome = 'replied'` is the success signal, and
  `owed_end` `attempts`, `acted`, `expired` and `still_trying` the part still
  unanswered. The
  fields are in brain/actionStats.js OWED_ENDS and brain/owedLine.js.
  Refused answers (261230, T857). In game: error class `refusal` and
  `refusal_category` (the last one) on `mc_session_actions`. Chat, calls and
  Backseat: `surface_error` `model_refusal` with `refusal_category` and
  `refusal_retry`, once per refused turn: `answered`, `refused`, `aborted` (the
  player went on or the turn was stopped), `failed` (an error), `none` (not
  asked again: part was already spoken, or nobody was waiting).
  The category is the provider's own name (`none` when it gives none), never
  its explanation, which can quote the talk. Success signal: the share of
  `answered`, and no run of `model_refusal` for one character.
  Voice in game, "waited with no audio": there is no separate flag, and
  none is needed since 0.7.4-beta.2. An in-game voice turn that ends
  `aborted` played no audio by definition, and its `ms` is the time from the
  STT final to the abort. So "waited 8 s with no audio" =
  `surface = 'voice' AND path = 'in_game' AND outcome = 'aborted' AND
  ms >= 8000`; add `abort_cause = 'next_utterance'` for the player giving up
  and talking again (`abort_stage` says whether a line was already queued
  for TTS). Samples older than 0.7.4-beta.2 have no `abort_cause`, so start
  the series there.
  Offline:
  `scripts/mc-reply-latency-harness.mjs` drives the real bot against a local
  MC server and a stub model with a fixed delay (header has the command);
  with a 1 s stub, steady replies are 1.02-1.05 s (client 16-20 ms).
No model call and no tokens are added; dev launches send nothing (the
initAnalytics channel gate).

**Lines the echo gate judged, `mic_echo_line` (261227, T837).** One event per
finished player line on a call (never a barge fragment, those are
`interrupt_echo_rejected`) that had enough of her words, or of the share's
sound, to be taken for the speakers. `verdict`: `dropped` (thrown away) or
`kept` (her words, but the speech ended at least `ECHO_TAIL_MS` after her
voice did, so it is the player). `source`: `own` | `screen` (dropped only).
`words` (characters in Chinese and Japanese), `overlap_pct` (share of them in
the reference), `her_playing` (she was still audible at the check),
`cut` (her line was cut short by speech that might be the player; the times
then count from the pause that speech made),
`start_ms` / `end_ms` (from the end of her voice to the line's start and its
last voiced frame; the start is stamped up to 0.4 s early, so it can be
negative), `leak_db` (the mic's level over the room while she last spoke. Read
it only where `cut` is false: near 0 = she does not reach the mic, so a drop
there is a mistake. Where `cut` is true the player's own voice is in it: 13 to
21 on the bench's headphones, which leak nothing),
`output` (`headset` | `speakers` | `unknown`, from the system's device name
read on the machine and never sent; most Windows PCs call a headset on the
front jack "Speakers", so prefer `leak_db`), `share`, `said_again` (the player
started another line within 5 s). Never the words. At most 40 a call.
Rebuilt in main from closed enums (`shared/micEchoLine.ts`). Success signal:
`dropped` + `own` + `said_again` per voice call falls. Alarms: `kept` with
`cut` false, a high `leak_db` and `end_ms` just over 500 is her own voice
getting through on a late speaker (`ECHO_TAIL_MS`). Since 261227 (T847) the
line also has `delay_ms` (how late the speakers were measured to play; absent
until known), `delay_applied` (the hold was longer than 500 ms because of it)
and `output_latency_ms` (what the browser claims, for comparison only).
Alarm: `dropped` + `own` + `delay_applied` with `end_ms` over 500 and
`said_again` is a real answer lost to a delay measured wrong, more so on a
`headset`. `dropped` with `cut` true
is either her own echo cutting her off (no `said_again`), or a player who
talked over her in her own words and was not heard (`said_again`, more so on a
`headset`). `kept` with `cut` true is something said after the cut.

**Speaker delay on `voice_call_ended` (261227, T847).** `speaker_delay_ms` (the
last one measured; absent = none), `speaker_delay_applied` (it lengthened the
echo hold at some point in the call), `speaker_delay_after_ms` (from connect
to the first measurement), `speaker_delay_checks` / `speaker_delay_matches`
(2 s pieces of her voice compared, and how many matched the mic at one
delay), `speaker_delay_resets` (the output device changed),
`output_latency_ms`. Numbers only (`shared/callSpeakers.ts`). In a group call
every companion's event carries the same ones. Success signal: `kept` lines
with `end_ms` of 500 to 2500 and a high `leak_db` fall on calls with
`speaker_delay_applied`. Health: `matches` near 0 over many `checks` is normal
on headphones and with a good echo canceller.

**How many companions on `voice_call_ended` (261230, T871).** `companions`: how
many were on the call at its fullest while this one was, her included (1 = alone
with the player). Main counts it (`voice/callState.ts companionsOnCall`), so a
call main closes itself has it too. A group call sends one event per companion.

**The player's mic on `voice_call_ended` (261228, T853).** Some players on a
call are never heard; these say why. `mic_frames`
(`none|some`), `mic_peak` (loudest frame outside her own lines: `zero`,
`very_low` under 0.003, `below_gate` under 0.012, `speech`), `mic_segments`
(the level opened speech) / `mic_transcripts` (came back with words) /
`mic_lines_sent` (reached a companion), `mic_device`
(`default|picked|fallback`), `mic_opened` (false: the device was gone at the
end), `mic_reopened`, `mic_muted_pct`, `mic_in_app_mute` (presses of mute),
`mic_probe` (`none|silent|signal|failed`: the unprocessed 2 s listen; `failed` also when
the system kept noise suppression on),
`mic_hint` (`none|no_signal`, the line that was shown), `mic_hint_action`
(`none|checked|just_listening|device_picked`, the last one),
`mic_heard_after_hint`, `mic_told` (this companion spoke in the one turn that
told her, at the earliest two minutes after an unanswered line) and
`mic_quiet` (the "too quiet" line WOULD have been shown; nothing is shown
yet). Per companion from its own start, group joiners included; only the
renderer's hang-up carries them, so a call main closed has none. Counted in
`lib/voice/micHealth.ts`, rebuilt in main from closed lists
(`shared/callMic.ts`): no audio, words or device names. Success signal: of the
calls with `mic_hint = no_signal`, the share with `mic_heard_after_hint`
rises. Alarms: `mic_probe = failed` is common (the listen cannot run on some
systems, so the line never shows), or `just_listening` outnumbers `checked`
and `device_picked` (the line reaches people whose mic is fine, for example
one behind a noise gate that outputs zeros). Muted people: `mic_in_app_mute`
over 0 with a high `mic_muted_pct`.

**A quiet microphone (270102, T916).** Sei turns one up by itself, by the
player's own confirmed speech and nothing else, and remembers the level per
device on this computer (`lib/voice/micGain.ts`; the bench is
`scripts/mic-bench/`). On the same event: `mic_level`
(`unknown|loud|normal|quiet|very_quiet`: their speech before the gain; unknown
= not learned yet, which on a new quiet mic takes three answers when they come
right after her lines, so `mic_gain_db` can be over 0 with it), `mic_gain_db` (what it was turned up by as the
companion left, 0 for an ordinary one) and `mic_no_words` (clips that opened
speech and came back with no word at all; lines dropped as her echo are not in
it). `mic_peak` and `mic_quiet` stay the microphone's own levels. Success
signal: fewer calls with `mic_peak` `very_low` or `below_gate` and
`mic_lines_sent = 0`, and fewer `mic_settings_changed` to a high sensitivity.
Alarms: with `mic_gain_db` over 0, `mic_no_words` against `mic_segments` or
`mic_echo_line` is clearly higher than at 0 (the room or her voice is turned up
with the player), or `mic_gain_db` at its limit (18) is common.

**A call without a microphone (270101, T912).** None connected, or one another
app holds, no longer fails the call: the companion talks, the player types
(`lib/voice/callMic.ts`, `components/call/CallTyping.tsx`), and the model gets
one sentence (`NO_MIC_NOTE`) while it lasts. So these calls left
`surface_error` / `call_setup_failed` with `stage = mic_capture`; what remains
there is mostly refused access. They send `call_without_mic`
(`reason: not_found|busy`, one per call) as they start, and every
`voice_call_ended` has `mic_missing`, `mic_missing_reason`
(`none|not_found|busy`, the first one), `mic_found_later` (one opened before
the end) and `mic_typed` (a typed line on the call, with or without a mic).
`mic_lost` is a call that had a mic which was unplugged and stayed away: also
`mic_missing`, but without a `call_without_mic`.
Success signal: of the calls with `mic_missing`, the share with `mic_typed` or
`mic_found_later`, and their length against other calls. Alarm: `surface_error`
with `error_class = late_mic_failed` (a mic opened late but the speech
recognition behind it did not start; `stage` and `error_name` as for the
setup). `mic_segments = 0` with `mic_missing` is not a player nobody heard:
leave these calls out of the "never heard" numbers.

**Lines not played, on `voice_call_ended` (261231, T879).** `voice_lines_lost`
(lines the audio queue gave up on by itself; a line cut off, superseded or
whose synthesis failed is not one), `voice_lost_why` (the first one's reason:
`empty|decode|refused`; an error body in place of the audio is `decode`) and
`voice_lines_late_ready`: lines that were heard although all of their audio was
handed over before the player had read its first bytes. Before 261231 each of
them was dropped with no caption and no error, so this says how often that hit
players. A lost line is shown as text, like one whose synthesis failed. Per companion, only on the renderer's hang-up, 0 when none
(`shared/callLines.ts`). Health: `voice_lines_lost` stays near 0. Chat read
aloud reports the same case as `chat_broadcast_spoken` with `ok` false.

**Call connect timing on `voice_call_ended` (261127, O5 speed, T563).**
reply_latency starts at the first utterance, so nothing timed the dial. The
dialed companion's `voice_call_ended` now carries, as integer ms from the
Call press (`startCall`'s dialStart), each absent when the call never got
there: `connect_mic_permission_ms`, `connect_setup_reads_ms` (config,
ElevenLabs key status, speech pack status; since T571 the three go out
together), `connect_mic_open_ms`
(getUserMedia; the ring starts here), `connect_stt_ready_ms` (local model
when the policy boots one, plus the capture graph), `connect_greet_request_ms`
(main's wall-clock stamp of the greeting's LLM request, app greetings only,
via `SpokenLineContext.replyTiming` on the first greeting line),
`connect_greet_ready_ms` (the dialed companion's first line reached the
renderer before the player spoke), **`connect_ms`** (live: stopwatch,
connected chime), `connect_opener_tts_ms` (the opener's TTS request, see
below), `connect_opener_queued_ms` (opener handed to the audio queue) and
**`first_line_ms`** (first audible clip, only if the player had not spoken and
no idle nudge had gone out, so it is the opener). Enums: `connect_gate`
(`ring|setup|greeting|greeting_timeout`: what the connect waited on last),
`connect_greet_path` (`app|in_game`), `connect_stt_local` (`none|eager`).
Renderer clock `lib/voice/connectClock.ts`, props and the main-side
field-by-field sanitizer in `shared/callConnect.ts` (a bad field is dropped
alone, never fails the hang-up report that posts the call row). Same rule as
the interrupt counts: only the renderer's hang-up report carries them, so a
call main closed (quit, account switch) and a group joiner have none, and a
dial abandoned before connect sends no `voice_call_ended` at all. The DevTools
console prints one `[sei/voice] call_connect ...` line when the opener is
heard. Fixed waits to read the numbers against: the ring floor
(`MIN_RING_MS`, 1300), the pickup beat (`CONNECT_SPEAK_DELAY_MS`, 1000)
before the opener is handed to the queue, and the greeting cap (5000).
Since 261128 (T571) a greeting buffered by connect has its TTS requested AT
connect (`prefetchPendingTts` in useVoiceStore), so it synthesizes during the
beat and `opener_tts_ms` equals `connect_ms`; `first_line_ms - connect_ms`
is then 1000 whenever the first audio arrives inside the beat, and only
TTS slower than the beat shows up past it. A line that lands after connect
(greeting_timeout) is requested when queued, so its `opener_tts_ms` equals
`opener_queued_ms`. Before T571 the request went out after the beat, and the
whole TTS time to first audio sat on top of it. Wiring is pinned
by `useVoiceStore.connectTiming.test.ts` (real startCall, stubbed mic/audio,
fake clocks); the greeting's client share by the second case of
`voiceLatency.harness.test.ts` (p50 8 ms to the LLM request, 4 ms after it);
the early opener TTS by `useVoiceStore.openerPrefetch.test.ts` (stubbed TTS,
order, hang-up and leave during the beat, failure, scene walk-on, Kokoro).

**Every event carries `ui_language` (260801).** `commonProps()` in
`src/main/analytics.ts` stamps the APP UI language (not the per-character
`chat_language`) on every event and `$set`s it on the person. Before this the
only cloud-side trace of a non-English user was `characters.metadata.language`,
which is written at character CREATION — so anyone using only the bundled
defaults was invisible. Cached, not read per event (commonProps is sync);
`setUiLanguage()` is refreshed from the `config:save` IPC handler, the single
path both Settings and the onboarding Sui stage write it through.

**Build, device and provider facts on every event; dev builds send nothing
(261031, T278).** `commonProps()` also stamps `channel` (`stable`/`beta`/
`test`/`dev`), `packaged`, `device_id`, `rollout_bucket`, `$session_id` (a
UUIDv7 per process), `ai_provider` (`cloud`/`chatgpt`/`byok`/`ollama`/`unset`),
`llm_provider`, `model_family` (closed enum, never the model name) and `plan`
(`free`/`quest`/`party`, `none` signed out, `unknown` before the first credits
read). Rules in `src/main/analyticsContext.ts` (pure, tested):
- The channel is baked: release.yml exports `SEI_RELEASE_CHANNEL=sei-channel=
  stable|beta` on a tag build only (and fails the build if `dist/main` lacks
  it); `electron.vite.config.ts` defines it. Unpackaged = `dev`; any other
  packaged build (local `dist:*`, spike or dry-run workflows) = `test`; a
  prerelease version can never read `stable`.
- **Send gate:** `initAnalytics` creates no client unless the channel is
  stable or beta, or `SEI_ANALYTICS_DEV=1` is set at runtime. Tests that need a
  live (mocked) client set it in `vi.hoisted`.
- **Identity model (reworked after review).** `distinct_id` = the Supabase
  user id when signed in; else the profile's EXISTING `analytics_install_id`
  (every install from before 261031); else `device_id`, a salted sha256 of the
  device-global `device-id.json` id (never the raw id: it gates trials). A new
  install id is minted only when the device id cannot be read. `device_id`
  rides on every event as a property, whatever the distinct id. Nothing is
  aliased at init. Sign-in (`identifyUser`) sends `alias(user <- anonymous
  id)` then `identify(user)`, the pre-261031 flow. Rules PostHog enforces and
  this keeps: the anonymous id is only ever alias()'s `alias` argument, never
  its `distinctId` and never identified, so its person stays unidentified and
  merges into the account's person, new or existing. An id that was alias()'s
  `distinctId` cannot later be an alias, and an identified person never merges
  into another: the first 261031 draft aliased `device <- install` at init,
  which identified the device person and orphaned day-0 events
  (`installer_first_launch`, onboarding) from every later sign-in to an
  existing account. A second account on one device: `<userData>/
  analytics-identity.json` records which account each anonymous id was merged
  into, and a different account gets `identify` only, because aliasing an
  already-merged id into a NEW account adds that account to the first one's
  person. Sequences are asserted against a model of PostHog's merge rules in
  `analytics.identity.test.ts`; `scripts/posthog-identity-check.mjs` replays
  them against a SCRATCH project by hand (refuses the prod key).
- `checkout_completed {kind: subscription|upgrade|topup, tier, from_tier,
  credits_added?, checkout_opened_this_session}` fires when two credits
  snapshots of the same account in a row show a higher tier or more top-up
  credits (`notePlanSnapshot`, fed by `proxyClient.creditsGet`). It is what the
  app learned, not the payment; Supabase ledger stays the source of truth. A
  tier rise out of `past_due`/`unpaid` is a recovered payment (entitled_tier
  reads free while it fails) and does not count; each read carries a `seq`
  taken before its network call, and a read older than one already applied is
  dropped.
  `plan_changed` fires on a successful change only.
- Watch together: `backseat_started`/`_ended` carry `game` (the tile id, or a
  game matched from the shared window title against the closed list in
  `backseat/watchedGame.ts`, `game_source: tile|title`) and `watched_kind`
  (`game`/`video`/`browser`/`other`/`unknown`). The title never ships.
  They also carry `clip_that` / `clip_fps` (the Clip That setting), `_ended`
  `clips_saved`; `backseat_perf` (phase `first_minute` / `end`) is the
  share's CPU, memory and frame-rate health (`shared/backseatPerf.ts`).
- `summon_failed` carries `game`.

**No text in any event (270102).** The privacy page says analytics never receive
world names, chats or other content. Before 0.7.6 `summon_failed` sent the error
message and the end of the bot's log after `redact()`. The log prints the LAN
title (`<player> - <world>`) at every join, and no cleaning can recognize a world
name. Now:

- Every string passes `src/main/analyticsText.ts` right before the PostHog
  client. It leaves only when it looks like one of our codes: ASCII, no space or
  slash, no address, mail address or key. Otherwise it is sent as `text_removed`.
  If that value shows up on a dashboard, a caller sends text: fix the caller, or
  add the prop's own pattern to `SHAPES` when its values come from a closed list.
- Props named like text (`error_message`, `stderr_tail`, `motd`, `world_name`,
  `query`, ...) are dropped whatever they hold.
- The check can not tell a one-word world name from a code. Send values from a
  closed list; never "the message when it is short".
- For a dead bot read `crash_code`, `crash_class`, `crash_stage`, and
  `crash_frames`: up to six `file:line` of the stack, innermost first, only files
  of the app (`src/bot/...`, `package/file.js`). `error_code` is the system error
  of a failure that was not a crash. All from `src/main/errorFacts.ts`.
- The text is still in the player's own bot log and in the crash popup. To get
  it, ask the player for the log.

**Launch timing (261108, `src/main/index.ts` noteStartupWindowShown).**
`app_window_shown {startup_ms, update_screen}` once per process at the first
show of the main window: `startup_ms` is process creation
(`app.getAppMetrics()` browser `creationTime`, else `process.uptime()`) to
that show. A normal launch has no splash since product call (261108), so this
is the empty moment between the click and Sei; `update_screen` is true on the
launch right after Update.exe restarted Sei (the update splash covered it).
Hidden login launches are skipped. Filter `packaged = true`.

261123 (launch speed, `src/main/startupMarks.ts`): `app_window_shown` also
carries the main phase marks reached by then as `<phase>_ms` (ms since process
start, Node's performance clock): `boot_entry`, `app_import_start`,
`app_imported`, `ready`, `updater_started`, `bootstrap_start`,
`window_created`, `scope`, `migrations`, `ipc_ready`, `auth_ready`,
`bootstrap_done`, `ready_to_show`. The gap `ready` to `bootstrap_start` is the
Windows pending-update / repair check; `window_created` to `ready_to_show` is
the renderer bundle load. 261201 added `launch_update_check`,
`window_create_start` and `system_proxy`; `launch_update_check` to
`bootstrap_start` is the repair hand-off plus the pending-update apply.
261202: that apply skips Velopack's package scan (~1 s on slow Windows
launches) unless `packages\SeiStaged` holds something newer than the running
version (`stageMayHoldUpdate`); `velopack_pending_scan_ms` is present only on
launches that still ran the scan. 261203 (T614): `ready` to
`updater_started` no longer loads the update backend (electron-updater's
~160-file module graph, ~1 s p50 on Windows 0.7.1); boot.ts starts it 3 s
after the main renderer's ready ping, or 20 s after ready at the latest
(`updaterDefer.ts`, `updater.ts startUpdaterBackend`). Its load is
`updater_deferred_start` to `updater_deferred_done`, present in an event only
when it happened before it (in `app_first_view` it means the load landed in
front of the first view). 261204 (T623): `boot_entry` is split.
`entry_graph_loaded` is stamped by the first entry module body
(remoteDebugGuard.ts), so up to it is Electron's own start plus loading the
entry's static graph; packaged Windows adds `velopack_loaded` (the velopack
native addon), `velopack_run` (`VelopackApp.run()`), `velopack_boot_done`
(UpdateManager probe, apply check) and `velopack_migration_done` (NSIS ->
Velopack early boot), all before `boot_entry`. 261206 (T639): `run()`
skips its package scan (it opens every `*-full.nupkg` in `packages\`, 1-3 s
on field launches) when every full package there is the running version's
(`quietRunLocator`); `velopack_run_scan_ms` is present only on launches that
still ran it (an old or pending package is there). 261230 (T870): an ordinary
Windows launch leaves that addon for after the window, so `velopack_loaded_ms`
and `velopack_run_ms` are absent there. `velopack_load` on the same events
(and on `update_check`) says which launch it was: `early` (before the window,
with a closed `velopack_load_why`, `velopackLoadPlan.ts`), `deferred` or
`not_velopack` (NSIS, never needed). `velopack_late_load_ms` is how long the
deferred load held the main thread, inside `updater_deferred_start` to
`updater_deferred_done`; the first view is usually sent before it, so read it
on `update_check`. `velopack_preread_ms` beside it is the read of the addon's
file off the main thread just before (10 s limit; absent when it failed or a
manual check loaded the addon first): a slow read with a short late load means
the wait really left the main thread. To compare, use `velopack_boot_done_ms - entry_graph_loaded_ms`,
which every launch has. Electron holds `ready` until
the ESM entry's top-level await (the app import) settles, so moving a module
from boot.ts's static graph into the app graph only moves the mark: a real
gain has to leave both graphs (safe-mode screen and posthog-node since
261204). `app_first_view {view_kind, ms_since_process_start,
waited_auth_ms, renderer_ms, first_of_process, window_visible, <phase>_ms...}` is the first
real view after the boot splash (renderer `lib/firstView.ts`, rebuilt in main:
`view_kind` from a closed list, else `other`; `ms_since_process_start` stamped
by main on arrival; `waited_auth_ms` = the boot routing's wait on main's auth
snapshot). It is sent on every renderer load; `first_of_process` marks the
launch's own; `window_visible` is false when the window was still hidden
(a login launch loads its view before anyone opens Sei), so filter
`first_of_process = true AND window_visible = true` for launch time.
261231: `window_created` to `scope` is split. `scope_yield_done` = the
window's wiring plus main's one turn of its event loop (what Chromium queued
on the main thread); `scope_module_loaded` = the step's own small chunk;
`supabase_load_start` to `supabase_loaded` = the supabase-js package, loaded
by the first Supabase client wherever that is made (today inside this step),
to `supabase_client` = creating it; `session_file_read` = the first read of
session.bin came back (the file, plus the wait for main's thread to be free
again); `session_decrypted` = safeStorage opened it (absent when the launch was
signed out or the file cannot be decrypted; a sign-in later in the same run
stamps it then, so filter `first_of_process`). `supabase_package_fallback_ms`
is present only when the one-file supabase-js did not load and the installed
package was used: any launch with it is a packaging fault to look into. Times only, nothing of the session. A package is a tree of
unpacked files next to app.asar, so on Windows a slow load span usually means
file opens (disk, antivirus); since the same date a build ships supabase-js as
one file inside app.asar (`scripts/lib/supabaseBundle.mjs`).
261211 (T671): `services` splits `migrations` to `ipc_ready`: up to it is
the supervisor and game-service wiring (now with a yield to main's event
loop between steps, `bootYield.ts`), after it the handler registration alone.
The win shows as `renderer_preload_start_ms` landing before `ipc_ready_ms`
(field 0.7.2 betas, Windows: ~150 ms p50 after it) and in `renderer_html_parsed_ms`.
`app_ipc_ready_slow {ms_since_process_start, last_phase, <phase>_ms...}` fires
once when the IPC handlers are still not registered 60 s after the window
showed (a launch hung behind the splash; `last_phase` = the last mark reached).
It waits in analytics' pre-init queue, so it only arrives if init runs later.

**Crash reporting (261031, T278, `src/main/crashReporting.ts`).** No Sentry,
no minidump upload. `initCrashReporting()` runs first in whenReady:
- `<userData>/session.json` is written `open` at launch (heartbeat every 60s,
  plus the surface in use and a hung-window flag), `closing` at before-quit,
  `closed` at `quit` (after index.ts's teardown, which ends in app.exit(0)),
  `os_shutdown` on Windows `session-end` or powerMonitor `shutdown`, and
  `start_failed` when bootstrap threw (`markStartFailed()` before app.exit(1);
  a nonzero `quit` exit code records it too) or the boot guard judged the
  start failed (see "Crash analytics seam" under Boot safety). The next launch reads it before
  writing its own: `open` = `unclean`, `closing` = `quit_hang` (the teardown
  hung and was killed), `start_failed` = `start_failed`; all three send
  `app_unclean_exit {prev_exit, prev_session_id, prev_version, prev_channel,
  prev_uptime_ms, prev_surface, prev_renderer_unresponsive, prev_crash_kind,
  prev_quit_wait_ms (quit_hang)}`, so crashfree.mjs counts them. `app_opened`
  carries `prev_exit` (`clean`/`unclean`/`quit_hang`/`start_failed`/
  `os_shutdown`/`none`) and `prev_version`. Do NOT add session.json to
  `PRIOR_STATE_ENTRIES`: it exists before noteLaunch on a fresh install. The
  skin and auth-loopback servers stop through `stopHttpServer` (idle
  keep-alive sockets closed, everything destroyed after 3 s), so a socket can
  no longer hold the quit open.
- `app_crash {kind: main_uncaught|renderer_gone|child_gone, process_type,
  reason, exit_code, page, service, error_name, fingerprint, top_frame,
  surface, uptime_ms}`, `app_error` (main unhandled rejection, same shape) and
  `app_hang {page, duration_ms, recovered}` (window `unresponsive` until
  `responsive` or closed). Once per signature, at most 20 per process.
  Companion-bot exits are left to `summon_failed`/`bot_session_failed`.
  Installing the process handlers replaces Electron's error dialog: the app
  keeps running, as it did after the dialog.
- **Calls leave a trail (261226, T804).** While a voice call is open, each step
  of its start (`src/shared/callStages.ts`, a closed list) is written to
  session.json as it happens (`src/main/callTrail.ts`), and a worker thread
  watches main's own thread and keeps `<userData>/main-watch.json` current
  (`src/main/mainWatchdog.ts`; main cannot report its own freeze). When that
  session ended badly WITH a call open, `app_unclean_exit` also carries
  `prev_call_stage`, `prev_call_stage_ms`, `prev_call_trail`
  (`dial:0 greet:14 mic_open:60 ...`, ms since the dial; the newest steps when
  it would pass analytics' 200 characters), `prev_call_pending` (steps that began
  and never finished, or `none`), `prev_main_watched`,
  and with a watch file `prev_call_alive_ms`, `prev_main_block_ms`,
  `prev_main_block_max_ms`, `prev_watchdog_late_ms`. How to read it:
  - `prev_main_block_ms` large: main was frozen when it was killed. The
    newest step in `prev_call_pending` is the suspect. `greet` there is weak
    evidence: it waits on the LLM, so it is pending for seconds on any call. Steps the
    renderer reports (`mic_*`, `stt_*`, `live`, `share_capture*`) travel
    through main, so once main is stuck they stop arriving: a missing one is
    not proof that the renderer never got there.
  - `prev_main_block_ms` 0 with `prev_call_alive_ms` near the end: main was
    running. The process crashed, or a window or the GPU hung and the player
    killed Sei.
  - `prev_watchdog_late_ms` in the seconds: the whole machine was starved (or
    slept during the call), so the block may be a symptom.
  - `prev_main_watched` false: no file for this call (the worker could not
    start or write). It says nothing about main.
  A new step that can hang: add a pair to `CALL_STAGES` + `CALL_STAGE_PAIRS` and call
  `noteCallStage` (main) or `callStage` (renderer).
- `<userData>/logs/crash/crash.log` holds the scrubbed message + stack
  (`crashLog.ts`, redact() + the player's names), rotated to `crash.1.log` at
  256 KB, 8 KB per entry, 5 repeats per signature. A subdirectory, so
  `pruneLogsDir` never deletes it. Events carry no message or stack text.
- Crash-free sessions per version: `~/suisei/reports/retention-2026-10-05-
  queries/crashfree.mjs`.

**`installer_first_launch` fires once per install (260926).** It carries
`platform`, `arch`, `os_version`, `packaged`, `arm64_translation`, and on macOS
`in_applications`, `translocated` and a coarse `app_location` enum
(`applications`/`translocated`/`volume`/`downloads`/`other`, never a path).
"Once" is the device-global `<userData>/install-marker.json`, created with an
exclusive open by `noteLaunch()` as the FIRST step of `bootstrap()`
(`src/main/firstLaunch.ts`). It cannot key on `analytics_install_id`: that id
lives in the profile-scoped config, so a first sign-in would mint a new one.
The marker step also probes for older Sei state (`PRIOR_STATE_ENTRIES`), so an
existing install updating to the first build with this code is classified
`upgrade` and sends nothing. Keep that list in sync if a new device-global
file appears, and keep `noteLaunch()` ahead of anything that writes userData.

**Retention events (261005).** From the retention analysis
(`~/suisei/reports/retention-2026-10-05.md`):
- `credit_wall_hit` (`src/main/creditWall.ts`) fires from `emitCreditsHardStop`
  (every popup path: chat, voice, chess, Draw!, backseat via
  `raiseUsageLimitPopup(err, surface)`, the bot's pre-flight gate and
  mid-session walls via the supervisor) and from the proxy-route TTS/STT 402s,
  which never raise the popup. One event per wall: keyed by `reason`, a burst
  collapses while repeats are under 10 minutes apart. A new hard-stop path
  passes its `CreditWallContext`. `allowance_used_micro` is `usage_pct` of the
  plan allowance (1% resolution; the client cannot read the ledger sum).
  `credit_wall_action {action, reason, ms_open}` is the modal's answer
  (`close | topup | upgrade | chatgpt | own_key`).
- **Free ways past the wall (261103, T307).** On a free plan at a credit wall
  (not a rate limit, not a subscriber) HardStopModal adds "Keep playing free"
  under Top up / Upgrade (`wallFreeOptions`, pure): "Use your ChatGPT plan"
  runs `startChatgptPlan()` (`lib/popupActions.ts`, the SAME flow and
  in-flight latch as the popup `chatgpt-plan` action; a busy latch falls back
  to Settings at the plan row), and "Use your own API key or a local model"
  opens Settings at the Backend row (`view.focus: 'ai-backend'`, the
  `data-settings-focus` marker, else the local Provider row). Both dismiss
  the popup first. The ChatGPT option is hidden when it is already the
  provider in use. It is never hidden by region: like the Settings plan
  row, the provider decides (261103).
  Verify with `?dashshot=creditwall&part=modal` (+`&gpt=active`,
  `&theme=light|dark`, `&lang=zh`).
- `onboarding_step {step, index, action: view|complete|skip|back, ms_in_step,
  path, skipped_creation}` per OnboardApp screen (`onboard/onboardSteps.ts`;
  not the boot sign-in variant). A new screen or button that skips needs a
  step name in `ONBOARD_STEPS` and, for a skip, `markStep('skip')`.
  The intro step's closing event carries `intro_advanced_by`
  (`transition | watchdog | skip | reduced_motion`), `intro_watchdog_stage`
  and `intro_hidden_at_start`; a watchdog on a later scene stage (walk-off,
  send-off walk-in) adds `scene_watchdog` to the step it closes
  (`tracker.annotate`, 261012).
- **The onboarding scene never waits on `transitionend` alone (261012).**
  8 of 42 fresh v0.6.8 first launches never left the intro: its four stages
  (ground in, Sui in, Sui out, ground out) advanced only on CSS
  `transitionend`, with no timer and no button. Each stage is now a gate
  (`onboard/sceneGate.ts`, armed in `OnboardScene`) that completes exactly
  once on transitionend, a watchdog at `max(css + 1.5 s, 3 s)`, a click or
  key during the intro (skip), or at once under `prefers-reduced-motion`. A
  hidden window holds the first slide and the watchdog until it is shown,
  bounded by `HIDDEN_CEILING_MS`. The CSS durations are mirrored as
  constants in `OnboardScene.tsx` (a test checks). Verify in a tab with
  `?dashshot=onboard` (track calls land on `window.__seiDevTrack`).
  `onboarding_abandoned` comes from the renderer on unmount (`left_view`) and
  from main at quit / last-window-close (`src/main/onboardingFunnel.ts`, fed
  by the analytics:track handler).
- `onboarding_completed {path: new|skip|byok|existing|returning}` fires once,
  at the config save that writes `preferred_name` (not after generation) and
  on the welcome-existing and returning completions. Events captured before
  `initAnalytics()` resolves are queued and replayed (`analytics.ts`); they
  used to be dropped.
- `app_quit {session_ms, last_surface}` first in before-quit; chess, Draw! and
  backseat now end (reason `app_quit`) BEFORE the flush.
- `update_installed {from, to, via, updater, install_s?, restart_ms?}` from
  `runWhatsNewCheck`; `update_downloaded` and `update_failed` from the
  updater (fields: build-release.md, "Update telemetry").
- `backend` reads `'unset'` until the profile has a `preferred_name` on the
  default `local` kind.

### The play row is ONE sentence, shared (260728)

`src/main/chat/playSummary.ts` owns it, and every game surface calls it:

```
You and Marv played Draw! for 7 minutes.
```

No results, no score, no move count, no window name. Each surface used to
compose its own, and read back in the chat log that was four registers for the
same event, with the detail aging worst: a scoreline from four days ago is the
least interesting thing about having played. `playSummaryText(name, game, ms)`
is the only way to write one, and `playSummary.test.ts` pins the shape.

This is also what the character reads later through the rolling summary, so
dropping results is a deliberate trade: the companion remembers the SESSION
rather than the scoreline. Anything genuinely worth keeping is what
`remember()` is for, and every surface already offers it.

### Setup telemetry: `game_setup_step` (261104)

Neither the Minecraft nor the Stardew setup sent anything before this, so
the 30% of new users whose Minecraft scan found no Java install and every
Stardew SMAPI failure were invisible. One shape-only event,
`game_setup_step`: `game` (minecraft | stardew), `step`, `outcome`
(start | ok | fail), `error_code` (UPPER_SNAKE, always set on a fail),
`store` (Stardew store or Minecraft launcher kind), plus closed extras:
`reason` (network / permission / locked / antivirus / game_running /
timeout / disk_full / not_found / java / cancelled / other, read from the
error message, which never leaves), `found`, `launchers`, `bedrock`,
`ended`, `wait_ms`, `version_ok`. `os` and `app_version` come from
commonProps. The builder (`setupStepProps`, `src/shared/setupTelemetry.ts`)
drops anything outside the enums, and main rebuilds renderer-sent copies in
the analytics:track handler, so no path, username or free text can ride.

- Minecraft steps: `install_scan` (once per distinct answer: java /
  other_launcher / bedrock_only / launcher_only / none), `wizard` and its
  stages `fabric`, `mods_link`, `skin_mod`, `config` (folded from the
  wizard progress stream, `observeWizardProgress`), `start_minecraft`,
  `open_launcher`, `lan_wait` (McSetupModal searching mode; `ended`:
  world_open / closed / skin_setup / left; a fail also carries main's
  `discovery` class and `win_state0`, see minecraft-setup-wizard.md),
  `other_launcher` (T813: "I use another launcher" pressed on the
  nothing-found step; ok only).
- `start_minecraft` (T821): fails with `MC_START_NO_PROFILE`,
  `MC_START_LAUNCHER_OPEN` (the launcher was open when Sei added the profile,
  so the player is asked to close it), `MC_START_NO_LAUNCHER` or
  `MC_START_LAUNCH_FAILED`. Extras, on ok and fail:
  - `missing`: which parts of the setup were gone at the press, comma-joined
    from a fixed list (`START_MISSING_PARTS`), absent when none was:
    `mc_folder`, `profile_file`, `profile_file_unreadable`, `profile_entry`,
    `profile_entry_one_file` (the Store or the standalone file lost it, the
    other has it), `profile_edited` (the player changed the Sei entry),
    `profile_file_read_only`, `write_failed`, `version_folder`, `game_folder`,
    `skin_mod`. Part names only, never a path or a version. Match one value
    with `has(splitByChar(',', properties.missing), 'skin_mod')`.
  - `restored`: only with `missing`; true = Start wrote the entry back. So
    lost entries = `missing` has `profile_entry`, not the count of
    `MC_START_NO_PROFILE`, which only counts the ones Start could not repair.
  - `launcher_open`: the official launcher was running at the press.
  - `launcher_at_setup`: it was running when Sei added the entry. Absent when
    that was in an earlier app session. `profile_entry` with this true is
    what the "open launcher saved its older list" theory predicts.
  World detection itself sends `lan_world_found` (which source found it).
- Stardew steps: `find_game` (scan, once per distinct answer),
  `choose_folder`, `smapi_download`, `smapi_run`, `mod_copy`, `mod_silent`
  (game up 15 s with the helper silent), `farm_seen` (first open farm per
  process).
