# Bot / LLM internals (`src/bot`)

**Single-layer brain.** One LLM call combines reasoning *and* action dispatch —
there is no separate planner/dispatcher. Default model `claude-haiku-5-5`
(`COMPANION_MODEL` in `src/shared/llmCatalog.ts`, mirrored in `src/bot/config.js`),
**20s timeout** (`anthropic.timeout_ms`). Haiku 5 turns adaptive thinking ON
when a request has no `thinking` field and rejects temperature, fixed thinking
budgets and prefill, so every request builder runs
`applyAnthropicModelDefaults` (`src/bot/brain/llm/anthropicModelDefaults.js`),
which sends `thinking: {type: 'disabled'}` and strips those fields (261008).

**Hidden thinking on every other provider (261226, T815).** Most APIs charge
hidden thinking to the token limit, so a thinking model can use up a short turn
before its first word: HTTP 200, no text, finish reason `length`, and she is
silent. `brain/llm/thinkingRoom.js` owns this for main's adapters
(`src/main/llm`) and the bot's; its comments say which models and why.
- Only on a limit of 512 tokens or less, and only for models known to think a
  lot first, the request changes: 4096 tokens of room, and over OpenRouter `low`
  effort where its model info lists it. Every other request stays byte for byte
  what it was (`src/main/llm/thinkingRoom.test.ts`). A game turn asks for 1024,
  so the bot's first request never changes.
- Do not give gpt-6-luna room: measured 261228, tool calls without a word went
  from 1 to 12 of 80 turns. And never turn thinking off to save room: with
  `none` it hung up unasked in 6 of 40 (261227). When you change a thinking
  level, count tool calls too, not only empty replies.
- Any answer that is still empty at the limit is asked for ONCE more with more
  room, inside what is left of the time limit. Not after words or a tool call,
  an abort, or `maxRetries: 0`. Usage is the sum of both.
- A refused size (400, 402, 413, 422, a 429 about tokens) sends the old request
  at once; no room and no second try for 15 minutes.
