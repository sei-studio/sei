# Companion quality evals (Minecraft)

The harness plays the real bot code against a local Minecraft server and has a
model judge label every response. Entry points:

| script | what |
|---|---|
| `scorecard.mjs` | The scorecard: action micro-benchmarks (`bench/micro.mjs`), scripted conversations (`bench/convo.mjs`, judged by `bench/convoJudge.mjs`), free play with an LLM player (`run.mjs` + `scenarios.mjs`, judged by `judge.mjs`). 95% intervals, one quality index, `--compare <refA> <refB>` for paired deltas. Header comment lists every flag. |
| `trend.mjs` | The fixed Minecraft trend set: one night of the same scripts (scripted conversations plus `bench/load.mjs` "reply under load") on 3 fresh user characters, scored without a judge by `lib/trendScore.mjs`, appended to a private series file. See "Trend set" below. |
| `chars/pick.mjs` | Picks N random user-made characters (read only) into a private set dir outside the repo, and keeps the ledger of which characters each run or fix used. |
| `chars/brief.mjs` | Writes and caches a short brief per character from its card: how it should talk and act in a session. |
| `persona/` | Persona eval: one turn per situation through the real prompt assembly, no Minecraft server. |
| `pass*-probe.mjs`, `*-repro.mjs` | One-off probes and direct-mode repros from earlier quality passes. |

## Characters: verify fixes on characters they were not tuned on

A fix tuned on one or two cards tends to overfit them. So scripted
conversations and free play rotate over random user-made characters, and a
fix counts only if it holds on characters it never saw.

1. **Pick.** `--chars random:N` picks N characters that are not official, have
   a real card, are spread over temperaments, and (with `--exclude-ledger`)
   were not tuned on and not used in the last 14 days. The set is one per day
   by default (`--seed` for another), and both arms of a `--compare` play the
   same character in the same slot, so the comparison stays paired.
2. **Brief.** Each character first gets a brief written from its card by a
   cheap model (register, energy, line length, quirk intensity, how it treats
   the player, what would not sound like it), cached next to the card.
3. **Judge.** Both judges are character-neutral: they name the character and
   grade voice against that character's card and brief. Failed actions,
   ignored orders and false claims count as off for every character.
4. **Report.** `summary.md` has a per-character table next to the total, and a
   compare shows per-character deltas. Read every character's row: a fix that
   helps one card and hurts another is not done.

Modes:

- `--chars random:3` rotating characters (the default in the private wrapper
  script used on the eval box). Use it for fix verification and the regular
  scorecard.
- `--chars fixed` every session on the anchor card (`QE_CHARACTER`, default
  Sui). Keeps the historical index series comparable and is what `--char-b`
  card edits need. The default when `scorecard.mjs` is run directly.

The action micro-benchmarks always use the anchor card: they read success from
the server, direct mode has no LLM, and fixed benchmarks keep the index's
benchmark parts comparable from run to run.

Workflow for a fix:

```bash
# once: record the characters you looked at while writing the fix
node scripts/quality-eval/chars/pick.mjs --mark-tune <set dir | id,id> --label passNN
# verify on held-out characters
node scripts/quality-eval/scorecard.mjs --compare <base sha> <fix sha> --chars random:3 --exclude-ledger --suites convo
```

Character rows, briefs and transcripts are user content. They stay in the
private eval dir (mode 700, files 600) and the run's output dir, never in this
repo, an issue, or anything public. The picker only ever runs SELECT queries.

## Trend set: the same numbers, the same way, every Minecraft night

A paired compare of one fix is noisy, and the same complaint classes kept
coming back after fixes that looked good once. The trend set measures a few
fixed numbers the same way on every Minecraft night, so a change shows up as
a level shift in a series.

- **Characters:** 3 fresh random user-made characters, one calm, one
  energetic, one warm (`chars/pick.mjs` temperaments), leaving out every
  character a fix was tuned on and any used in the last 14 days.
- **Scripts:** `work_session`, `night_social`, `errands` once per character,
  and `reply_under_load` (`bench/load.mjs`) 3 times per character with 3
  rounds each. Its beats: a line just after she joins, chatter during a
  gather, two lines 1.5 s apart while a model call is out, a question the
  moment an action returns, three status questions checked against the
  server (logs in her bag, HP after a fixed `/damage`, "did you place it"),
  and an order the moment a give returns. Wording comes from fixed pools by
  a seed made of the rep and character slot, so every night plays the same
  words.
