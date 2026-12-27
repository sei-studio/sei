# Keep Talking and Nobody Explodes companion (261115)

Status: experimental, on branch `feat/ktane-companion`. Mode A is built.
Mode B is a plan. Agent guide: `docs/agents/ktane.md`.

KTANE is a two-person game. The Defuser sees a bomb and cannot read the
manual; the Expert has the manual and cannot see the bomb. Everything goes
through talking, which is the thing Sei's companions are built for. It is a
voice-first co-op showcase that needs nothing from the game itself in its
first form.

## Mode A: the companion is the Expert (built)

The player runs KTANE on their own machine (or a phone or a VR headset) as the
Defuser, starts a call with their companion from the KTANE tile, and reads the
bomb out loud. The companion answers from the manual, in its own voice and
personality.

### Direction: the character leads (product call 261115)

KTANE is a bonding game, not an accuracy contest. The point is that the
player defuses a bomb with this particular character and keeps the tone they
know, so how each character guides is the feature: a calm, precise one is
clear and efficient, a chaotic one gets flustered or banters mid-module, a
teasing one teases, a shy one hesitates. Some characters are better at
explaining than others, and that is fine. Accuracy is a floor (the bomb must
stay playable), not the target.

The first contract was speed-first ("one or two short sentences", "jokes only
between modules, never at the cost of speed") and every character answered in
the same neutral bomb-tech voice inside a module. The current contract
(`KTANE_CONTRACT`) drops the uniform length and speed rule and the jokes rule,
and asks the character to play the Expert as themselves.

### Rules the companion follows

- Every line sounds like the character: their voice, pace, humor, nerves,
  teasing, patience or bossiness shape how they ask and explain, in the middle
  of a module too. Length varies by character; it stays a spoken line.
- Every reply that moves the bomb forward still carries the instruction or
  the question, said plainly enough to act on. It does not read the manual
  out.
- It asks for exactly what a rule needs, and asks for a bomb fact (serial,
  batteries, indicators, ports, strikes) the first time a rule needs it.
- It writes facts and stage history down with `bomb_notes`, so it never asks
  twice and a long bomb survives the short call window.
- When a description is ambiguous it asks one question instead of guessing.
- Every answer is the model's own reading of the manual. There is no solver,
  lookup shortcut or parser of the player's words in the app, and no filter on
  what it says.

### Where the voice comes from

Two things were needed, found by probing (three characters, a few cases):

- The contract now comes AFTER the manual in the cached block
  (`ktaneStableBlock`: manual, then contract), so the "play it as yourself"
  rules are not buried under 20k characters of tables.
- One line rides the uncached tail of every KTANE turn, after the bomb notes
  (`KTANE_TURN_CUE` via `ktaneTurnTail`): "Say your line as yourself...".
  With the rules only in the system prompt, Haiku still answered in one
  neutral voice inside a module; the reminder right before the reply is what
  brought Lyra and Marv back. It is about 30 tokens per turn.

Turning thinking off did not fix it in a probe: the lines stayed about as
flat, and the working was spoken again. Sonnet 5 keeps more of Sui's voice in a probe, so
part of the remaining gap is the model.

### Manual and attribution

The official manual is free at bombmanual.com and is published by Steel Crate
Games. The prompt carries our own compact restatement of the vanilla rules
(tables and rules only, no flavour text, images or logos); a few tables were
turned into text the model can read (maze walls as open moves per square,
keypad symbols as names plus the words players use for them). The panel
credits the manual and links bombmanual.com. Before any public promotion we
should ask Steel Crate Games for an OK.

### Why thinking is on

Without thinking, the model works the harder modules (mazes, Morse, keypads,
passwords, wire sequences) out loud, and on a call that working is spoken and
often cut off. With adaptive thinking it works them silently and says only the
answer. It costs 2 to 5 seconds before the first word, which reads as the
expert looking something up. Only the player's turns think; greetings and
reactions do not.

### Turn budget

One model call per spoken line in the common case: the line and the
`bomb_notes` call go out in the same response, and a response that already
spoke ends the turn. The contract and manual sit in the cached system prompt
for the whole session; per turn only the sheet note, the clock and the
recent rows are uncached.

## Eval (Mode A)

`scripts/ktane-eval.ts` runs scripted Defuser lines through the real call
turn assembly (persona, voice-call prompt, tools, sheet note, cache layout)
and scores each reply:

- answer and ask cases: a judge model compares the spoken reply with a key
  computed by an eval-only solver (`scripts/ktane/solver.ts`);
- notes cases: the `bomb_notes` call is checked field by field;
- maze cases: the moves the companion gives are replayed on the real maze
  (legal and closer to the goal = pass);
- chains: multi-turn runs (a five-stage Memory module, a mixed bomb) where the
  model's own replies and notes carry over and only the last 10 rows are sent.

There are 45 single cases across every vanilla module plus the two chains.
Four of them (V1 to V4) are module lines with feeling in them (panic, a
strike, a win, a fumbled read) where a character has room to react.

Character voice (`--chars sui,lyra,marv --contracts v1,new --subset voice`):
the same cases run as several characters and with the old contract
(`scripts/ktane/contractV1.ts`) against the current one. Each reply also gets
an in-character score (1 to 5, judged from the character's own description:
does it sound like this character or like a generic bomb expert), and for
each case the replies of all characters are shuffled and a judge matches each
one back to its character (distinctness; chance is one in three). Pass the
live default character cards with `--persona-dir`; without it the old demo
fixtures (short source text only) are used.

Results on 261115 (Haiku 5.5 as a KTANE turn sends it, 2 repetitions):

- Judged accuracy 108 of 112 (96%). Misses: one Keypad, one Who's on
  First, two in the mixed bomb chain; every other module was perfect. Two of the four misses were judge errors (its own reasoning
  says the order matched); the real misses were not asking the player to
  spell a sound-alike display word (RED vs READ) and an extra "tell me when
  it's green" after a tap.
- First text token: median 2.5 s, 90th percentile 4.5 s. Whole turn: median
  3.0 s, 90th percentile 5.1 s.
- Without thinking (same model, earlier run): 57% accuracy, first token
  median 0.9 s. The misses were mostly spoken working cut off mid-line.
- The companion took notes on 108 of 112 turns.

Character voice, old contract vs new (Haiku 5.5 as a KTANE turn sends it, live
cards for Sui, Lyra and Marv, 13 cases, 2 repetitions, 78 turns per contract):

| | old (speed-first) | new (character leads) |
|---|---|---|
| In-character, mean of 5 | 1.72 (Sui 1.65, Lyra 2.00, Marv 1.50) | 2.38 (Sui 2.08, Lyra 2.62, Marv 2.46) |
| Distinctness (judge names the speaker) | 80% | 92% |
| Accuracy (floor) | 77 of 78 | 74 of 78 |
| Words per reply | 19 | 33 |
| First text token, median / 90th | 2.9 s / 5.4 s | 3.3 s / 6.2 s |

- Three of the four new misses are the same case (V2: after a strike, "now it
  flashed red"): the character asked for the whole Simon sequence instead of
  pressing yellow. That is a reasonable question, not a wrong instruction. The
  fourth is one illegal maze move. No character stopped giving instructions.
- Same case, old vs new (V1, panic at the button):
  Sui "Blue and says Abort, so hold it down..." became "Oh no is right. Okay,
  blue and says Abort, that's a HOLD, so hold it down right now..."; Lyra
  became "um... okay, the button says abort and it's blue, so hold it down.
  don't let go yet... i'm sorry, i know there's not much time."; Marv became
  "Hold it down... Thirty seconds of my life, and I'm still going to spend
  them on a button."
- Still weak: inside a module Haiku keeps much of the voice muted, Sui most
  of all (her lines get a "that's a HOLD" or "this one's easy" but rarely her
  scheming, cocky register). Reactions between modules and wins were already
  in character and stay so. The judge is strict: a 3 is "clearly some of the
  character", a 5 is rare.

### The 4 misses of the 74 of 78 (261227)

The replies of that run were not kept, so this is from its result text and the
cases. The run was text only (13 lines, 3 characters, twice each): none of the
four can be a misheard word.

- Three are case V2 (Simon after a strike, "now it flashed red"). She asked for
  the whole flash sequence instead of pressing yellow. Simon replays its
  sequence after a strike, so one flash can be the start of a longer one: a
  fair question, marked as a miss because the judge failed every reply that
  only asks. No wrong table lookup and no strike. The key of V2 now takes the
  question as right too; the prompt is unchanged.
- One is case Z1, a maze move into a wall: a strike. The wall table is checked
  against the drawings by a test, so the slip was in following the route
  through it, not in the data. Which square is not known.

So one wrong instruction in 78, not four. The run says little about mazes (six
walks, each judged on its first few moves), and nothing about speech.

### Whole bombs, spoken (261227)

`scripts/ktane-voice-eval.ts` closes those gaps: whole bombs, through a
synthetic voice and real speech recognition, mazes walked to the triangle, and
asking, wrong and silent counted apart. How to run it: docs/agents/ktane.md.
Not run yet.

## Mode B: the companion is the Defuser (plan)

The player is the Expert with the manual (on paper or bombmanual.com); the
companion holds the bomb. This needs a game mod.

### Pieces

- **Mod (C#, Unity).** Built with the official KTANE modkit
  (github.com/keeptalkinggame/ktanemodkit, its own license: MIT-style terms
  limited to making KTANE mods). It runs inside the game and talks to Sei
  over a localhost WebSocket.
- **What the mod sends: what a Defuser can see, as text.** One "describer"
  per vanilla module turns the visible state into words: wire colors in
  order, the button's color and label, the four keypad symbols, the current
  Simon flash, the display and button labels, LED and star states, the maze
  markers, the password letters on the current slot, plus the edgework
  (serial, batteries, indicators, ports), timer and strikes. It reads only
  what is on screen. It never reads a module's solution fields (which wire is
  correct, the button release digit, the right keypad order). This is the
  "no peeking" rule, and each describer gets a test that it does not expose
  solution fields.
- **What the mod accepts: physical actions, not solutions.** "cut wire 3",
  "hold button", "release when the timer shows a 4", "press keypad top
  left", "press simon red", "turn dial up", "submit". It executes exactly the
  action asked and reports what happened (light green, strike, next stage).
  The interaction code can follow KtaneTwitchPlays
  (github.com/samfundev/KtaneTwitchPlays, MIT), which already maps chat
  commands to module interactions for every vanilla module. We do not use its
  auto-solvers.
- **Sei side.** A game adapter like Stardew and Don't Starve Together
  (`docs/design/game-adapters-260908.md`): a WebSocket host in main, a turn
  runner on the shared FSM, and the action registration pattern of the Neuro
  SDK (github.com/VedalAI/neuro-sdk, MIT): the mod registers the actions that
  are legal right now, the companion picks one with tool use, the mod runs it
  and returns the result.
- **Decisions.** Every action is the model's own call, driven by what the
  player (the Expert) tells it. The companion describes what it sees, asks the
  player, and acts. The app never decides an action.

### Open questions for Mode B

- Mods on macOS: Steam Workshop mods run on the Mac build, but the mod build
  and loading on Apple Silicon must be checked on a real Mac.
- Timer pressure: a turn is a few seconds, so the bomb timer should be set
  generously (custom mission or the Free Play time setting).
- Permission: a mod that drives the game through an AI is a new use. Ask
  Steel Crate Games before promoting it.

## Real-game test plan (Mode A, on a Mac)

Needs: KTANE installed on the tester's machine, or on any second device (the
companion never sees the game, so a phone or a VR headset works too), and Sei
from this branch.

1. In Sei, open Play together, pick Keep Talking and Nobody Explodes. Expect
   the KTANE panel in the chat game area with the credit link.
2. Press Start call. The call starts and the panel shows the companion's empty
   notes. Say "I have a bomb". Expect a question (serial, or the first
   module), in character, with no rules read out.
3. In KTANE, Free Play, 1 bomb, 5 minutes, 3 modules, Needy off. Read out the
   first module plainly. Check: the first word comes within about 6 s, the
   answer sounds like the character (not a neutral bomb tech) and still says
   what to do, and the panel notes fill in (serial, batteries) as they come
   up, with no "let me write that down".
4. Play the bomb through. Note any wrong instruction (module, what was said,
   what the right answer was) and any question asked twice.
5. Say "it's defused" or "it blew up". Expect a reaction; the panel keeps the
   notes. Press New bomb: the notes clear and the bomb number goes up.
6. Second bomb with harder modules (Free Play with Maze, Morse, Password,
   Memory, Who's on First, Complicated Wires), 10 minutes. Check that the maze
   route is given a few moves at a time, Memory stages are remembered after
   several turns, and Simon is remapped after a strike.
7. Type instead: end the call, keep the panel, type a description into chat.
   Expect the same short answers in text.
8. Press the x on the panel. Expect a play row in the chat ("played Keep
   Talking and Nobody Explodes"). Leave a session idle 20 minutes in a later
   run and check it ends by itself.
9. Repeat a short bomb with a second, very different character (Sui and
   Marv, or Lyra). The two should guide you in clearly different ways.
10. Report: modules attempted and solved, wrong instructions, slow answers
   (over 6 s), anything spoken that sounded like a rule recital, and lines
   where the character went flat or generic.

## Real-game test on the Linux server (261227)

No graphics card there: 4 cores, software OpenGL (llvmpipe), a virtual display.
Nothing below has been tried yet, the game is not on the machine.

1. **Does it run, and how fast.** `Xvfb :77 -screen 0 1280x720x24 +extension
   GLX`, `LIBGL_ALWAYS_SOFTWARE=1`, game in a 960x540 window on the lowest
   quality. Count frames for a minute on the menu, in the room and with a
   module open. Under about 3 frames a second in the module view, make the
   window smaller first; if that is not enough, use a Mac for this test.
   Check whether it starts without Steam running.
2. **Hands.** `xdotool`: one click to pick up the bomb, one to open a module,
   right click to go back, right button drag to turn the bomb. After every
   action wait until two screenshots in a row match, not a fixed time.
3. **Eyes.** An opened module always fills the same part of the window, so
   each one gets a fixed crop: wire colors from samples along a vertical line,
   lights from one spot (the solved light too), button color and strip from
   one area, words and digits with OCR, the 27 keypad symbols by comparing
   with one saved picture each. Start with Wires, Button, Simon and Keypad.
   The edge (serial number, batteries, labels) is read from screenshots by the
   person running the test. If the game's own log names the modules, use it to
   check the reading, never as what the player says.
4. **Mouth and ears.** The reader writes the sentence a player would say (the
   styles of `scripts/ktane/bombs.ts`), a free voice speaks it into a virtual
   microphone, and the real app on a second virtual display is on a call with
   the character. Her words come out of the call transcript; the operator
   (person or agent) turns them into clicks as told, also when they are wrong.
   That is the first test of the whole chain: microphone, turn taking, echo.
5. **Runs.** Free Play, 3 modules, longest timer, needy off, 3 bombs with
   different characters. Then one with needy modules and one with a maze.
   Per module: solved or strike, seconds from the end of the sentence to her
   first word, questions she had to ask. Compare each instruction with
   `scripts/ktane/solver.ts`.
6. **Clip, under 30 seconds, one module, real time where she speaks.**
   0 to 3 s: the bomb with the timer running. 3 to 9 s: Wires opens, the player
   says the colors. 9 to 17 s: her answer in her own voice, subtitles on, her
   portrait in the corner. 17 to 22 s: the wire is cut, the module light goes
   green, she reacts. 22 to 28 s: the last module of the bomb, "defused", her
   reaction. Say so on screen where waiting was cut out. If the frame rate is
   too low to watch, this clip is recorded on a Mac.