- Ollama, the ChatGPT plan, Anthropic and the Sei cloud do not go through it.
- Empty both times: chat throws `EMPTY_AT_LIMIT` (the "couldn't reply" line; on
  a call the status line, without the call's own retries), a Backseat question
  shows the "empty answers" notice. Minecraft, chess and Draw! stay quiet.

**Closed, Zod-typed action registry.** The LLM never writes code or raw
coordinates — it calls registered tools only.

- Generic registry core: `src/bot/registry.js`.
- Minecraft action set: `src/bot/adapter/minecraft/registry.js` — **18 world
  actions** registered (follow/come/goto, dig, find, gather, build, place,
  equip, consume, sleep, container ops, etc.).
- Plus the brain tools wired by the orchestrator: `remember`, `forget`,
  `setGoal` / `clearGoal`, `end_loop`, `say`, `quit_game`, `end_call`, and
  (260909) the web pair `search` / `visit` (below).

**Leaving the game (`quit_game`, `src/bot/brain/leaving.js`).** The goodbye is
sent at once; she is gone once it is sent and the player has had
`LEAVE_GRACE_MS` (20 s) to answer. Silence lets her go, so she never stands
around in a world that is closing (the reason the tool exists). The goodbye
stops the action she is running (`stopForGoodbye`). What makes it wait: a line
from the player that is hers to answer (not one that names only another
companion, in chat or on a call, and not another person's when the adapter's
`fromOwner` says so), also one that arrived just before the goodbye went out, and
a call the player opens in that time. Whoever she said goodbye to counts as her
player for this, also when `fromOwner` names someone else. `last_action_result`
then says that she said goodbye, is still here, and what was stopped, and the
turn on the line carries `NUDGES.goodbyeHeld`. That turn decides: `quit_game`
leaves right away with no second goodbye (`farewell` is sent only when she has
talked since the first one, `NUDGES.goodbyeHeldTalked`; an answer goes in `say`), starting an
action or a goal is staying. If it does neither, or its calls failed for good,
the goodbye stands with a new wait, and one small call (`goodbyeQuestion`, tools
`leave_game` / `stay_in_game`, the last lines as its only input) decides while the
wait runs; a call that fails or picks nothing is tried once more after
`ASK_AGAIN_MS`, then she leaves. What she said does not
count, since "ok, staying" and "sleep well" look the same to the code. One such
call per line, and after `MAX_FULL_WAITS` full waits the next ones are short. A
call holds her only while it is open until the player has said something on it.
While she is leaving, another person's line and an older line that is asked again
get no turn. A call line of the player's that names only another companion gets
one that says she is leaving (`NUDGES.goodbyeRunning`) and needs no reply: silence
or `quit_game` changes nothing, starting something keeps her, and if she spoke the
same small call decides. She is not taken out while a turn or that call is open.
While she is leaving nothing of her own starts: idle, teammate and game-event turns are
skipped, a hit or a death still gets its turn. When the brain stops first (world
closed, connection lost, Stop, Sei quits) the goodbye goes through at once, and
the `next_time` plan is saved then, not at the call. The interrupt button on a
call is known to the renderer only: a goodbye it mutes does not hold her.
What counts as leaving is prompt text shared by the games
(`promptLibrary.buildSessionEndClause`): the player going away from the game, not a
day, job or trip in it ending.

**Speech (say() tool).** The LLM's **text output is a private scratchpad** — it
is NOT sent to chat. The bot speaks only by calling the **`say` tool** (a
brain-level inline tool, registered in `personalityTools`); `emitSayCalls()` in
`src/bot/brain/orchestrator.js` emits each call up front (before any action
dispatches, so a boast lands before the swing) and `postProcessSay()` normalizes
it before it reaches in-game chat. No `say()` call → silence. **A say()-only
turn is "silence" for loop purposes** — `say` is in `PERSONALITY_NAMES`, so it is
excluded from `movementCalls`; the turn speaks and the loop ends unless a
world-acting tool was also called (it never keeps the bot busy on its own).
260617: `say` was promoted from a parsed text convention (the old `extractSay`)
to a real tool because Haiku honored the text-only contract 0× across two live
runs while calling real tools reliably. This still gives Haiku a place to reason
before speaking (extended thinking makes it go mute), keeping chain-of-thought
out of chat. `chat_mode: 'full'` additionally surfaces the whole scratchpad to
chat with a `[think]` prefix for live debugging; default `'chat'` keeps it
hidden. The prompt contract lives in `BASELINE_INSTRUCTIONS` and the tool
description in `PERSONALITY_TOOL_DESCRIPTIONS.say` (`src/bot/brain/prompts.js`).

**Early say on every game turn (261224, T789).** The say() line goes out
when its tool block closes in the stream, not after the whole response
(field before: Minecraft reply p50 2.48 s, model 2.41 s of it, with the
line waiting for the rest of the turn). `callPersonality` passes `onSay` on
every game turn (it was voice calls only, 260724); `anthropicClient`
streams when `onSay` is set (cloud proxy and own key), the ChatGPT plan
always streams, and Gemini/Ollama/OpenAI-compatible ignore it and keep the
post-response path. `onSay(text, id, {input, prior})` returns `false` to
DECLINE a line, which then goes out through `emitSayCalls` after the
response exactly as before: she died meanwhile, a say()/search() line came
first, no text, the action the turn was written about settled (pass 84),
or a fight tool before it is already stale (pass 51). A declined line is
not recorded as spoken, so a client retry does not replay it. Everything
else in the turn is unchanged: the early result is reused by
`emitSayCalls` (same tool_result, said once), actions run after the
response, and a stale fight found at the response still cancels the
turn's other tools while the line keeps its result. The face cue rides
with the early line. Not changed: a preempt that aborts the call after the
line went out drops the response (the line is in recent chat, which the
interrupt turn carries); `chat_mode: 'full'` prints `[think]` after the
line; in a calm moment realistic typing still delays the in-world send
(see "Realistic typing: calm or busy").
`orchestrator.earlySay.test.js` drives the real client with a timed fake
stream. What it saves is only the generation AFTER the say block: a real
Haiku 5.5 probe (small prompt, 4 player lines, own key) measured first
byte 0.83-1.46 s, then 0.2-0.4 s of scratchpad and 0.15-0.3 s of say
JSON, and only 0.06-0.27 s after the say (more when the say comes before a
setGoal + gather, nothing when Haiku writes the action first). Most of the
wait is time to first byte plus the scratchpad before the line. reply_latency carries `say_ready_ms`, `say_emit`,
`say_early_skip` (instrumenting-surfaces.md).
How a streamed call ends (review, 261224): the SDK (0.91.x,
core/streaming.js) ENDS the event loop quietly when the request is aborted
after the first bytes, so `streamOnce` checks after the loop: aborted ->
AbortError (the timedOut / preempt branches then run as on a plain
request: timeout retry with `spokenSay`, or the interrupt fold); no
`message_stop` -> an APIConnectionError (retried). A mid-stream
`event: error` (APIError with no status) gets the status its type stands
for (overloaded 529, api_error 500, rate_limit 429, timeout 504) and a
dropped connection (`TypeError: terminated`) becomes an APIConnectionError,
so the normal retry rules apply. A partial turn never resolves.
`anthropicClient.streamEnd.test.js` pins this on the REAL SDK against a
local SSE server; test mocks that throw on abort hide it. Also declined:
a line offered after the call was aborted, the session halted or the game
paused, and any line on the resumed half of a `pause_turn` (it goes out
after the response). A stale fight turn whose line already went out gets
`STALE_TURN_TEXT_SAID` (the player heard it), and a death while the turn
is being written does not hold the player line its early say answered.
The ChatGPT plan (261225, T794): `responsesWire.finalizeResponses` already
refused a stream with no `response.completed` / `response.incomplete`
(CHATGPT_STREAM_INTERRUPTED), but nothing retried it, a mid-stream
`error` / `response.failed` had no status (server_error was final, a rate
limit skipped the 429 redrive), and a dropped connection was a raw
`TypeError: terminated`. Now: a mid-stream error gets the status its code
stands for (`STREAM_ERROR_STATUS`: server_error 500, server_is_overloaded
503, rate_limit_exceeded 429, timeout 504; a terminal plan code still
wins), a failed or dropped connection is CHATGPT_CONNECTION_FAILED, a body
that ends quietly after the abort is an AbortError, and `chatgptProvider`
gives `retryable` errors (those, 408 / 429 / 5xx) two rescue retries with
the anthropicClient sleeps, replaying a line already spoken onto the retry.
`chatgptProvider.streamEnd.test.js` pins it on real fetch against a local
SSE server. Main's chat / voice ChatGPT path (`chatgptResponses.ts`) gets
the wire changes but no rescue retry.

**Claims ahead of the action (261120, pass 59).** A say() sent with a world
action is heard before the action runs, but Haiku writes the action call
first and the say() after it in the same generation, so the line often
narrates the outcome ("table's down, grab it") before the result exists.
`scripts/quality-eval/pass59-probe.mjs` measured this at 57-77% on a
craft-then-place turn (n=30 per arm) under every prompt wording tried: a
timing sentence in the loop description, in `SPEAK_REMINDER`, an explicit
"call say() first", a reworded craft placeNote, and dropping the CORE
"announces it adds nothing" line. None moved it beyond noise, and none
changed the tool order (say-first 0/30). It is unfixed; the remaining
levers are turn structure (what she has seen before she speaks), not more
prompt text. What did work: the give() in_flight line said "handing N item
to X" for the whole walk over, and asked "hows it going" 22 blocks out she
said "coal's tossing your way now, check your feet". The adapter now passes
`giveWalking` (`giveStillWalking` in `observers/snapshot.js`, out of
give.js `TOSS_RANGE`) and the line reads "still walking over to X to hand
them N item. Nothing is tossed until you get there": delivered claims 9/30
to 0/30, and an idle finish still calls give() (15/30 before, 19/30 after).

**The player saying the same thing again (261121, pass 60).** In free-play
combat_night the nervous scripted player says "ok sui thx. stay close pls"
every 10 s, and each reply was another "staying right here, you're safe" in
new words (11-20 scorecard: 14 of 42 combat_night off labels; replies to a
line the player had nearly said before were off 50 of 73 times over
11-11..11-20). The own-lines note could not name it: stay/here/close are
answer words (`PLAIN_WORDS`, `STOP` in `ownRepeats.js`) and the wording
changed every time. `repeatedPlayerAsk` looks at the player's side instead:
their newest line shares two or more content words with at least two of
their own lines in the last 150 s, at most a third of its words are new, it
is not a question, and she spoke after each. Then `repeatedAskNote` (says it
is the Nth time, they know her answer, give them something new or do it if
she is not doing it yet) goes right under "Their line" on a plain reply, and
at the end of a mid-loop line's tail. Inside the own-lines note, several
blocks above the line, it moved the probe half as much
(`scripts/quality-eval/pass60-probe.mjs`: base 23/24 loop replies, in the
note 11/24, under the line 5/24). Zero tokens unless it fires.
Pass 60b (261122): that probe judged a "loop" with a word list, and live
the replies it passed were the same reassurance in new words ("i'm watching
the dark for you") or made up to be new (a creeper no sensor showed,
"bread's almost gone" with 7, "walls going up" with no build). Asking for
"something new" or "something you can do" invites invention when nothing
has changed. The note now says advice already given is a repeat too, the
new thing has to be true right now (what the snapshot shows that she has
not said, how she feels, a question for them), and a claimed action needs
its call. Probe live cases (`pass60-probe.mjs` behind/heal/follow5, judged
blind by Opus with `pass60b-judge.mjs`, 35 replies an arm): ok 2 (no note),
12 (first wording), 21 (now); invented 0, 13, 2. Judge probe replies with
an LLM, not a word regex.
Pass 61 (261123): live the note still left her owing a reply, and every
reassurance loop ran with her one or two blocks from the player: the ask
was already being done. `repeatedAskTurn` now also takes where she is
(adapter `playerNearby(name)`: distance from the entities, and whether her
follow is on them; `observers/nearPlayer.js`). Within `ASK_NEAR_BLOCKS` (4),
or following with no distance known, the turn owes no reply: the plain
reply drops `ACK_LINE`, the "answer them" hint and "Answer it with say()",
the mid-loop turn takes `actionTurn({ replyOptional })`, `_noReplyOwed`
stops the unanswered-line retry, and the note under their line says where
she is and that the line needs no answer if it is already happening. Farther
off the pass 60b note and the mandate stay. State only, no phrase list.
Probe (`pass60-probe.mjs`, 4 reps of 8 repeat cases): replies its word
check calls the loop dev 31/32, pass 60b 12/32, pass 61 0/32 (silent end_loop, a few follow or
goTo); first ask (close1) still answered 3/3, far come3 still goTo 3/3.
Pass 63 (261124): an acknowledgement ("thx for coming back. im good now",
"ok thx. just gonna keep eating") got her last promise again ("told you im
not going anywhere"): she spoke on 17 of 19 of them in the pass 61 compare,
because the reply block let an acknowledgement off at the top (`ACK_LINE`)
and then ended on "Answer it with say()". When the player's line answers
her own fresh turn (`answersOwnLine`: not a question, within 30 s of her
turn, nothing else of theirs in between; a repeat with its own note is
left out), the top is `ACK_LINE_ANSWER` and the let-off sits under their
line as `ACK_ANSWER_TAIL` (which also says a yes to her offer starts it).
Pass 82 (261213): the tail now lets off only a line that "does not ask for
anything or answer your question". With just the word examples, lines that
had "ok"/"lol" in them but asked for something ("ok. stay close pls ... lol")
or answered her question ("yeah still shaky lol. thx") went unanswered.
Which line is only an acknowledgement stays her call. A silent end_loop
then left the next idle tick (5 s later) to re-promise, so an idle tick
while their line is still unanswered (`lineLeftUnanswered`, 30 s) takes
the own_repeats 'result' form (her last lines quoted, "make it new")
instead of the idle form. Probe `pass63-probe.mjs` + `pass63-judge.mjs`
(4 reps, blind Opus): acknowledgements repeat 16/16 -> 2/16 (14 quiet);
the idle tick after one ok 0/4 -> 3/4; guards (a new remark, "protect me",
"come closer" from 22 blocks, "ok sure" to her offer) kept their reply or
action. A shorter tail lost most of it (see the promptLibrary comment).

**Shelter stage and ground pickups (261128, pass 68).** Two
wrong_or_hallucinated sources in the 11-28 scorecard were facts missing
from the snapshot, not prompt wording. (1) shelter() was not a progress
action, so its in_flight line was only "shelter() started=8.5s ago" and
she said "almost done with the walls" while it was still digging dirt. It
now reports its stage as `{ text }` progress (pass 67's channel): digging
for blocks (n of need), digging the pit (n of 3 deep), walls (n of cells in
place, n to go), roof, doorway. Its own build/dig parts get a config without
the hook, so their own counts never replace the stage. Wording matters: "no roof yet"
on the walls stage made her say "walls are up but no roof" at 5 of 16, so
it gives the count still to go. (2) A pickup with no mob-death or toss sign
fell to the INVENTORY JUST CHANGED banner ("the player handed you
something..."), and a dirt block picked up on a follow turned her own give
around ("you're the one who gave me the logs"). itemSources tags such
pickups `kind: 'ground'` (a quiet "picked up off the ground" line, out of
the hand-over ledger), but only with a sign of it: a block_update to air in
the cell the item spawned in, at a block-drop position, or no other player
within 3 blocks. Anything else keeps the banner, so a toss we placed wrong
still gets its thanks. Sources resolve at pickup, not spawn: on the 1.21.11
eval server the item spawn packets came before entity_status 3 on a kill
(vanilla die() drops loot first) and ~40ms before the block_update on a
break, so spawn-time mob tagging (pass 54) had never matched live. A /give
has no pickup, so it still hits the banner.
`scripts/quality-eval/pass68-probe.mjs`: "hows the shelter coming" false
progress 7/7 -> 0/8; reversed give looked like 8/16 -> 3/16, but reruns after the
pass 67 merge pooled to banner 16/48 vs ground line 22/64: no measurable
effect, it is her "you're the one who..." comeback habit (a "from you to
them" ledger wording did not move it either). Echoing a tease back ("lol ur
kinda slow yourself") was 5/8 in the probe and is left alone (pass 11 is
the last change there).

**The errands pit chain (261129, pass 69).** errands-03 on the 11-29
scorecard (4 of 11 lines off) was a skill gap the brain then talked around.
(1) find and dig({block}) picked different blocks: find scores candidates
(exposed over buried, depth below her costs extra, recent failures skipped)
but the dig by name took the plain nearest, a buried coal under her, and its
walk dug her 10 blocks down. Both now use `behaviors/blockPick.js`. (2)
give() walked with the bare pathfinder, which never climbs out of a hole,
so every hand-over from the pit timed out with "try build to Y=71". It now
walks with goTo(x,y,z)'s walk (`giveWalk` in registry.js: climbOut, then
escapeUp after a failed walk far below). (3) Facts she misread: the vertical
hint carries the count ("try build to Y=71 (pillar up 10)"; she pillared 4,
then 2), a pillar that leaves her down a shaft says so (`pillarHoleNote`;
she said "i'm out of the pit" at y=65 under a y=71 rim), and the give
in_flight line says how many blocks are left and how far above her the
player is ("almost there" while 16 blocks off and 10 down). Direct repros in
`pathing-repro.mjs` (dig_name_after_find, shaft10_give, pocket10_give,
buried_coal_give): 0/2 each on dev, 2/2 each after. gather() still anchors
on the plain nearest block (not changed: it matters less for stone and logs).

**gather picks like find, and the last step onto a drop (261130, pass 70).**
(1) gather({name}) anchored each round on the plain nearest unvisited block,
the trap pass 69 fixed for dig by name: in the 11-29 compare errands-02-A
"gather coal_ore" from the start went for a buried seed coal and dug down to
y=56 with the surface coal 24m off. Its anchor now comes from `pickBlock`
(`behaviors/blockPick.js`), which takes `count` (64, swept blocks fill
slots), `skip` (blocks a round already swept) and `penalty` (under water
scores 1000m farther, so dry first as before). The vein loop, batching and
closest-first order inside a vein are unchanged. Stone under her feet is
exposed or one grass layer down and still wins over a boulder farther than
12m. (2) A walk "near" a drop ends anywhere in its goal cell, up to ~1.3
blocks from the item, which is outside the pickup box (1 block past the body
sideways). The errands coal cube's bottom-block drop lies in a 1-high cell
under the ore above where no walk can stand, so dig said "the coal it
dropped is still on the ground at 198,71,10" (11-29 errands-04-B) and a
pickup then dug the ore above to stand there. `stepToDrop` (pickup.js)
walks straight at a drop that is level with her feet and within 2.2m until
it is collected (gaze held, never against a reflex); the dig tool uses it
after its short drop walk and the gather sweep before its walk into the
drop's own cell. (3) Two more ways a gather still dug a shaft: the end
sweep walked to any item within 12m, and a stick lying in a cave 5 below the
arena got it (drops more than 3 below her feet are skipped now); and a round
that only makes up for lost drops took the best block left, a seed coal 14
down (make-up rounds take blocks within 12m flat and at most 2 below her
feet, and stop without the "no more nearby" note when farther ones exist).
(4) give() aimed the toss at the chest: a level toss flies about 3 blocks
and can only be picked up 2s after it lands, so from the 1.5-2 blocks a walk
ends at it lay past the player, out of reach, while the result said
"tossed at their feet" (give_far 2/4). It aims at the feet now
(`TOSS_AIM_Y`). Repros in `pathing-repro.mjs` (gather_coal_buried,
gather_coal_give, give_far, dig_coal_cube, gather_coal_cube,
gather_stone_outcrop); micro bench `gather_coal`.

**Holes, drifting drops and lines about a finished action (261214, pass
83).** (1) mineflayer fixes a dig's length when the swing starts and makes it
5x longer while the body is in the air; a walk that dug the block under her
ends while she is still falling, so the iron dig right after it took 22s
instead of 4.5s. `digAction` waits up to `LAND_WAIT_MS` (1.5s) for her to land
(`landBeforeDig`; not in water or on a ladder). (Separately, minecraft-data
1.21.x lists iron ore's material as `incorrect_for_wooden_tool`, so mineflayer
times a stone pickaxe on it like a bare tool, 4.5s instead of 1.15s; not
patched.) (2) climbOut left a target at or below the shaft's floor to the
pathfinder, which towers up a shaft at one block per 5s (`place_error` on
every step) and timed out; a target more than `LEVEL_TARGET_NEAR_M` (4) off
flat now gets the climb too, and craft's walk to a table climbs out first,
keeping the recipe's inputs out of the pillar. (3) pickup re-aims at a drop
that drifts off the cell the walk is headed for (`walkToDrop`, water), and the
snapshot's `weapon:` line gives the live position of the lost weapon (nearest
copy within 32 of the death spot) with the death spot beside it once it has
moved. (4) Unreachable notes do not apply to a block she can dig from where
she stands (`inDigReach`, in blockPick) nor once she is 6+ blocks closer than
when the note was made (`fromD`). (5) A talk-only turn (say, end_loop) written while an
action ran that finished during the model call keeps its line back
(`settledLine` in runIterations, `SETTLED_TURN_SAY_RESULT`); the pass 9
completion turn right after carries the result and the player's line
(`NUDGES.heldReplies`). Not on a player stop or a turn that starts something.
(6) Harness: transcript.mjs shows her death at the server's message with "died
here and respawns with full health" and drops the 15s-late counter "DIED" line
when the message exists. Repros: `scripts/quality-eval/pass83-repro.mjs`
(direct mode, natural terrain; `--trace` logs pathfinder events through
`QE_PATH_TRACE`).

**Furnace and air facts in the snapshot (261213, pass 82).** (1) A furnace,
blast furnace or smoker in `nearby blocks` carries its block state
(`observers/furnaceState.js`: "not lit: nothing is cooking in it" / "lit:
fuel is burning in it"); before, an empty furnace she had just placed was
"cooking" in her lines. The `furnace @...:` line (what she left in it,
`furnaceLine`) calls the input cooking only while the block is lit, or, when
the block cannot be read, while the record (`bot._seiFurnaceCooking`, now with
`fuel` and `burning`; addFuel marks it burning) shows fuel or a flame.
(2) The `air:` line shows only while her head is under water or the swim up
for air runs. Out of the water the bar refills in about 3 s, and a low
reading right after she climbed out became "air's low on me" on dry land.
Sweep scenarios `furnace-state-text`, `air-out-of-water`,
`reply-after-memory-only` (scripts/mc-sweep/scenarios-deep.mjs).

**What a shelter left, and low health against archers (261212, pass 81).**
(1) A shelter that built nothing came back "no shelter built yet: Alex is
standing where a wall goes", and she then told the player "box is holding".
`describeActionEvent` (brain/sessionEvents.js) drops "no ..." results as
failures that changed nothing, so the conversation record never had it;
shelter is now in `KEEP_EVERY_OUTCOME`. The shelter call records its outcome
(`behaviors/shelterState.js`, `bot._seiShelter`: built, unfinished, none,
with the footprint) and the snapshot shows a `shelter:` line from it (inside
it, outside it, unfinished with gaps, or none built and why) for 15 min while
she is within 24 blocks. (2) The footprint: a player standing on a wall line
made the build wait, dig supplies, then refuse at the end. `clearFootprint`
(shelter.js) now shifts the square up to `SHIFT_MAX` (2) blocks so the
players in the ring end up in the room (flat floor only, her own room cell
preferred), a spot that cannot be cleared returns before any digging, and a
player who walks onto a wall during the supply dig gets one replan. A shared
pit digs its roof blocks first when she is short, as the solo pit did.
(3) Combat: `LOW_HP` (10) under the old `CRITICAL_HP` (6). At or under it
attackEntity does not start or keep chasing an archer (skeleton, stray, ...)
that is not on her or the player (`lowHpHoldsBack`); a mob in reach is still
fought (pass 74: stopping there caused deaths). The snapshot has a lighter
"low health: a few more hits can kill you" line for 7-10 hp and the fight
result adds "That is low health" (`LOW_HP_NOTE`). Headless checks:
`shelter-player-on-wall`, `shelter-shared-pit`, `shelter-too-little-dirt` in
scripts/mc-sweep/scenarios-deep.mjs.

**Her own state in what she says (261204, pass 75 and its rework 75b).**
Kept: craft results end with what the craft used up (", used up 1 oak_log",
`usedNote`, craft.js), a refused craft names matching drops within 8m
(`groundPartsNote`), and pickup's description says a toss from the player can
land a few blocks past her. Added in 75b: the running gather's in_flight line
says how many of the held items she had before it started ("you hold 5
oak_log right now, 5 of them from before this gather started") and, once no
new item has come in for `GATHER_STALL_MS` (20s), says so ("No new coal has
come in for 25s"), inflight.js. Dropped after the paired compare on held-out
characters (off-rate 2% to 13%): the ledger sentence telling her to count
from the inventory (she read the held total as gather progress: "five logs
in, five to go" with 5 old logs and 0 new), give's "keep back what you still
need" (it leaked into speech: "i'm keeping the last one", then "keeping the
last log in my pocket" to "forget the logs, just meet me over here"), the
came hold after walking to the player, the after-work note for put-off lines
(it called a player's own gather "your own" work and brought back lines she
had already answered), and the open ask on a running action. The two U1
greeting silences in that compare were not the bot: both arms took the same
`greetCrossed` turn, and only the timing of her hello against the eval's
session_start decided whether the eval counted it. Tests:
`qualityPass75.test.js`, craft.test.js, qualityPass7a.test.js.

**Event-sourced FSM.** `src/bot/brain/fsm.js` is a priority queue with a
single-flight dispatcher and one `AbortController`:

```
P0_SAFETY (0)  →  P1_CHAT (1)  →  P2_MOVEMENT (2 ...)  →  P3_IDLE (3, 60s fallback)
```

Player chat (P1) preempts any non-P0 work mid-action. Adapter wiring lives in
`src/bot/adapter/minecraft/fsmWires.js`.

**Runtime mode + play/pause (260725).** Proactiveness is NO LONGER a
per-character trait — it was removed from creation/edit/profile and from
`character.metadata` (legacy keys are ignored everywhere; the persona expander
no longer emits the `PROACTIVENESS:` line, though the parser still strips one
if the cloud proxy sends it). Instead the in-app Minecraft dashboard has a
controls window (`McDashboardPanel`) with:
- **reactive / proactive mode** — runtime-only, NEVER persisted; every summon
  starts `proactive`. Maps onto the old tiers (proactive = 2 agentic, reactive
  = 1) via `orchestrator.setGameMode` (mutates `config.persona.proactiveness`
  live, rebuilds the cached system prefix; idle cadence re-samples because
  `idleFallbackMs` is passed as a function). Chat/voice/chess surfaces run at
  a fixed tier 1.
- **play/pause** — `orchestrator.setGamePaused` + `queue.setHold(predicate)`
  (fsm.js). Pause aborts the live loop + long-runner and HOLDS the queue
  (events stay queued, settle ticks are purged, idle timer disarmed). While
  paused on a voice call, only call lines dispatch and every LLM call gets the
  tiny paused notice instead of Minecraft context (`snapshotText()` is the
  choke point; the fresh-loop seed has a paused branch; `startLongRunner`
  refuses world tools). Unpause enqueues an idle tick framed "player just
  unpaused your game" carrying what was mid-flight.
  Pausing the brain is only half of it: the adapter runs autonomous loops that
  never touch the FSM (follow's 1s trailing tick, reflex evasion, combat
  retaliation, survival swim-up/retreat, gaze, auto-eat), so
  `brain.setGamePaused` also calls the OPTIONAL adapter member
  `setWorldPaused` (`adapter/minecraft/behaviors/pause.js`). It flips
  `bot._seiPaused` (each of those loops early-returns on it), drops the
  pathfinder goal + control states + digging/item use, disables auto-eat, and
  clears the reflex/survival goal mutexes: the body stands still and takes
  hits like a player away from their keyboard. `applyWorldPause` re-arms it
  from connect.js on every spawn so a reconnect while paused comes back
  frozen. follow KEEPS its target, so play resumes trailing.
- **status window** — full-width strip fed by the existing dashboard
  telemetry (`activityLabel.js`: actions → "gathering oak logs...", null →
  "idling", plus the synthetic `thinking` verb the orchestrator emits when a
  player-message turn starts). The panel sentence-cases the line for display
  ("Gathering oak logs..."); the bot-side contract stays lowercase.
Plumbing: `mcdash:set-paused` / `mcdash:set-mode` IPC → supervisor
`{type:'game-pause'|'game-mode'}` port messages → `bot/index.js` forwarders.
Renderer state lives in `useMcDashboardStore.controls` (cleared on session end
AND at `launchSummon`, so stale pause/mode never survives into a new summon).

**Iteration cap.** Tool-use chains are bounded by `memory.iteration_cap`
(**default 30**, in `src/bot/config.js`) to stop single-layer runaway.
> The old planning-era CLAUDE.md said 20 — that was wrong; the value is 30.

**Auto-equip on dig (260731).** `behaviors/toolSelect.js` picks and equips the
best tool the bot owns before EVERY swing in `digAction`, so `dig`, `gather`,
`digCuboid` and `digIn` all inherit it. Before this nothing on the dig path
equipped anything: `bot.dig()` swung whatever was in hand, and mineflayer's
`canDigBlock` only checks diggability + reach (it has never looked at the held
item), so `dig.js`'s "unbreakable or **wrong tool**" branch could not fire.
Live, that produced two compounding failures: bare-handed stone is 7500ms
against the old flat 8000ms timeout, so it lost the race under any latency
("timeout digging stone" ×3, then `dug stone` the moment the model happened to
call equip); and stone mined without a pickaxe **drops nothing**, so a gather
could never accumulate. Three details are load-bearing: bare hand is a real
CANDIDATE (otherwise an ms-only comparison equips whatever junk item sits first
in the inventory, since non-tools dig at exactly hand speed); a tool that makes
the block DROP outranks a faster one that does not; and the dig timeout is now
DERIVED from the expected dig time (`estMs * 2 + 2000`, clamped to
8000..`MAX_TIMEOUT_MS` 30000) instead of a flat 8s. When nothing in the
inventory can harvest the block the dig still runs and the result string SAYS
the drop was lost, the same "tell the model" pattern as `weakWeaponNote`. The
`dig`/`gather` tool descriptions now tell the model NOT to call equip first.

**Armor, copper gear and the tool speed table (261111).** User feedback on
Minecraft 26.3 ("won't put on what I give her", "doesn't know what copper
armor is"). `behaviors/armor.js` puts on armor the way `weaponSelect.js` and
`toolSelect.js` handle weapons and tools: when the bag + worn count of some
armor piece goes UP and a bag piece beats the worn one (armor points, then
toughness; unknown worn items like an elytra stay on; binding curse skipped),
she puts it on, waiting while paused, eating, digging or with a container
open. Only a gain triggers it, so `takeOffWorn` (used by `drop`, and so by
`give`) can hand a worn piece over without it going straight back on. The
snapshot shows `wearing: ...; off-hand: ...` when filled, the inventory diff
counts worn items (equipping is no longer an unexplained "-1"), and a gain she
put on reads `+1 copper_helmet (put on)`. `equip` sends armor to its own slot
whatever destination was passed and answers "already wearing X".
Haiku 5.5 believes copper armor is not in vanilla Minecraft, so the world
primer gets `COPPER_GEAR_FACT` when the connected registry has
`copper_helmet` (1.21.9+). `registryFixes.js` runs at spawn and rebuilds
`bot.registry.materials` (a copy; the require-cached JSON is shared): our 26.3
backport points materials at pc/26.2, whose numeric item ids do not match 26.3
(the pickaxe row named minecart and harness items, so every tool dug at hand
speed), and minecraft-data 3.114 has every copper tool at speed 1 instead of 5.

**No walk left running, and placeBlock checks what landed (261215, pass
86).** mineflayer-pathfinder's `goto()` rejects on a noPath plan but keeps
the goal and the partial path to the closest node, so after a goTo that came
back cant_reach she kept walking (towering with dirt, re-equipping it each
step) while other actions ran. A crafting_table placeBlock then put the dirt
down and said "placed crafting_table", and craft furnace failed "not in reach"
three times. `goTo` now calls `releaseOwnGoal` on every result that is not
reached (only its own goal, plus a flee's saved copy of it). `place.js` holds
the item right before each try (`holdForPlace`) and fails when the hand will
not take it; `verifyPlaced` refuses a block that is not the item's own
(`isBlockOf`: wall forms count) and says what went down instead; the scaffold
jump-place never fires with another item in hand. craft's carried-table path
walks to a placed table out of reach (`reachPlacedTable`) or names what the
spot holds, and an identical refusal for the same item within 60s says it is a
repeat (`noteRepeatedCraftFail`). Repro: `scripts/quality-eval/pass86-repro.mjs`
(zombie_goal_* cases). Tests: `place.pass86.test.js`.

**A slab on a slab, and results that say where the block really went
(261224, T785).** Placing a slab against the open face of a single slab of the
same kind does not fill the cell beyond the face: the server turns the clicked
slab double. mineflayer's `placeBlock` only waits for the cell beyond the face,
so on a real server the merge happened, place.js's 4 s race timed out, the
fallback put a second slab on the grass and the result said "placed oak_slab
on grass_block" (12-23 held-out camp: on-top success 2/9, "two slabs stacked"
claims). The pass 86 fake resolved `placeBlock` on a merge, which hid it.
`tryPlace` now sends a merge with `_genericPlace` and waits on the clicked cell
(`mergesInto`, `placeOnto`), and the result says the two halves joined. When
`against` was given but the block went down elsewhere, the result adds "That is
not where you aimed it" and why (`checkPlaceCell(..., why)`). A model-path
block that lands within 5 blocks of one of its own kind says it is not on top
of it (`besideSame`; beds, doors and non-solid blocks skipped; exact-face calls
from build skip it). Fakes for placement tests must behave like mineflayer
(placeBlock watches only the cell beyond the face): see `place.t785.test.js`.
Repro: `scripts/quality-eval/slab-repro.mjs`.

**Where things are, in words (261114, pass 55).** She used to read raw
coordinates out in chat ("already got one down at 174,70,-2 lol", "found iron
at 206,66,0"), because the numbers were the only location she had. Every
`nearby blocks` line and non-hostile `nearby entities` line now ends with
`whereFromYou` (`observers/whereFromYou.js`): "(14 blocks southwest, 6 down)",
"(right by you)", plus ", by <player>" within 4 blocks of them. The
coordinates stay on the line because goTo, dig, gather and build take x,y,z.
The placeBlock success result no longer carries the coordinates of the block
under it (the most quoted source); failures keep them for aiming a retry. Do
not put relative words into tool results: they stay in the history after she
moves and she repeats them ("the table's right by me" 14 blocks away), while
the snapshot is rebuilt every turn. The chat rule in `ACTION_RULES` says to use
those words or a landmark and keep the numbers for tools unless the player asks
for coordinates. Probe: `scripts/quality-eval/pass55-probe.mjs`.

**Mobs asked for by name (261202, field report f385bd4a).** A player said
"kill the skeletons", she said there were none, and the player could see
them. `attackEntity` by name went only 16 blocks out (owner-threat pick
aside), the snapshot's `+N more` past the 6-entity cap gave no names, and a
miss gave no range. Now (`observers/targeting.js`): the name is normalized
(`normalizeEntityName`: plural, spaces, `minecraft:`), the nearest within 16
still wins, then the nearest one she can see out to
`NAMED_ENTITY_TRACK_RANGE` (64; sight = head, middle or feet ray, terrain and
fluids only). One fully out of sight is reported with its position, not
chased, and a same-name mob that died near her in the last 10s still keeps
the far pick off (the old chase-after-a-kill bug). The miss result
(`noTargetResult` in `behaviors/attack.js`) says how far she looked and to
tell the player and offer to look or follow; an unknown name says it is not
a mob id. `find` on a creature takes the same names and skips corpses, and
the snapshot's overflow line reads `+3 more: 2 skeleton, 1 cow`.

**The curiosity mandate (260731).** `CURIOSITY_CLAUSE` in `promptLibrary.js` is
appended to all three gameplay `PROACTIVENESS_DIRECTIVES`. Before it, the only
"stay genuinely curious about the player" text in the repo lived in
`CHAT_PROACTIVENESS_DIRECTIVES`, which the Minecraft surface never loads, so
the gameplay tiers were ~500 words of setGoal / progression order / teammate
coordination and nothing about the human. Live, asked point-blank to get to
know the player, the character asked one question, got a real answer, wrote a
`remember()`, and walked off to a crafting table — correct for a prompt where
advancing the goal is the standing order every tick and following up on a
person is written down nowhere. `renderFrontierBlock` lost "on the way to
**beating the game**" (the loudest objective in the prompt; the first act of a
session was `setGoal("Reach iron tier")`) and gained shared-activity framing.
**What none of this says is that the progression does not matter** — told that,
the model stops working and the world goes still, which is worse company than a
grinder. The project is the SETTING; both halves are the job.

**What she can craft vs use, and whose materials (261224, T784).** The
capability paragraph used to list "use buckets" among the things she cannot do,
and Haiku read it as "cannot make a bucket" (5 of 9 held-out furnace sessions
refused "make me a bucket"). It now says only filling and pouring is out, and
that a bucket, boat, rod or hoe is a normal recipe she can craft and give. The
crafting paragraph also says her materials go to the player's request first
and that what she made on their order waits until they say what it is for. In
code, the snapshot's `next:` milestone is hidden while she carries items of an
open ask (`carriedAsks`, alongside the other `hideNext` reasons), and
`workItemsFor('takeSmelted')` names the furnace's output, so "is the iron done?"
answered with takeSmelted counts as an ask for the ingots. A player line that
names items of her running or just-finished work (90 s) also hides `next:`
while she carries them, whatever she answered it with (`noteNamedWork`):
"nice, smelt that raw iron" during her own takeSmelted got only a say(), so no
ask was recorded. Before this, the
`next:` recipe line ("You have 3 iron_ingot") was what sent the ingots into her
own iron pickaxe.

**Quiet personas and how often she talks (261123).** The persona decides how
OFTEN a character speaks, not only how. Before this, an explicitly quiet card
("speaks only when it's worth it", "says very little") still spoke on 85-100%
of quiet in-game ticks: the agentic directive's looping-in, `IDLE_TICK_TEXT`'s
invitation plus question-about-them, and the curiosity clause each push a line,
and Haiku reads "quiet" as "short line", not "rare line" (its scratchpad says
"quiet tick, one short line is fine" and then speaks). The fix is a clause in
the agentic directive next to the initiative persona-wins clause, with a
concrete rate ("three in four of your turns or more are just the work", "a
short line still counts as speaking"); vague wording ("as often as your
persona would talk") measured as no change. Token-neutral: paid for by cutting
the curiosity clause's closing rhetoric. The persona expander (sei-proxy
`expansionPrompt.ts`, bundled fallback `EXPANSION_SYSTEM`) now writes a plain
how-much-they-talk line into VOICE, because a card that says so concretely is
what actually moves the rate; the expander's PROACTIVENESS word never reaches
the character. Harness: `scripts/talkativeness-probe.ts` (calls, Backseat) and
`persona/run.mjs --situations-file persona/talkativeness-situations.mjs`
(in-game; `PROBE_STRIP` ablates prompt text, `prelude` adds mid-session
context). Backseat cadence is mechanical by design; only length follows the card.

**Say-suppression (260731).** `IDLE_SAY_GAP_MS` is now **0 = disabled**. The
45s floor compared TIMESTAMPS only, so it could not tell a reworded repeat from
a new thought and killed both: inside one session it swallowed an answer to
something the player had just revealed about themselves (4s) and two
invitations to play together (7s, 21s). The text-comparing dedupe
(`shouldSuppressLoopEndSay`) is still on and is the one that catches an actual
repeat. `shouldSuppressIdleSay` and its tests are kept; restoring the floor is
a one-constant change. Related, same date: `ATTACKED_ADDENDUM_MOB` now REQUIRES
a line naming what is attacking you (it previously offered only tactics, so a
skeleton fight happened in complete silence and the player found out by asking
"are u ok?"), and the mid-action check-in's blanket "call NO say()" now exempts
taking damage.

**Conversation continuity in the game brain (260921).** One 17-minute Stardew
session (Lyra, 48 loops, 166 spoken lines) showed repeated lines while the
player was silent, a question she "did not see", conflicting answers, and web
searches the player never benefited from. None of it was fixed by filtering
what she says; every cause was something her prompt did not contain or a turn
that ran at the wrong time. The pieces, all in `src/bot/brain/` and pinned in
`orchestrator.conversation.test.js`:

- **Quiet is measured from the END of her turn** (`fsm.js`). The idle timer
  counted from an event's ARRIVAL, so at the agentic 5 s cadence it fired while
  the reply to that event was still generating (a turn takes 4-8 s), queued
  behind it, and dispatched the instant the turn closed (measured: 3 ms after).
  The timer callback now skips while a dispatch is in flight and `processNext`
  re-arms it when the dispatch finishes.
- **A line she just said holds the floor** (`REPLY_WINDOW_MS` 20 s,
  `replyWindowRemainingMs`, folded into `idleFallbackMs` in `brain/index.js`).
  This is SCHEDULING, not a gate: nothing she decides to say is dropped. 5 s is
  sized for resuming work and is shorter than the time it takes to open the
  game's chat and type (the player's replies landed 3-15 s after her lines), so
  her question was followed by an idle turn nobody could have answered yet, and
  an idle turn is nudged to speak. The window applies only while her line is
  the last thing said, and opens when the PACED line is readable
  (`_lastChatSendDeadline`), not when it was decided. Replayed over the session:
  35 of its 40 idle turns would have been deferred. Since 260924 it is
  always on only in Stardew; since 261011 it also applies in every game after
  a loop that only TALKED (`_lastLoopTalkOnly`), while a loop that did world
  work keeps the 5 s agentic cadence for resuming the goal. In the Minecraft
  quality eval most repetitive lines were idle turns 5-7 s after a line of
  hers that took no action.
- **A silent answer holds the floor too** (261210, pass 79,
  `QUIET_LOOP_HOLD_MS` = `REPLY_WINDOW_MS`, `quietHoldRemainingMs`, folded
  into `idleFallbackMs` next to the reply window). A loop that ended with no
  line reaching the player and no tool but `end_loop` / `remember` / `forget`
  (a say() the exact-repeat filter held back counts as no line) holds the next
  idle tick for 20 s from its end, in every game. The FSM backoff then
  doubles that base for each further idle tick in a row (40 s, then the 60 s
  cap). Any world action, `stop`, `setGoal` / `clearGoal` or lookup keeps the
  fast cadence, and so does a loop that ended before any model reply.
  Tally of the 12-07..12-09 dev free-play runs (16 sessions, 111 min, every
  judged line mapped to the trigger of the call that said it): idle turns
  were 13% of lines but 38% off (27 of 71; player-line turns 18%, action
  results 13%), and 43 of the 78 idle turns opened 5-6 s after a loop where
  she had answered an acknowledgement ("thanks, both down?") or an idle tick
  with end_loop alone. Those 43 started work once and said 31 lines, 15 off
  (the reassurance or status she had just chosen not to repeat). Scheduling,
  not a gate: the turn still comes, and a player line or hit in the meantime
  gets its turn at once. Counter `quiet_holds` on `mc_session_actions`. Pass
  78 had tried prompt notes for the same lines and made them worse on
  held-out characters (more lines, more repeats and wrong state).
- **Her lines are recorded when DECIDED, not when the paced send fires**
  (`emitChatMessages`). With realistic typing a calm line reaches chat 1-7 s
  after the turn that wrote it (at once when busy, 261227), and a turn composed inside that gap did not know the
  line existed. That is how "we can sell the stone and fiber at the shipping
  bin" was followed 8 s later by "the rocks don't do much".
- **One chronological transcript replaces the two one-sided lists**
  (`convoMemory.formatConversationBlock`, seed block `recent_conversation`,
  header `SEED_HEADERS.conversation`). Two lists hide the ORDER, and the order
  is the information: a question followed by an unrelated line of hers looks
  identical to an answered one. The same block now rides every mid-loop player
  line (`interruptTurnText`); those turns used to carry the new line ALONE, with
  the only transcript being the seed's, as old as the loop. Once one does, the
  seed's `recent_conversation` and `own_repeats` blocks leave the payload
  (`loop.supersedeSeedConversation`, pass 58): with both copies a mid-loop
  reply showed her recent lines twice over and reused a bit she had just made
  far more often than a fresh loop did. The canonical messages keep them.
- **A turn's one-off text leaves the history once a newer one is in**
  (`loop.noteTurnText`, 261227). Every mid-loop player line used to leave its
  whole transcript and its answering instructions in the loop for good. Now an
  older one is sent as `player (Alex) said: "..."` and an older check-in as
  `Check-in, 30s into gather ...`. Always whole: the turn being answered, the
  newest line's text (also on the action turns after it), and a line she has
  not said anything after. A turn that says a line still waits
  (`unansweredLead`, `owedText`) loses that when it goes short, because by
  then it is answered.
  **When** they go short is decided in `shortenTexts`: a change makes the
  provider store everything after it again, so it happens in batches, on a
  player line, when little follows compared to what goes, or for free where
  the history changes anyway or after a pause longer than the cache lives.
  Shortening on every line made the call the player waits for the dearest one.
  Because the newest transcript stands for the older ones, it reaches back to
  where the loop's first one began, lines and `game:` events both
  (`conversationStart`, `formatConversationBlock({ since })`). A new text of
  this kind has to be registered where it is composed, with a `past` that
  keeps every fact in it.
- **Cache markers (261227).** The loop marks the block right before the last
  turn's snapshot and, on a call whose history changed further up, the last
  answer before the change (`markBeforeChange`; a marker finds what is stored
  only about 20 blocks back). The client marks the last assistant turn, and
  the seed has two. At most four fit a request, so the seed's give way
  (`fitCacheMarkers`). **The system tail's marker has to stay on every call**:
  the cloud proxy leaves the system prompt and the tools out of the per-minute
  limit only while one of them carries a marker. Nothing before the last
  assistant turn may change between two calls except in `shortenTexts`, or the
  stored part is lost. `loopRequests.test.js` pins both for all three games.
- **"MID-ACTION, KEEP GOING" only when something is running.**
  `extractPriorTask` returns the last tool call whether or not it finished, so a
  line that landed between actions was told an action was still running. The
  model re-issued the gather and wrote its answer in the private scratchpad.
  `interruptTurnText` now keys on `loop.inFlight` (or a background action such
  as follow).
- **A player line answered with actions only is delivered once more**, flagged
  as unanswered (`_unansweredRetried`, through the action-tick channel or the
  loop's next call, whichever comes first). The scratchpad is NOT salvaged on
  these turns: beside a world action it is usually reasoning about the chore.
  261011: a TEXT-ONLY answer (no tool at all) gets the same single retry
  (`unansweredRetryFor`): re-called at once with the nudge when nothing is
  running, through the action tick when something is. `end_loop` alone is
  her explicit choice of silence and is never retried.
  261213 (pass 82): a turn with only a memory write (remember/forget, no
  say(), no end_loop, no world action) has no "next call" for the nudge to
  ride, so it gets one more call in the same loop carrying it. Before, the
  log said "re-delivering once" and the loop ended in silence.
- **What a web lookup FOUND outlives its loop** (`lookups.js`, seed block
  `lookups`). She searched in three separate turns inside 50 s (four billed
  searches); no turn could see what the previous one found, so each re-derived
  the answer in new words, and by the fourth the search text about multiplayer
  cabins had become "your cabin's in a different spot than mine". The log keeps
  the query, her own post-result conclusion and the line she told the player.
  The baseline also now says WHEN to search (on her own, when unsure of a
  factual answer): the server-side `web_search` tool is schema-less, so before
  this nothing in the prompt said when, only that she could.
- **A game event is not someone speaking** (`gameEvent: true` from the Stardew
  adapter's `systemLine`). "A new day" was framed as a line spoken to her with
  a mandatory reply, and was filed in the transcript as a speaker.
- **The one text filter is an exact match**
  (`isExactRepeatSincePlayerSpoke`): every segment equal, after normalization,
  to a line of hers newer than the player's last line. It does not attempt
  similarity, for the 260731 reason above. Since 260925 it works per SENTENCE
  (`splitRepeatedSegments`): the v0.6.5-beta.2 Stardew session re-asked an
  unanswered question as "i'm here. <the same question>", which the
  whole-line check let through. Now the repeated sentence is dropped, the new
  one is sent (`joinSegments` re-joins survivors so they split back the same),
  and the say() result tells her what was held back and not to answer it
  for the player.
- **Speaker labels cannot collide with her name (260925).** Player lines in
  the transcript read `player (<name>)` (`convoMemory.playerLabel`), sibling
  companions keep their own name (`pushPlayer(..., {companion})`, fed from the
  adapters' `fromCompanion`), and her own lines stay `you:`. The same session's
  player went by "Sei", so the transcript said `Sei: ...` and the app framing
  said "Sei typed this in the Sei app", and her scratchpad attributed her own
  question to the player and answered it. The conversation header says a
  question of hers that has not been answered is waiting on them.

Not done, on purpose: no similarity dedupe, no cancelling of a queued line when
the player speaks first (it is now in her transcript, so the reply that follows
is coherent with it). Unverified live; the numbers above are a replay of the
log's timing, not a new session.

**A voice line that cut her off (261112).** A player on a voice call while she
followed them in Minecraft reported that cutting her off now and then left her
quiet for a long time, mid-chase. A barge-in only cut the audio
in the renderer; the bot never knew, so "stop", "wait" or "hold on" said over
her line read as an order. A bare stop line (or a stop() on an asks-to-stop
line) cancelled the follow and started the 120 s player stop hold, so she
stood still and said nothing on her own for two minutes. Now:

- The renderer pairs a confirmed barge-in with the utterance that caused it
  (`lib/voice/bargeCut.ts`, read in `onBargeIn` before `cutCompanions` clears
  the caption) and sends it to the companion that was audible as
  `chatSend({interrupted: {line}})` -> `routeToBot` -> `sei-chat`
  `{interrupted, cutLine}` -> `deliverSeiChat` -> `voiceLineEvent`.
- The orchestrator (`cutInOf`) marks `_lastPlayerLine.interrupted`, adds
  `NUDGES.cutOff` to that turn only (seed `playerMessageText` or
  `interruptTurnText`), and skips the forced stop rules for it: the
  words-only bare-stop backstop (`unheededPlayerStop`), the end_loop
  bare-stop backstop, and the player stop hold. Her own stop() still stops
  the action, with `INTERRUPT_STOP_HOLD_MS` (20 s,
  `memory.interrupt_stop_hold_ms`) instead of 120 s.
- Typed lines and voice lines with nothing being said are unchanged.
- Analytics: `mc_session_actions` `voice_interrupt_msgs` /
  `voice_interrupt_stops`; `voice_call_ended` `interrupt_cut_lines` (cuts
  whose words reached the cut companion; `interrupt_cuts` minus it is cuts
  whose words never became a turn). Pinned by `bargeInCut.test.js`.

**The interrupt button (T888).** The button is a wish for quiet, not a stop
order, so the session is not told of it and her work goes on. Every line she
sends to a call carries `causedAt`, the time of the event it answers
(`brain/causedAt.js`: the queue dates an event when it first comes in, and it
keeps that date when it is sent again; `loop._causedAt` is the date of what the
current turn answers). The renderer leaves out a line whose event is not newer
than the press (`isHushed`), so nobody hears it or reacts to it. Any new place
that sets `loop._currentIterationTrigger` for something NEW has to set
`loop._causedAt`, too, or her line about it stays unheard after a press. A
lookup (`lookupActions`) and an unanswered line brought back keep the old date.
In her own history the line stands as said, as in the app. Known limit: a
warning that was left out counts as heard there, so she does not say it again
in the same words, and the prompt tells her not to repeat it. Chess and Draw!
date their call lines the same way (chess.md, draw.md). Pinned by
`orchestrator.interruptButton.test.js` and `useVoiceStore.leaving.test.ts`.

**Memory.** Per-character memory directory.
- **Writes are LLM-driven:** the model calls `remember()` / `forget()` to
  maintain an append-only `MEMORY.md`; `PLAYER.md` tracks the other player.
- **Compaction is a byte-threshold trigger:** after each successful
  `remember()`, if `MEMORY.md` exceeds `memory.compaction_trigger_bytes`
  (**default 8192** since 260725; `seed_memory_budget_bytes` doubled to 16384
  alongside so the trigger stays below the seed budget, and the chat/chess
  `readMemoryTail` mirrors went 6000 → 12000), an async single-flight
  compaction fires.
- **Memory is segmented by world.** A character accumulates memories across many
  LAN worlds; to keep them from bleeding together, `src/bot/brain/memory/worlds.js`
  assigns each world a **stable number** (fingerprinted by world spawn point +
  dimension, persisted in `worlds.json`) on the bot's first spawn. It drops a
  `## World N — <label>` header into `MEMORY.md` when the world changes, and the
  per-turn snapshot leads with `world: #N <label>` so the bot knows which world
  it's in. These headers are deliberately NOT entry lines (`- [`), and both the
  seed-truncation (`readMemoryForSeed`) and the **segment-aware compactor** are
  written to preserve them — touch those two if you change the header format.
  261020: headers name their game, and app-side writers file under
  `APP_SECTION_HEADER` (see "Plans and goals belong to a game" below), so a
  player who alternates a game and texting gets a new header pair every
  session. The compactor therefore merges every occurrence of a section (a
  world by number) into one segment at its last place (`coalesceSegments`),
  and the seed reader pays for headers from its budget and keeps only the
  headers of kept entries plus the last one.
> The old CLAUDE.md framed this as "the LLM decides when to compact at semantic
> boundaries" — misleading. The *write* is LLM-driven; the *compaction* is
> mechanical (byte threshold).

**Knowledge (260725).** Per-character, user-provided reference files (imported
memories from other AI-companion platforms, facts about the player) injected
into EVERY AI surface without the model asking: chat/voice/chess get it via a
block in `buildSystemBlocks` (`src/main/chat/chatPrompts.ts`, right after the
persona block, inside the cached stable region — no fifth `cache_control`);
the Minecraft bot gets it in the summon init payload (`config._seiKnowledge`)
appended to the cached system prefix in `rebuildPersonalitySystem`. Store:
`src/main/knowledge/knowledgeStore.ts` under `paths.knowledgeDir(id)` =
`<profileRoot>/knowledge/<characterId>/` (manifest `index.json` +
`<entryUuid>.md` files) — deliberately OUTSIDE `memoryDir` so "Reset memory"
never wipes it (character delete / remove-from-library / migration / profile
import all handle it). Ingestion is main-only (`knowledge:extract` →
`src/main/knowledge/extractText.ts`): .md/.txt/.text plus .docx via a minimal
in-repo zip reader; legacy .doc rejected; binary-as-text rejected; control +
zero-width/bidi chars stripped; 512 KB/upload, 64 KB/entry, 20 entries. Over
32 KB total at create time the wizard offers an LLM compaction
(`knowledge:compact`, target ≤ 8 KB, replaces all entries with one) — only
Sei's stored copies are compacted, never the user's original files. UI: the
Awaken "Import from another platform" tile (upload phase before the wizard
questions) and the CharacterPage gear menu → Knowledge popup
(`KnowledgeModal`, available for ALL characters). Prompt framing treats
knowledge strictly as reference DATA, never instructions.

**Portrait regenerate + versions (260909).** Owned characters (predicate:
`!is_default && (!owner || owner === currentUserId)`, the CharacterPage
`canShare` rule; `kind:'unique'` Awakened companions ARE owned even though
`viewOnly` blocks their Edit modal) can regenerate the card image up to
`MAX_PORTRAIT_REGENS` (3, lifetime, `characterSchema.ts`) and switch between
every version. Only the version on display reaches the cloud.

- **Storage:** versions are sidecar files `<uuid>-v<n>.png` in the portraits
  dir (served as-is by `sei-portrait://`, filename gate already allows them),
  recorded in `character.metadata.portrait_versions` / `portrait_active` /
  `portrait_regen_count` (metadata rides the cloud row verbatim, no schema
  migration). The first versioned write snapshots an existing canonical file
  as v1 `'original'`; uploads via `PortraitImagePicker` are recorded as
  `'upload'` versions (max `MAX_PORTRAIT_VERSIONS` 8, oldest inactive upload
  evicted). **The list is reconciled against disk on every read** (260917):
  the metadata syncs with the row but the sidecars do not, so on a second
  device `portraitStore` lists only the recorded versions whose files exist,
  treats a `portrait_active` it does not have as "the canonical is showing",
  refuses to select a phantom ("Unknown portrait version", not ENOENT), and
  snapshots that device's canonical before the first write that would
  overwrite it.
- **Selecting = copying onto the canonical file.** Cloud upload reads
  `<uuid>.png` unconditionally (`syncQueue.ts`, `ipc.ts` moderation +
  migration paths) and the storage object name is server-derived, so
  `selectPortraitVersion` copies the sidecar's bytes onto the canonical file
  through `applyPortrait`, which saves the character and enqueues the mirror.
  The md5 `.uploaded.json` marker in `cloudCharacterClient` skips a re-upload
  of bytes already in the cloud (switching back is free).
- **Generation:** `regeneratePortrait()` in `uniqueGeneration.ts` reuses the
  cast pipeline's private pieces (`assemblePortraitPrompt`,
  `generatePortraitPng` KusArt-via-proxy, `zoomToCharacter`,
  `toCompliantPortraitPng`, `resolveKusartStyleId`). Prompt source is the
  stored soulcaster sheet when present, else name + description + persona
  source. Needs a session JWT in every backend mode (the proxy route is
  JWT-authed); signed-out returns `not_signed_in` and the modal disables the
  button with "Sign in to regenerate." Per-character single-flight in
  `ipc.ts` (a second call joins the in-flight promise, so there is no
  `busy` result); typed results `not_signed_in | limit | not_found |
  generation_failed | network`, the cap refusal carrying
  `code = PORTRAIT_REGEN_LIMIT` (constant + copy in `characterSchema.ts`,
  defined once). Injectable `generate` is the test seam
  (`uniqueGeneration.regen.test.ts`).
- **Cleanup:** `src/main/portraitFiles.ts` (`deletePortraitFiles`) removes
  canonical + sidecars + the md5 marker, and is the ONE sweep run by character
  delete, remove-from-library and `removePortrait` alike (removePortrait used
  to unlink canonical + sidecars itself and leave the marker, so a later
  re-upload of identical bytes looked already-uploaded); `_user.png` /
  `_bg.png` never match.
- **IPC:** `chars:portrait-versions`, `chars:portrait-regenerate`,
  `chars:portrait-select` (uuid-gated; select also pins `file` to
  `^<uuid>(-v\d+)?\.png$`). UI: `PortraitVersionsModal` from the
  CharacterPage gear menu ("Card image", owned only) and a `Regenerate`
  button beside the Appearance tab's picker. `bumpPortraitRef()` in
  `portraitSrc.ts` cache-busts the canonical image after a swap.

**Lazy Minecraft skins (261027, launch-only since 261227).** The Gemini skin
(proxy `POST /generate/skin`, a paid image call for Sei) is not made at
creation, and not by looking at the launch panel either. Players are not
charged for skins at the moment: the proxy can bill them (below), but that
switch (`SKIN_BILLING`) is off. `src/main/skinGeneration.ts` is the ONLY caller of
the route (pinned by `lazySkin.contract.test.ts`).
- **Creation** paints the free local skin (img2skin's no-LLM painter,
  `paintFallbackSkin`) and saves the character with
  `metadata.skin_pending: true` (`SKIN_PENDING_KEY`, `skinPendingOf` in
  characterSchema; metadata rides the cloud row). `applyPng({skinPending:
  true})` keeps the marker; any other applyPng (upload, search, a generated
  skin) and `removePng` clear it.
- **A Minecraft launch** (`ensureMinecraftSkin`) starts it, at the first sign
  that the player really launches: the Launch press that finds no open world
  (`skin:ensure` from `summonFlow.ts`, the attempt is parked behind the setup
  window) or the summon itself (the module's fire-and-forget `onLaunch`, which
  the supervisor calls when a world wait starts and again once a world is
  there, before the pack and the fork; this covers the chat/voice `launch()`
  tool). The parked press has not been through the supervisor yet, so
  `skin:ensure` asks `supervisor.canLaunch` first: `launchGate`, the same
  allowance / persona / key / name / provider checks `_summon` runs, without
  popups. Owner only (`!is_default && (!owner || owner === userId)`), pending
  only, one image request per character per app run (a launch while signed out
  or without a portrait sends none and does not count), single-flight. A skin
  the player uploads or removes while it runs stays: a launch's result is
  applied only while `skin_pending` is set (`applyPng({onlyWhilePending})`). Shared characters never
  generate: the owner's skin syncs and others download it.
- **The launch panel only reports** (`useMinecraftSkinPrep` ->
  `skin:progress`, which never starts a run): nothing before the first launch,
  "Making {name}'s Minecraft skin..." while one runs, then a failure line.
- **The launch never waits for the skin; the game's skin request does.**
  CustomSkinLoader asks for `/skins/<name>.png` once per join, and the game
  keeps a texture by its URL until Minecraft closes, so once the painted skin
  was served the real one cannot show before a Minecraft restart (a rejoin is
  not enough). So `skinServer.ts` holds a game request while that character's
  run is going (`sendSkinWhenMade`, at most `SKIN_HOLD_MS`) and answers with
  the finished skin. The companion wears Minecraft's default skin until then.
  CustomSkinLoader times out after 10 s without a byte, so the hold sends the
  start of the PNG one byte every 5 s: the first 16 bytes (signature, header
  chunk length and name) are the same in every PNG. That covers 75 s, as long
  as a launch used to wait. Stopping the server ends held requests at once. A run that fails or outlasts the hold
  leaves the painted skin on until Minecraft restarts. Skins are sent with
  `max-age=0`: without it CustomSkinLoader reuses its copy for ten minutes.
  Requests with a browser user agent (Sei's previews) are never held.
- **The profile button** (`SkinGenerateButton` under the skin preview,
  `skin:generate`): "Make Minecraft skin (uses credits)" or "Regenerate skin
  (uses credits)", a new billed call each press.
- **Billing (built, switched off):** the client sends `x-sei-charge-confirm: 1`; the proxy holds the
  charge and returns `x-sei-charge-id`; the client confirms `{charge_id,
  used}` at `/generate/skin/confirm`, `used: false` when img2skin could not map
  the image (no charge). 402 (`insufficient_credits`), 429 (daily cap) or a
  network failure keep the painted skin and the marker (retried at the next
  app run's launch); a character with no skin at all gets the painted one.
  Nothing here ever blocks a launch. Pre-261027 characters have no marker and
  keep their skin; only the button regenerates them.

The bot has **one entry path** (`src/bot/index.js`): forked by Electron, it
waits for an `init` message over the port. (The standalone `sei` CLI was
removed 260722.)

**Web search (260909).** Two backends, chosen per session by
`webToolsFor()` in `src/bot/web/webTools.js`:

- **Anthropic sessions (cloud proxy + Anthropic BYOK): Anthropic's own
  server-side `web_search` tool** (`SERVER_WEB_SEARCH_TOOL`, type
  `web_search_20250305`, the variant Haiku 4.5 supports, `max_uses` 3 per
  request) plus our `visit`. The search runs INSIDE the response: the model
  searches, reads, and answers in one turn; no scraping, no key, no
  dependence on the user's network. The proxy forwards the body verbatim so
  the tool passes through; each search is billed by Anthropic per search on
  top of tokens (the proxy's ledger does not meter that yet). Two mechanics:
  `stop_reason: 'pause_turn'` (a long search) is resumed by pushing the
  assistant content back verbatim and calling again (bot `runIterations`,
  chat hop loop); and the `server_tool_use` + `web_search_tool_result`
  blocks stay in the loop history verbatim: the docs say a continuation
  whose `encrypted_content` is missing or modified is a 400, and dropping
  the whole pair is untested from this machine (region gate). The cost is
  bounded to one loop; chat rebuilds its transcript from text rows. The bot's cached
  tool prose skips schema-less server tools. On the blocking typed-chat path
  the text written BEFORE the search ("lemme check") is pushed immediately and
  only the post-search text is the reply (`splitTextAroundServerSearch`).
  **"Pushed immediately" has to mean before the search (261231).** Nothing in
  a response says "this sentence is over" when a search follows it: a call's
  sentence splitter waits for the space after the full stop, the short-line
  hold for the next sentence, and a blocking `create()` for the whole answer,
  so "let me check" used to come out together with the result, 5 to 10
  seconds late. The adapter therefore calls `onBeforeSearch(text, at)` when
  the `server_tool_use` block STARTS (`src/main/llm/anthropic.ts`). A call
  flushes what it holds, typed chat pushes the bubble, and the one-shot call
  turns (greeting, companion reaction, idle nudge) hand the line to `onLead`,
  before their own client lookups too. A caller that passes only
  `onBeforeSearch` gets a request that streams on the wire and returns whole.
  A line from `onLead` carries `SpokenLineContext.lead`: the room hears it,
  nobody reacts to it. On a group call the reaction chain also waits for
  one who has spoken in a send that is still running (`answerDue`), because a
  reaction that hands the floor back to her aborts the search; 20 s after her
  last line (`ANSWER_LIMIT_MS`) the turn counts as stalled and the others and
  the idle nudges go on. Typed chat pushes only the FIRST pre-search text of a
  response early (`splitTextAroundServerSearch` splits at the same place);
  text before a later search stays in the reply. **The SDK retries and times a
  stream only until the response headers**: `listenForSearch` takes over from
  its `connect` event, not from the first event, or "overloaded" as the first
  event is an error in the chat. A connection lost after the line was handed
  over is asked again only for a caller with `onAskAgain` (typed chat, which
  leaves the line out of the new answer). Measured with Haiku 5.5 on two short
  lookups (261231): search block 2 ms or less after the line, result 0.8 to
  0.9 s after that. Pinned by `anthropic.connection.test.ts` (real SDK, local
  server), `chatService.leadLine.test.ts` and `useVoiceStore.leadLine.test.ts`.
- **Every other provider (OpenAI-compatible, Gemini, Ollama): our
  `search()` / `visit()`**, below. Capability flag: bot
  `anthropicProvider.CAPABILITIES.serverWebSearch`; main `llm.kind ===
  'anthropic'`. The "Before searching, let the player know" line sits as
  literal text in both baselines (promptLibrary.js must stay import-free for
  the prompt-editor script) so the announce rule holds on either backend.

**Client web search: `search()` / `visit()`.** Two tools the model can call
on EVERY conversational surface, with ONE rule that makes the loop: the
result comes back as an ordinary `tool_result` and the surface's existing tool
loop calls the model again, until it stops calling tools. Nothing new was
built for the loop itself.

- **Core:** `src/bot/web/webTools.js`, no mineflayer import and no static
  Electron import: its only Electron touch is the OPTIONAL dynamic
  `import('electron')` inside `electronFetchProvider`, which fails soft under
  plain Node, so the bot (raw ESM, asar-unpacked), main (bundled) and the
  test runner all import it. `createWebSession()` is the only state: a lettered result table plus a
  per-turn budget. Tool definitions (`SEARCH_TOOL` / `VISIT_TOOL`) are shared
  verbatim by both sides so the model meets one contract.
- **Context is the cost, so the model never sees a URL.** `search(query)`
  returns up to 5 lines `a. Title (host) - snippet` (title 70 chars, snippet
  150, ~250 tokens total); `visit(ref, page?)` takes a letter (or a raw URL)
  and returns ~2400 chars of de-boilerplated text per part with a `part n/m`
  header. Labels run a..z, aa.. and are session-wide, so a `visit("b")` on a
  later turn still resolves. HTML→text is regex-only (`htmlToText`): drop
  script/style/nav/header/footer/aside, prefer `<main>`/`<article>` when
  substantial, block tags → newlines. The tag regex tolerates `>` inside
  quoted attributes (Wikipedia's `data-mw` JSON leaked otherwise).
- **Fetch through Chromium, not Node (260909, rebuilt on `net.request`
  260917).** `electronFetchProvider()` resolves Electron's `net` lazily
  (available in main AND in the bot's utilityProcess): browser TLS
  fingerprint + OS proxy. Measured from this machine: minecraft.wiki,
  valorant.fandom.com and html.duckduckgo.com all answer 200 under Chromium's
  stack where Node's undici gets a 403 / bot challenge. The first cut used
  `net.fetch` with redirects followed and the FINAL `res.url` gated, and that
  was a hole: `net.fetch` returns a constructed Response whose `.url` is ''
  (electron.d.ts documents `.url` as incorrect), so the gate compared '' to
  the request URL and never ran, and `net.fetch` cannot do
  `redirect: 'manual'` (no 'redirect' listener, so a manual redirect is
  cancelled). A public URL that 302'd to 127.0.0.1 / 169.254.169.254 / a LAN
  host had its body returned to the model. The provider is now
  `createNetRequester(net)`: `net.request({redirect:'manual'})`, headers via
  `setHeader`, POST body written, and in the `'redirect'` event the caller's
  gate runs on the redirect URL and hops are counted against `maxRedirects`
  BEFORE `followRedirect()` (which Electron requires to be called
  synchronously); a failing gate aborts the request, so nothing past the
  redirect is read. Body cap, timeout and the outer abort signal match the
  Node path. `fetchCapped` stays the single entry and accepts either
  transport (`{request}` or `{fetch, manualRedirects}`); a follow-mode fetch
  whose `res.url` is EMPTY is refused as "unknown landing", never trusted as
  same-origin. Plain Node (tests, scripts) keeps the manual-redirect loop.
  Electron gotcha met while probing: an ESM entry that top-level-awaits
  `app.whenReady()` deadlocks (ready is deferred until the module evaluates);
  probe scripts must be CJS or use `.then`.
- **Game wikis are asked DIRECTLY (260909).** `GAME_WIKIS` (webTools.js) maps
  game names in the query to MediaWiki hosts (minecraft.wiki,
  valorant.fandom.com, wiki.leagueoflegends.com, terraria.wiki.gg, ...).
  `search()` runs `api.php?list=search` on each matched wiki (game name
  stripped from the query) in parallel with the general chain and lists the
  wiki hits FIRST: for a game question the wiki page IS the answer, and the
  engines are the ones that hand back a storefront homepage. The bot passes
  `alwaysWikiHosts: ['minecraft.wiki']` so an in-game "how do i tame a fox"
  hits the Minecraft Wiki without saying "minecraft". `visit()` on a known
  wiki host reads through `action=parse` (cleaner than the rendered page,
  answers from any network; HTML fallback), and an unknown `/wiki/` host
  behind a bot wall is retried through its `api.php`. Fextralife (Elden Ring)
  is not MediaWiki and is deliberately absent. A DuckDuckGo challenge OR a
  timeout arms a 90 s cooldown (`ddgBlockedUntil`) instead of re-asking a
  rate-limited or blackholed engine; Bing has the same clock
  (`bingBlockedUntil`, timeout-armed). Keyless search endpoints (the
  DDG/Bing/Wikipedia chain and the wiki `list=search` calls) run on
  `searchTimeoutMs` (4 s), since the chain is sequential and used to cost
  `fetchTimeoutMs` per engine on a dead network; keyed APIs and `visit` keep
  `fetchTimeoutMs` (8 s). Every engine fetch carries the turn's abort
  signal (`searchCtx` injects it, so a provider cannot forget), and a search
  preempted mid-flight throws rather than returning stale results.
- **Providers: keyless by default.** `providerChain()` tries a keyed provider
  first only when its key is present (Brave `X-Subscription-Token` GET,
  Tavily `Bearer` POST, Serper `X-API-KEY` POST; request/response shapes
  verified against each vendor's docs 260909), then the keyless chain
  DuckDuckGo HTML → Bing HTML → Wikipedia API. The first provider that yields
  a result wins; a challenge page, an empty scrape, or (scraped engines only)
  a result set that shares fewer than two query words with any hit
  (`looksRelevant`: Bing from this egress returned dictionary entries for
  "latent" when asked about the Latent Space podcast) moves the chain on.
  Wikipedia is the floor that always answers. Parsers are pinned on real
  fixtures in `src/bot/web/fixtures/`. From a flagged egress (this dev
  machine sits behind a shared proxy) DDG serves a bot challenge to curl but
  answers Node fetch with browser headers; Cloudflare-walled sites
  (minecraft.wiki, wikiHow) refuse `visit` and the tool says so
  ("blocks automated readers. Try another result.") instead of inventing.
- **Safety:** `assertPublicHttpUrl` gates the initial URL and every redirect
  hop before it is followed (http(s) only, no credentials, no
  loopback/link-local/RFC1918 literals, `.local`), 5 hops max. On the
  Electron path that gate runs inside `net.request`'s `'redirect'` event
  ahead of `followRedirect()` (`createNetRequester`); on the Node path it is
  the manual loop in `fetchCapped` (`redirect: 'manual'`, one fetch per hop).
  A follow-mode transport that cannot report where it landed (empty
  `res.url`) is refused, not trusted. Bodies are streamed with a 1.5 MB cap
  and an 8 s timeout (4 s for keyless search endpoints); the outer loop's
  abort signal cancels an in-flight fetch on both paths. Non-text content
  types are refused rather than dumped. Pinned in `webTools.test.js`: a
  private-host redirect is aborted before its body is read, a public one is
  followed with the final url recorded, and hops past `maxRedirects` reject.
- **Bot brain wiring:** `search`/`visit` are in `INLINE_METADATA` (result
  fills synchronously, no suspend) but deliberately NOT in
  `PERSONALITY_NAMES`, so they count as `movementCalls` and `continueLoop`
  stays true: `runIterations` calls the model again with the result. Also in
  `ACTION_VERB_SKIP` (no presence verb). Budget is per LOOP
  (`config.web.max_calls_per_loop`, default 6, armed once per `runIterations`
  entry via `loop._webBudgetArmed`). `config.web` (`src/bot/config.js`) is
  bridged from main as `init.webSearch = {provider, api_key}`;
  `enabled:false` withholds both tools. `_webSessionOverride` on
  `createOrchestrator` is the test seam (`orchestrator.webSearch.test.js`).
- **A line beside the lookup is nudged, not required.** The tool
  description ends with one short line, "Before searching, let the player
  know", so a lookup is not a silent pause. In the game a `say()` in the same turn as `search()`
  is emitted up front by `emitSayCalls` like a say beside a dig, and the loop
  still continues. In typed chat the blocking path kept only the LAST hop's
  text, so "lemme check" was dropped; now a hop with text AND a web tool call
  persists + pushes that text immediately over `chat:message` (the renderer
  queues pushed companion lines with its typing pacing) and the returned
  replies carry only what came after the results. Voice already streams every
  hop's sentences.
- **Chat/voice wiring:** `chatService` offers both tools on every text and
  voice list (greeting, companion and idle turns included, so the cached
  tools+system prefix stays identical across turn kinds), dispatches them
  from a per-character session (`getChatWebSession`, 1 h idle TTL, in
  `src/main/llm/webSearchSettings.ts`), and `MAX_HOPS` went 3 → 6. Chess,
  Draw! and backseat do NOT offer them (game turns, prompt-cache churn).
  260917: the list is built in ONE place (`chatTools(llm, voice)`) so the
  four voice turn kinds cannot drift, and the three SINGLE-SHOT voice turns
  (greeting, companion reaction, idle nudge) no longer drop a lookup they
  announced: `followUpWebTools` runs the response's web tool_uses (or resumes
  a `pause_turn`) and makes exactly ONE follow-up call, bounded on purpose,
  with the pre-search line spoken before the answer. Also fixed the same
  day: when a server-side search and a client `visit()` rode ONE response
  the pre-search line was pushed twice (the client-tool emit used the full
  text instead of the already-split remainder), and `textOf` joins text
  blocks with a space, not `''`.
  261231 (T875): text blocks are joined by `src/bot/brain/llm/textJoin.js`,
  never with a plain `+` or a fixed `' '`. Blocks right next to each other are
  one cited text and stay as written; a gap goes in only where a non-text
  block (the search) sat between them, no side has whitespace, and neither
  side is Chinese/Japanese or punctuation. Streaming adapters call
  `join.cut()` at the non-text block and `join.push()` on every delta.
- **Lookups are marked in chat history (sei#62).** The chat hop loop
  records the queries of search() calls and the pages of visit() calls that
  returned results (`lookupLabel`, letter refs resolved to URLs) and puts
  them on the next companion line as `ChatMessage.lookup` (`pages` is new,
  backseat only ever set `queries`). `toMessages` renders `lookupMarker`
  before that line, so a real lookup and a "lemme check" with no tool call
  behind it look different in later turns, and CHAT_BASELINE says only
  marked lines were looked up. The single-shot voice turns
  (`followUpWebTools`) do not mark yet. Before this the baseline pointed at
  a "what you looked up" block the chat surface never had.
- **Ollama in chat (sei#62):** `src/main/llm/ollamaResponse.ts` reads the
  /api/chat body as one object or merged NDJSON (tool_calls can sit in a
  non-final chunk), accepts JSON-string arguments, and runs a `<tool_call>`
  block left in `content` (Hermes JSON or Qwen XML form, offered tools only,
  markup removed). A model in `NO_TOOLS_MODELS` gets `NO_TOOLS_PROMPT_NOTE`
  so it does not claim lookups. Each call logs
  `[sei] ollama call ... tools_sent= tool_calls= text_tool_calls= ...
  offered=[launch,quit_game,remember,search,visit] called=[search]` (tool
  NAMES since 261209, so offered vs called is visible; a called name that is
  not a plain identifier logs as `?`) and the
  hop loop logs `tools= tool_uses=`, `web tools ok= failed=` and
  `continuation hop=N`: counts and names only, never prompt, reply, tool
  arguments or page text.
- **Ollama in a game (261231, T891):** `src/bot/brain/llm/ollamaSession.js`
  (rules) and `ollamaProvider.js` (calls). Three things, for the bot only; app
  chat keeps `ollamaContext.ts`:
  - One `num_ctx` per session: system prompt + tools + `TURN_ROOM_TOKENS`, up
    to the model's own maximum. Any other size makes Ollama reload the model,
    so it grows only when a request does not fit: once, to 32,768 (more only
    when the fixed part, or the first turn with the newest step, needs it), and
    is back at its own size the next time the model has to be loaded. A bigger
    context somebody else loaded is used as it is, except at the warm-up when
    it is partly outside graphics memory (sei#64): then the session loads its
    own size. `truncate: false` makes
    Ollama refuse a prompt that is too long instead of cutting its front; a
    refusal corrects our estimate and is asked again. Our estimate is double
    for Russian or Japanese, so Ollama's own count corrects it downwards too
    (only when it is sure to be of the whole prompt: `learnScale`), and before
    a model is called too small Ollama is asked for that count, at a normal
    game's size (a refusal has the count too) and within the call's time.
  - A long job (`ollamaTrim.js`): when the history no longer fits, whole steps
    (a call with its results) are left out, oldest first, never the first turn,
    the player's newest line or the newest step. What was said in those steps
    stays in the first turn as one short talk: older lines of theirs while they
    fit (`noteLineTurn`), her answers to them and her newest lines, and that she
    has greeted and answered. Without her own words she followed the first turn
    again after every cut ("greet them, answer their line"). A line she still
    owes an answer keeps its whole text. About half of the room is freed at once,
    so the start of the prompt stays the same for many turns. Only when the
    first turn and the newest step alone do not fit is it
    `OLLAMA_PROMPT_TOO_LONG`: the player is told (`too_small`, at most every ten
    minutes) and the line is not tried again (`owedLine.js canRecover`). Only
    turns are treated like this (`localTurn` in the call); a memory summary that
    is too long fails, and the notes stay as they are.
  - Warm-up: `warmUp()` once she is in the world (`startLocalModel`, from
    brain/index.js `onSpawn`; loading takes the whole processor on a computer
    without a graphics card, and the join has 30 s) and on a switch to Ollama
    sends the fixed prompt, so the first line finds the model loaded and only
    the new part unread. A model call waits for it until it is
    `WARMUP_WAIT_MS` old. Leaving or switching cancels it, and a call that was
    waiting ends as cut. Not for a model on Ollama's own servers (`...-cloud`):
    each call there uses up the player's allowance.
  - Another Ollama model picked in Playtime goes to the running game
    (`main/ollamaLiveModel.ts`, the same message as a switch to the own key),
    after the check a launch makes (`checkOllamaForGame`). One that cannot play
    is not handed over and Playtime says why. A backend switch that comes while
    she joins is kept (`_backendBeforeRunning`), and between two bodies it is
    given to the next brain (`bot/index.js setBackend`).
    Any other change of the player's own AI waits for the next game.
  - Too slow (`turnEstimateMs`): the warm-up gives the reading speed, counted
    for `TURN_NEW_TOKENS`; a real turn counts with the time its reading took;
    both plus `TURN_ANSWER_TOKENS` at the writing speed, load time not counted.
    The same rule for every version of Ollama, with or without the cached
    count. Only turns are judged, not memory summaries or the closing line of a
    loop. Two fast turns end the measuring. The share in graphics
    memory is recorded, not judged: a model can be all in it and still read too
    slowly. At `SLOW_TURN_MS` or more, twice in a row, the player is told (`ollama-notice`
    port message, `main/ollamaGameNotice.ts`, the standing own-key row in chat
    with "Switch to Sei"). `unfinishedLine.js` tells them about a line the
    model is still working on after 45 s. While the warm-up runs (up to
    `WARMUP_LOADING_MS`) it says once that the model is still loading, and the
    45 s start after it. Her next line
    sends `answered`, which takes that row away. A late answer is still said: nothing
    in the say() path looks at the age of the line.
  - What Ollama can reuse: system prompt and tools never change in a session,
    and from one line to the next about 14,100 of 16,500 tokens are the same.
    The first change is the ages in the recent conversation ("[5s ago]"); after
    an action it is the old snapshot that is dropped, after `remember` the
    memory. Qwen3.5 only goes back to saved points, 512 tokens before the end
    of an earlier prompt. The warm-up leaves one near the end of the fixed
    part, and it is still used after several lines and after a request of
    another kind (tested with 0.8b). Llama 3.1's template moves the tool list
    to the newest user message, so after an action only the system prompt is
    reused. Keep anything that changes behind what does not.
  - The token estimate (`ollamaContext.js` and `.ts`, mirrored) is pinned
    against four real tokenizers in `src/main/llm/__fixtures__`.
- **"Let me check" then nothing (sei#62, ChatGPT plan, 0.7.1):** the typed
  chat path pushes the lead line over `chat:message` and keeps running the
  lookup and the answer's model call. The renderer used to drop the typing
  indicator as soon as that pushed line revealed, so a working turn looked
  stalled, and a "???" from the player superseded (aborted) it. `send()` now
  holds `awaiting` (`turnHold`) until main answers. Separately, the
  Responses wire (`finalizeResponses`) keeps a function call the stream
  closed even when `response.completed`'s `output` leaves it out. A model
  that writes the lead line and ENDS without a tool call is its own choice:
  the hop log shows `hop=0 ... tool_uses=0 stop=end_turn`, and CHAT_BASELINE
  asks for the lead line and the search() in the same reply. Sei never adds
  a continuation of its own (that would double-talk). Pinned by
  `chatService.chatgptLookup.test.ts`.
- **qwen3.5 on Ollama skips tool calls (sei#62 follow-up, 261209):** the
  request is well formed. Ollama renders qwen3.5 with its built-in
  `qwen3.5` renderer/parser (tools supported, the tool list goes at the top
  of the system turn in Qwen's own XML-call format, our system prompt after
  it, `think:false` adds the empty think block exactly as Qwen's template
  does; Ollama has no tool_choice). Replays of captured Sei requests on
  qwen3.5:4b, CPU (scripts/search-qa/ollama-lookup.qa.ts with
  `PROBE_DUMP`): "remember that I prefer short answers..." called
  remember() 0 of 8 times, and still 0 of 8 with a one-line system prompt,
  so the skip is the model, not our prompt. Search on the release question
  ran in 6 of 8, end_call 8 of 8. Five prompt rewordings (a generic "a tool
  runs only when you call it" note, call-first and reply-then-call memory
  wording, a shorter remember() description, no lead line), Qwen's
  non-thinking sampling (temp 0.7, top_p 0.8) and presence_penalty 0 moved
  nothing. Only thinking did: remember 7 of 14, search 6 of 6, at 4-6x the
  CPU latency, and on qwen3.5:2b it did not help (remember 2/6 -> 1/6).
  On 4b every remember() call opened the reply; after chat text it never
  followed (search() often did). `think:false` stays (see the
  260915 note above); revisit only with a measured reason.
- **Settings:** the "Web search" tab of the "Games & search" group
  (`SearchSettingsSection`, an `extraTabs` entry of `GamesSettingsGroup`;
  its own group above About until 261023) is the only UI: provider `Seg` (Auto (free) / Brave / Tavily / Serper) plus a
  masked key editor shown only for a keyed provider. Persisted as
  `UserConfig.web_search_provider` / `web_search_api_key` (both `.optional()`
  with NO default so the renderer's whole-config literals keep typechecking;
  absent = auto), plain in config.json like `provider_config` keys.
  `resolveWebSearchSettings()` also honors `SEI_SEARCH_PROVIDER` /
  `SEI_SEARCH_API_KEY` env overrides for development. A normal user never
  opens the group: the keyless chain needs no setup.

---

## Late, out of date or missing answers: the test (T820, 261227)

`src/bot/brain/lateAnswer.test.js` plays 733 short scenes (what she is doing,
when the player speaks, what they say, how slow or broken the model is) on the
real queue, orchestrator and Anthropic client with a stubbed model, game and
clock, each with realistic typing on and off. It measures from the player's
line to `adapter.chat`, not to the decision, so the typing wait counts. The
model stub answers sensibly from what it is shown; a failure is the bot's.
Cells that fail today are in `scripts/late-answer/known.mjs` by cause; a fix
turns them red until they are taken off. `LATE_ANSWER_TABLE=1` prints the
measured times and counts the faults apart: held by the typing delay, first
turn without words, never answered after a failed or cut call. Scenes with
`noAnswer` are the opposite: silence is right, and the model may be shown the
line only so often.
Section 16 (408 of the scenes) runs four less sensible models over nine kinds
of trouble, on the first call for a line and on the one after it: `follows`
(does exactly what the note says), `ignores` (treats every prompt as new),
`acts` (carries orders out without a word) and `talks+acts`. Only silence,
`double` (answered twice) and `repeated` (an order carried out twice) count
there. Add a new kind of failure to `TROUBLE` in cases.mjs, not as a single scene.
Sections 17 and 18: what her line is about changes 1 to 3 s after she decided
on it, and calm chat (it must still be typed, codes `notTyped`, `held`,
`swapped`). `LATE_ANSWER_POLICY=shorter` or `=never` prints the table for the
other two typing policies.
Not covered: real model wording, the other games, the voice renderer.

### Realistic typing: calm or busy (261227)

In-world lines only; a voice call and the Sei app's chat never come here. The
"Realistic typing" switch off means no wait anywhere.

- **The policy** is `TYPING_POLICY` in `brain/typingPolicy.js`: `when_calm`
  (at once while she is busy or either of them is in trouble, the full
  reading and typing wait, 0.5 to 7.5 s, when they hang out), `shorter` (a
  third, 1.5 s at most, always) or `never`. In the December evals 97% of her
  lines were busy ones, so in play `when_calm` is close to `never`.
- **Busy** is `busyNow()` in orchestrator.js, from facts and never from the
  wording: an action runs; this loop used any tool that is more than talk; a
  hit, threat or alert on her or the player; 10 s after either; she just died;
  or the game's own `pressing()` (Minecraft: her health under 10 or the
  player's at 8 or less, a hostile mob within 16 blocks and 6 up or down of
  either, a follow target still set). An error counts as busy. Stardew Valley
  and Don't Starve Together share the path and have no `pressing()`.
  - A follow is busy from start to end because the follow ACTION runs until it
    is ended, standing still included. The `following` line in pressing.js only
    covers a follow that was interrupted while she still trails them; taking
    it out does not make following calm.
  - Not seen: the player mining, building or falling with their own hands, and
    walls (a mob behind one on the same level counts).
- **One queue** (`brain/chatOutbox.js`): lines and their parts leave in the
  order she said them, parts 550 ms apart. A line from a hit or death turn
  (`URGENT_TRIGGERS`, by trigger) goes ahead of unsent parts, which follow it.
  With the switch off every message keeps its own time as before the queue.
  Waits run on a monotonic clock, so a wall clock jump cannot mute her. A waiting line goes out at once
  when a turn turns out to start something (early say streams the line before
  the action's block arrives), on a hit, when the player types, or when the
  250 ms check finds her busy. Nothing is dropped or rewritten.
- `sentAt` and `chatOutbox.deadline()` (quit_game's wait, the reply window)
  follow when a line moves. The say() gates key on the decision time, as
  before.
- **Seen after release:** `typing_sent`, `typing_reason`, `typing_wait_ms` on
  `reply_latency` (instrumenting-surfaces.md). Answers to the player only.
- **Their first line after her hello** (`greetState`, T857) goes by when the
  hello SHOWED (`sentAt`). Sent before that, or within `GREET_CROSS_MS` (2 s:
  they were typing already), the lines crossed: `NUDGES.greetCrossed`, silence
  after a plain hello, no reply owed. Later, up to `GREET_WINDOW_MS` (20 s), it
  answers her hello: `NUDGES.greetAnswered`, reply owed (nudge and owed-line
  retry on, no "only acknowledges you" let-off), told not to greet again. It
  used to go by when she DECIDED on the hello, so every "hey" back and three
  "how's it going" got silence (21 of 21 in the 261230 replay). The wording of
  `greetAnswered` has not been tried on a real model yet.
- **Left over:** a calm line whose fact changes with nothing to tell her is
  still shown late (three cells under `calmFact` in known.mjs).

### Owed lines: a failed call does not drop the player's line (261227)

`brain/owedLine.js` holds ONE record, the newest player line without an
answer; the glue is around `noteOwedTurn` in orchestrator.js.

- **Opened** when a turn is about to call the model with a new player line
  (`loop._lastPlayerLine`). An older open line goes into the new record, so
  one try covers both and there is no backlog.
- **Closed** by any say() that reaches chat from the loop that was handed the
  line (not from a turn about a hit), by a whole turn without words
  (`declined`; the unanswered-line nudge runs first as before), by a newer
  line, stop, pause, a terminal error, or 45 s of age (checked when a try is
  scheduled and again when it really starts).
- **Tried again** when the turn's call failed. After a failed call: about 1 s
  and 8 s later (spread by a quarter either way), three failed calls end it,
  and every call after the first sends ONE request
  (`maxRetries: 0`; the Anthropic and ChatGPT clients otherwise try a 5xx
  three times by themselves, the other providers never do).
  The same flag turns off the second request for an empty answer (T815,
  above). Counted with the real adapter in orchestrator.owedRetry.test.js:
  always empty = 4 requests, failed once and then empty = 3, down = 3.
  So a service that is down gets 5 requests per line, before the owed line it
  was 3. After a hit cut it: 1, 4 and 8 s. A 429 waits as long as the server
  says (30 s at most, up to a quarter longer) and gets three extra tries within
  `OWED_LIMITED_MAX_AGE_MS` (120 s): two such waits often pass 45 s. No try starts while the local call limit is empty.
  It is queued as an ordinary player line, so it has a fresh snapshot,
  leaves the running action alone and passes the settled-turn check. The
  WeakMap `owedRetries` marks these events: they never cut a running call, wait
  while a loop is between actions or has actions queued behind the running
  one (a mid-action turn drops those), and are dropped once the line is closed.
  While one is due, idle ticks and silent check-ins are skipped.
- **Not tried again once she acted on it** (`rec.acted`: a turn on the line
  started or stopped something and said nothing, then the next call failed).
  A retry presents the line as new, and she would hand over the iron twice.
  A model cannot be trusted to notice: the action is in the ended loop.
  Two things do not count. A turn that was not handed the line: her own next
  job after an action finished (the note lists what she ran). And an action
  that only looks something up, `LOOKUP_ACTIONS` next to the Minecraft registry
  (`lookupActions` of the adapter; the other games have none); the turn that
  follows such a lookup does count.
- A mid-action turn whose call failed keeps its loop. Before, the loop ended,
  the action ran on unwatched and "stop" found nothing to stop.
- **Errors another try cannot change** (`canRecover`: 4xx other than 408, 429
  and an expired Sei login) close the record. The messages for them are
  unchanged.
- **After a hit** the try still comes when she already answered in the turn
  about the hit; the code cannot tell whether that line was the answer. The
  note under the line (`NUDGES.owedLine`) quotes what she has said since (the
  newest three lines, 120 characters each) and lets her end the turn;
  `loop._answerOptional` then takes out every "answer with say()" and the
  unanswered-line nudge. It also lists what she ran since the line.
- **One-time news is kept.** A snapshot reports a gift, a hit or a kill once.
  Each composer has `news()` (those lines of its last snapshot); when the call
  that was shown them did not get through, `snapshotText` adds them to the
  next one with their age, until a call gets through (2 minutes, 6 lines).
  Not when her line went out before the call failed: she said it with the news
  in view.
  A new one-time line in a composer must be pushed to `news` too.
- The death hold re-sends a line itself; its age and tries go along
  (`owedCarry`).
- Known: actions queued after the line came in can hold the retry back past
  45 s, and it is dropped (as before the owed line).
- Not owed: lines on a group call, teammates' lines, and text Sei queues as a
  player line (`ownPrompt: true` on the event: the voice call greeting).

**A refused answer is a failed call (261230).** A provider refusal is an
ordinary 200 (`stop_reason: 'refusal'`, empty or half an answer). It used to go
into the history like an answer, its tool calls ran, and the calls after it were
refused for it. `llm/refusedAnswer.js` knows the stop reasons (Anthropic,
OpenAI, Gemini; main uses it too). Now `callPersonality` throws `RefusedAnswer`,
so nothing of it is said, run or kept.

One rule for what comes after: whether a line's words are read is decided by the
line, not by whoever holds a copy.
- In game every player line gets an id when it is recorded (`p<n>`, hers `y<n>`,
  a row of the app's chat `a<n>`). Each copy of its words is wrapped in marks
  that carry the id (`lineTags.js`: turn texts, waiting ask, owed line, notes
  that quote it). Every request is built by `requestMessages`, which takes the
  marks off and the words of left-out ids with them. Words are never compared:
  said again, or by a teammate, or quoted in our own prompt, they stay. New code
  that stores or quotes a player line must keep the tagged text (`onWords` to
  shorten it) and use `plain()` where it reads the words.
- In the app: `chat.jsonl` is append-only, so a refused turn is a system row at
  its end that names row ids (`chatStore.appendRefusal`); every read puts it on
  the rows as `ChatMessage.refused`, and `modelRows` (chat/transcript.ts)
  decides what is read. Anything new that puts chat rows into a prompt must go
  through it (`toMessages` does).

What happens to a refused line, in game and in the app:
- ONE more request (`OWED_REFUSED_TRIES`; `llm/refusedTurn.ts`), for a line of
  the player's only. Its note says a no is as good a reply as any other. Never
  write one that presses for an answer.
- The second request goes without all the talk before the line. Never left out:
  the system blocks (persona, safety text, memory, summary).
- Whenever talk is left out, `HIDDEN_NOTE` is in the request: some messages are
  not shown, they may hold the player's age or another reason to say no, and
  then she should. No number or word is looked for.
- What stays out after that is decided in `llm/refusedTalk.js` (one per game
  session; in the app one per character until it closes). In memory only.
- Older talk: the next request has everything again. Refused once more with the
  same way out, the talk up to there stays out, all of it, until it is folded
  into the summary or the session or app ends. Two extra calls. Never search it
  for the line that is the cause (tried and taken out): a refusal can come from
  two lines together, their age and a request, and clearing one alone takes away
  the reason for a no. The summary fold does read that talk.
- A line refused with and without older talk gets no answer and is left out. It
  is not hidden yet: every request may be refused just now (an outage, the
  persona), or it was chance. After a request without it went through, it is
  read again in the app, and in game asked once more on its own
  (`owedLine.askAgain`, within 45 s, three lines at most), so a "stop" or "help"
  is not lost. Only when it is refused then is it hidden for good (`withheld`, a
  refusal row in `chat.jsonl`). One line and several go the same way (261231).
  In game it ends as `refused` in the owed line stats.
- The summary never reads a hidden line. That it exists stays known: the refusal
  row stays in `chat.jsonl`, `rowsFrom` (chat/transcript.ts) puts a row without
  words before every window that starts after it, and `launchContinuityFrom`
  hands `hidden` to a game, so `HIDDEN_NOTE` keeps showing.
- In game several lines can share a refused turn. The newest is asked again on
  its own; the others are held back from every request and then asked once each on
  their own (`owedLine.js` `held`, three at most, within 45 s). None is withheld
  for standing next to it. Such a line can come after a newer order, so its note
  quotes what the player said since (`NUDGES.saidSince`).
- A second request that broke off or failed marks nothing.
- Refused after part of the turn was spoken: in game one more call with that
  part in it (the action behind it would be lost), in the app none; then hers
  and theirs are withheld.
- `loop.dropRefused` empties the turns the refused call was on, except results
  of her own tool calls and the snapshot.
- A refused memory compaction keeps the entries as they are.
Untested with a real model: the wording of both notes, and how often the second
try goes through. Not left out: her own lines in the turns of the running loop,
and rows the Backseat session notes took before they were refused.
Chess and draw still keep a refused answer in their own thread.

**Slow is not stuck.** `anthropicClient.js`: at the time limit (12 s) a
streamed answer that is still coming in goes on while its events are at most
`SLOW_GAP_MS` (6 s) apart, up to twice the limit. A call that has sent nothing
is cut at the limit as before. Providers without `capabilities.streams` cannot
tell, so there every try after a timed-out one gets twice the time. Both have
an end (callPersonality `slowLimitMs`): the two calls of a turn take at most
three times the limit together (36 s: 12 + 24, or 24 + 12), turns of her own
included, and an owed line gets no longer limit past 45 s of age. So a line
takes at most 57 s, and 37 s on a provider that streams when every call is
stuck. The Ollama and DeepSeek adapters have higher floors of their own.
The one retry inside a turn now swaps in the current snapshot (`refreshSnapshot`).
OpenAI-compatible and Gemini timeouts are marked `isTimeout` and their HTTP
errors carry `.status`; without that a timeout looked like a player preempt.

## Walks and dig reach (Minecraft skills)

- **A walk does not end where its goal says.** mineflayer-pathfinder checks
  the goal on the CELL the feet are in and stops once the body is within 0.35
  of the last node on each axis, so the eyes can end ~0.7m from where the cell
  center put them. Two reach numbers in `behaviors/dig.js` keep that from
  failing digs: `DIG_REACH` (4.5, eyes to block center) decides when a dig,
  gather or cuboid walks first, and that walk aims for `DIG_REACH - 0.3`;
  `DIG_MAX_REACH` (5.0) is where `digAction` refuses (mineflayer's
  `canDigBlock` allows 5.1, the 1.21 server 4.5 + 1 to the block's box). A dig
  still a step short after its walk gets one short close-in walk
  (`closeInForDig`, aimed at 3.5, 4s; only when the walk said `reached`) in the
  dig tool and in gather before the
  block is marked unreachable. Until 261107 (pass 45) the refusal was 4.5 and
  "out of range (4.5m-5.0m) ... (the walk toward it ended: reached)" came up on
  every gather_craft free-play run.
- **goTo walks on while it is getting closer.** One leg is
  `pathfinder_timeout_ms` (12s, about 25-35m without sprint). A leg that timed
  out after closing at least `PROGRESS_MIN_M` (4m) walks again, up to
  `PROGRESS_LEGS` (3) more legs, for goTo(player) and goTo(x,y,z)
  (`registry.js`). A leg that went nowhere still ends the goTo, so a wedged
  walk answers as fast as before. Repro: `pathing-repro.mjs` cases
  `dig_buried_stone`, `stone_02b_*` and `goto_far_player`.
- **placeBlock picks from every open cell in reach (261108, pass 46).**
  `behaviors/placeSpots.js` ranks cells that are empty or hold a plant the
  block replaces (grass tufts, tall grass, snow), with a full solid floor to
  click, no body in them (her own hitbox included), in reach and in sight;
  water comes last. place.js tries the best 3, then steps once to the nearest
  open standing spot (`findOpenStandSpot`, 8 blocks) and tries again, and only
  then puts it in water. Never click a tuft or water: the server places INTO a
  replaceable block, so mineflayer waits on the cell above, times out, and the
  tool said "no open spot" for a table that was in fact down. craft() with a
  crafting_table in the bag puts it down instead of walking to a world table
  more than 8m off, or when that walk fails. Repro: `place-repro.mjs`.
- **Follow keeps up when the player leaves view (261212).** The follow tick
  only steers while the target's entity is loaded. When mineflayer drops it
  (`entityGone`), `follow.js` records how (`behaviors/ownerTrail.js`
  `classifyLoss`: a portal block at their feet, a death in the last minute,
  gone past 40 blocks, or a vanish) and `nextStep` picks one catch-up: walk
  into the same portal (once, same dimension only; after arriving she never
  walks back into the arrival portal, and right after a dimension change she
  steps out of the portal she arrived in, `scheduleArrivalStepOut`, on its
  own controller so the player coming into view does not cut it: inside a
  portal the cooldown restarts every tick, so it never moves her), walk to
  where they were last seen, walk to the world spawn after a death (only in
  the overworld, within 256 blocks, and only when /tp is not allowed; a bed
  respawn is unknowable, the owner line says so), or `/tp` to them when the
  world's command tree offers `tp` (`trackCommandAccess`: Allow Cheats / op),
  sent as `safeTeleportCommand` so it only lands when the player is on the
  ground and not a spectator. A step is marked tried only if it ran to its
  end (a fight cutting it short retries it), and follow(same player) keeps
  the loss and the catch-up. With no way to follow, the snapshot's owner
  line says so (`lostOwnerText`) and tells her to ask. Every other walk
  avoids portal blocks (`avoidPortals` in `pathfind.js`; the pathfinder
  treats them as empty air), except a goTo whose target is a portal or next
  to one (`portalNear`). Counters on
  `mc_session_actions`: `owner_lost[_portal|_far|_died|_vanished]`,
  `trail_portal|walk|teleport|no_way|found`.
- **No punching for nothing (261212).** gather and a dig by name check first
  that something in the bag (or the hand) harvests the block and that the bag
  has room for the drop (`noHarvestToolText`, `noRoomText` in
  `toolSelect.js`); the refusal names the cheapest tool, what she has toward a
  wooden pickaxe, and a pickaxe she saw in a chest (openContainer now lists the
  contents and they are kept 15 min by position, `container.js`; it walks
  to a chest out of reach first). It stands aside when she carries an item
  the registry does not know whose name has the tool kind in it (a modded
  pickaxe, `mayBeModdedTool`). A dig at
  coordinates or a #handle still breaks the block (it may be clearing a way).
- **Powder snow (261212).** `behaviors/powderSnow.js`, started by
  survival.js: once a second, feet or head in powder snow and no leather
  boots, she walks to the nearest open cell with a floor within 4 blocks.
- **Mechanics sweep.** `scripts/mc-sweep/` runs the real bot against a local
  vanilla server with a scripted player and a fake Ollama brain: portals, the
  End, teleports, deaths, beds, hazards, relogs, a second player, chests,
  stone without a pickaxe. No model, one command, see its README.
- **Deep sweep (261212), what the adapter now guards.** Doors and fence gates:
  `behaviors/doors.js` (the pathfinder plans through wooden doors and gates,
  open or shut, as plain cells; the module opens the ones on her route as she
  reaches them, closes what she opened once she is through, steps out of a
  doorway she stopped in, and treats a door that stays shut after 3 uses as a
  wall for a minute; iron doors stay walls. `canOpenDoors` stays OFF:
  mineflayer-pathfinder 2.4.5's own door step throws on the next tick
  whenever she carries a scaffold block. A doorway adds a small path cost so
  walks go round a house instead of through it; a shut gate at head height
  is a wall). `behaviors/ladderDescent.js` lets go of forward while a route
  goes down the ladder she is on (the pathfinder's held forward made her
  climb back up). Riding players: `behaviors/riders.js`
  moves a rider's entity with its minecart, boat or horse (the server stops
  sending the rider's own position). Gather by name leaves young crops, logs
  that are part of a build, and whole built block types alone
  (`behaviors/leaveAlone.js`). dig and gather leave a block with lava touching
  it, dig sand or gravel off her head, stop after two breaks the server puts
  back, stop when the tool breaks, and answer adventure mode up front
  (`behaviors/adventure.js`). Tamed animals are labelled as pets in the
  snapshot and attackEntity refuses them (`observers/pets.js`). Automatic
  eating never takes golden apples, chorus fruit or suspicious stew. sleep
  refuses outside the overworld. `loose-terms.js` knows the everyday words
  (coal, iron, tree, oak logs, table, bed, flowers); pass it an `isKnown`
  check so a real ID never gets a guessed singular beside it. Container
  transfers count her items from the OPEN WINDOW (`bot.inventory` is stale
  until the window closes). Scenarios:
  `scripts/mc-sweep/scenarios-deep.mjs`.

---

## Summon join speed (protocol compile, 261124)

- **What runs between `bot_created` and `login`.** Profiled with a fake nmp
  server: TCP + the login exchange, nmp compiling a protodef serializer and
  deserializer for each state it enters (login, configuration, play), the
  server's registry data, then the play `login` packet. mineflayer's plugins
  inject on a `setTimeout(0)` after createBot (about 60 small JS files,
  ~230 KB: prismarine-chunk loads every chunk version, bedrock included); that
  file set is the window's whole disk read and the compile fix does not change
  it. The CPU was protodef codegen + `eval`, and each of the four small states
  (handshaking, status, login, configuration) compiled the protocol's whole
  global `types` section, so each cost about as much as play.
- **Fix:** `patches/minecraft-protocol+1.68.0.patch` (`reachableTypes` in
  `src/transforms/serializer.js`) compiles only the types reachable from
  `packet` for those four states; play is unchanged. Equivalence (identical
  generated code per kept type, every `supportedVersions` entry) is pinned by
  `adapter/minecraft/protocolCompile.test.js`. It also speeds up the status
  ping (`runtime_loaded` to `version_resolved`) and createBot itself (its
  handshaking compile). It ships through the Minecraft game pack, built from
  the patched tree for each release.
- **Measured (Linux, loaded box, fake server, interleaved runs, medians,
  1.21.11 n=9 / 1.21.1 n=7):** status ping 536 to 227 ms / 470 to 182;
  createBot 251 to 121 / 169 to 79; main-thread busy time in
  `bot_created` to `login` 765 to 584 / 478 to 337. The window's wall time is
  dominated by the fake server's registry send, so judge the field numbers
  by the split below.
- **Phases `configuration` and `configured` (connect.js, 1.20.2+ only)**
  split the window: `bot_created` to `configuration` = TCP, login compile and
  login exchange; `configuration` to `configured` = the server's registries
  and tags; `configured` to `login` = the play compile plus the play `login`
  packet. They reach PostHog as `boot_configuration_ms` /
  `boot_configured_ms` on `character_summoned` and `summon_failed` like every
  other phase (`BOOT_PHASE_ORDER` in `src/main/diagnostics.ts`).
- **Left on the table:** the play compile (~250 ms here) still runs after
  `finish_configuration`. Pre-compiling play while the client idles waiting
  for registries would overlap it, but vanilla waits for the client's
  `select_known_packs` reply, so a blocking compile at the wrong moment can
  delay the server instead. Needs a real-server measurement first.

## Summon runtime import (lazy requires, in-thread pack hook, 261214)

- **Where the time went.** Windows 0.7.3 field data: pack_loader_ready to
  runtime_loaded (the `import()` of adapter/minecraft/runtime.js) was ~1.3 s
  p50 and ~8 s p90, the largest boot step. Measured on Linux (electron as
  node, fake nmp server): the runtime import read ~640 files, 465 of them
  CommonJS, and mineflayer's graph was ~75% of its time. About 200 of those
  files were code an offline LAN join never runs: minecraft-protocol's
  mojang/microsoft auth (prismarine-auth, msal, jsonwebtoken, yggdrasil,
  node-fetch), its session-server client and createServer (node-rsa). During
  the join prismarine-chunk then read every pc and bedrock chunk
  implementation.
- **Fix 1:** lazy requires in `patches/minecraft-protocol+1.68.0.patch` and
  `patches/prismarine-chunk+1.41.0.patch` (see patches/README.md). Pinned by
  `adapter/minecraft/summonModuleGraph.test.js`.
- **Fix 2:** `packLoader.js` installs the pack resolve hook with
  `module.registerHooks()` (in-thread, sync) instead of `module.register()`,
  which started a loader thread (~90 ms) and sent every ESM resolve and load
  of the runtime graph across it. `module.register()` stays as the fallback
  when `registerHooks` is missing. The rule is unchanged (normal resolution
  first, pack root on an ESM not-found); a CJS not-found is
  MODULE_NOT_FOUND, which the hook leaves to NODE_PATH as before.
- **Marks:** `runtime_linked` (the runtime's ESM graph is read and linked,
  evaluation starts) and `game_libs_loaded` (mineflayer, minecraft-protocol,
  minecraft-data, pathfinder evaluated) split pack_loader_ready to
  runtime_loaded; both are tiny modules imported first and right after the
  library imports in connect.js, which must stay there.
- **Measured (Linux warm, medians of 5, with a pack root so the hook is
  active):** modules_loaded to runtime_loaded 806 to 397 ms, modules_loaded
  to spawn 1673 to 1262 ms; module files opened (strace) by the runtime
  import 637 to 403, between runtime_loaded and spawn 113 to 88. The Windows
  cold tail (disk + Defender per file) could not be measured here.
- **Not done:** Node's compile cache (`module.enableCompileCache`) cut the
  warm runtime import ~20% on Linux, but it writes and later reads one cache
  file per module (~700), which may cost more than it saves where every
  opened file is scanned; needs a Windows measurement first.