- **Scoring (`lib/trendScore.mjs`, no judge):** class 1 = no reply or action
  within 20 s or before the next line (a burst shares its window); class 27 =
  first-reply latency and the share over 10 s; class 2 = an order's expected
  action (`expect` on the line) starts within 30 s or was already running;
  class 3 = a status answer that disagrees with server truth (answers with no
  checkable claim are counted apart). Class 3 has a v2 scorer
  (`lib/class3v2.mjs`, key `c3v2`, its own version `scorerC3v2`) next to the
  unchanged v1: it drops late replies to earlier lines, reads claims per
  clause (handed-over, asked-for, future and other-item counts are not
  holdings; "none" is 0; "a few" is a range; "13 out of 20" is HP), counts a
  table as placed when the block count rose or the place result said so, and
  adds the outcome `ambiguous` (a claim that cannot be checked, e.g. "it's
  down" while an older table stands), kept out of the rate. Quote v2, with
  the ambiguous count beside it. Class 2 has a v2 scorer too
  (`lib/class2v2.mjs`, key `c2v2`, version `scorerC2v2`), next to the
  unchanged v1: handing over the item from her bag does an order to get or
  make it (`stock_give`); a call whose result failed is not a start; a
  crafting table already standing within 4 blocks of the player at order time
  satisfies a table order (`already_satisfied`; server truth `near` from
  `lib/truth.mjs`, her prompt snapshots for older runs), and a farther one
  makes an order that names no spot `ambiguous`; a start in 30-60 s is `late`
  (kept, reported); an order her bag had no means for (no logs for a give,
  nothing to craft from, no pickaxe for stone) that she answered is `blocked`,
  reported apart from `ignored`. Quote the ignored rate with blocked, late and
  ambiguous beside it, plus the share of give orders that found none of the
  item in her bag (a script artefact: the gather order before it is rightly
  answered by handing every log over). The bot's own field counters
  (`action_stats`: strict unanswered, player tasks, result mismatch) are
  summed beside them. Every rate has a Wilson 95% interval (and a
  design-effect-widened one when sessions cluster).
- **Series:** each night appends one line (headline numbers, character short
  ids and temperaments, harness version) to the private series file. The
  harness version is the last commit of this folder, a hash of the trend
  files and the scorer version: a change to any of them starts a new series,
  and the runner says so. The line also records the bot commit the night ran
  (`botSha`, `botSubject`), and `trend.txt` prints it under the harness line:
  quote that sha for the night, not the dev head at the time of writing.

```bash
node scripts/quality-eval/trend.mjs                    # one night (real companion model)
node scripts/quality-eval/trend.mjs --dry-run --reps 1 --rounds 1   # stub brain, no model calls
node scripts/quality-eval/trend.mjs --score <run or scorecard dir> --out <dir>   # rescore, no server
```

## Answer score: did he see an answer written after he spoke, and when

The trend's class 1 and class 27 cannot see "she answers only after the action,
late, out of date, or not at all": they count any later chat line, also one
written before he spoke, and any world action, and they stop at his next line.
`lib/answerScore.mjs` measures that complaint on its own, from saved logs, with
its own version (`ANSWER_SCORER_VERSION`). It changes no trend number.

```bash
node scripts/quality-eval/answerScore.mjs <run dir> [...]          # any folder holding sessions, $0, seconds
node scripts/quality-eval/answerScore.mjs <run dir> --only /load/  # one set
node scripts/quality-eval/answerScore.mjs <run dir> --only /freeplay/ --all-lines
```

- **An answer** is a chat line whose model request started after his line, timed
  when it leaves for chat (after the typing wait), or a matching action that did
  not fail. What the logs cannot decide goes to `unknown`, printed beside the rate.
- **Why:** each wait is split into to request, asked again (held, aborted, said
  nothing), model, typing, sending. The table then takes each part away, and
  keeps each part alone, to show which one the bad moments hang on. That is
  arithmetic on the recorded times, not a rerun.
- **Quote load and conversation rates apart.** The load script sends lines 1.5 to
  5 s apart, which inflates "older line shown first".
- **The load set hardly produces "after the action, 10 s+ left".** A 0% there says
  nothing about free play. Free-play lines carry no "needs a reply" mark: only
  questions are scored unless `--all-lines`.
- **Read before quoting:** `two answers` and `action cut` are candidates. Use
  `--moments FILE` to list every line with its text (private, never in the repo).


## Claim check: is what she says about the game true

Decides by code, from a saved session, whether each chat line that says
something checkable (health, item counts, what she holds, placed, made, gave,
"on it", mobs, distances, who died) was true when she wrote it and when the
player saw it. No model, no server, $0. 98 sessions take about 20 seconds.

```bash
node scripts/quality-eval/claimCheck.mjs <run dir> [...]            # rates with ranges, by busy / idle / combat
node scripts/quality-eval/claimCheck.mjs --compare <run A> <run B>  # paired by scene, repeat, character
node scripts/quality-eval/claimCheck.mjs --compare <run>:A <run>:B  # both arms of one compare run
node scripts/quality-eval/claimCheck.mjs <run dir> --power          # sessions needed to see a rate fall by half
node scripts/quality-eval/claimCheck.mjs <run dir> --delay 2000     # as if every line came 2 s later: a check of the tool
```

- **Delay kind** = true when written, false when shown. **False at both** = she
  had it wrong. **Late news** = "putting it down now" when that was over a second
  or more before he read it. It is not counted as false; it has its own row.
- **Unknown** = the record cannot settle it. Never guessed, always printed.
- **Ranges** draw whole sessions again, not lines. With fewer than 8 sessions a
  side nothing is marked CLEAR, and near 8 to 11 an unchanged rate still comes
  out CLEAR about 1 time in 10. Use 16 or more.
- **It finds about half of the false lines.** Measured on 170 lines never used
  to build it (labels by one reader): 36 of its 45 "false" calls were right, and
  7 of the 125 lines it did not call false were false. So the rates are for
  comparing two runs, not for "she is wrong X% of the time".
- **It reads about 57% of the lines.** The rest holds no claim, or one it has no
  rule for (plans, reasons, opinions, "behind the hill"). Those are left out,
  not counted as true. Lines not in English are counted and not checked.
- **New runs record more.** `lib/worldRecorder.mjs` writes `world.jsonl` (her
  client, 4 looks a second) and `player.world.jsonl` (the player's bag) next to
  the events. `QE_WORLD=0` turns the first off. Runs up to 2026-12-27 have
  neither: there, what the player carries, items on the ground, and mobs and
  health between two of her prompts are often unknown. Do not compare a run with
  the recording against one without: more can be seen as false.
- After a rule change raise `CLAIM_CHECK_VERSION` and recheck both sides.
- `--moments FILE` lists every line with its text: private, never in the repo.

## Stuck walks: does she get to where she was told to go

`stuck-walks/` measures one complaint: she is told to come, give, fetch or follow, and stays where she is for 10 seconds
or more. Direct mode, no model, no cost, one real server.

```bash
export QE_MC_DIR=<own folder> QE_MC_PORT=<own port> QE_MC_SEED=<seed> QE_WORLD_ID=s1
# once per world: make the ground, keep it as the clean copy, write its map
node scripts/quality-eval/stuck-walks/survey.mjs --box x0,y0,z0,x1,y1,z1 --out map-s1.bin
# one batch (at most --minutes; run it again to go on where it stopped)
node scripts/quality-eval/stuck-walks/run.mjs --repo <bot repo> --label dev --pairs pairs.json --map map-s1.bin --out runs.jsonl
node scripts/quality-eval/stuck-walks/report.mjs runs.jsonl dev fix
```

- **The places are not in this repo, on purpose.** Whoever changes the walking code does not get to see them. The format
  is at the top of `run.mjs`.
- Four kinds of places, reported apart: `own` (she digs the hole herself first), `natural` (plain seed ground, water
  too), `easy` (walks that work today and must stay as quick), `wrong` (the player's house, cellar, chests, wheat, and
  "stop": the way out must not go through them).
- **Stuck** = 10 s or more inside 2 blocks flat and 3 up or down while she still has to get somewhere. Time next to the
  goal does not count.
- Every trial starts with a proof that the ground is clean: the client's own view of the box (about 460,000 blocks) is
  compared with the map. A trial on dirty ground is thrown away and says so.
- Watch the load line in the report. A slow machine makes her look stuck.
- It does not play like the model does: one order at a time, no mobs, always day, the player never talks.
