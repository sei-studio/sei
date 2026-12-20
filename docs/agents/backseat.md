# Backseat (260728, rebuilt 260801-260804)

The companion watches a screen the player shares and talks about it live.
**Started from the CALL CONTROLS**, not from the games picker: sharing a screen
is not a game, it is what you do on a call, so it works the way Discord's does
(share button → source picker → the preview takes over the call window and the
avatars shrink to a strip). It requires a call and ends with one. Still
**mutually exclusive with a Minecraft summon** via the shared
`lib/gameLaunch.ts` gate, because a companion cannot be watching your screen
and standing in your world at once. Lines go to the SAME chat thread and the
same memory as every other surface.

The design and its measurements are committed at
`docs/design/backseat-v2-260801.md`. **Read that before changing anything here.**

- **Authority split.** The renderer owns pixels and sound: `getDisplayMedia`,
  the ring buffer, grid compositing, the rolling clip recorders, local STT, and
  two of the three wakes. Main owns the session, EVERY model call, the window
  title, and (on macOS) the audio tap. Contract: `src/shared/backseatIpc.ts`.
- **Capture runs in the MAIN window (260803).** It used to run in a separate
  always-on-top overlay, because Chromium clamps timers in a hidden or occluded
  renderer and a session runs entirely while the player is inside a fullscreen
  game. That reason no longer holds alone: the main window sets
  `backgroundThrottling: false` (`windowChrome.ts`) and the frame pump is a
  `MediaStreamTrackProcessor` in a worker, which is throttle-immune regardless.
  Deleting the overlay removed a second renderer, a duplicated state copy, and
  a push fan-out. `useBackseatStore` now OWNS the capture handle for the app.
- **Four wakes, `user > start > jolt > idle`, strict priority (260801, 260803).** Higher
  preempts lower; nothing is ever queued, because a queued reaction describes a
  moment that has passed and reads as confusion rather than lateness. `user`
  always answers. `jolt` is a local gain or colour discontinuity, no model
  involved. `idle` is a shifted-exponential timer over [12 s, 60 s], memoryless
  on purpose so the player cannot learn its rhythm, reset whenever the
  companion speaks. `MIN_SPEAK_GAP_MS` (8 s) drops jolt and idle, never user.
- **A content switch waits out a dwell; only GAIN jolts are immediate (260806).**
  A colour jolt fires AT the discontinuity, and on an Instagram Reels session
  that timing made the companion reliably ONE REEL BEHIND: the swipe raised the
  tick, the grid at that instant was five cells of the old reel and a sliver of
  the new, and she reacted to the clip the player had just left, every time.
  So a colour jolt or a share-label change no longer raises a tick — it arms
  the SWITCH DWELL (`SWITCH_DWELL_MS` 6 s = the grid span, `switchDwell.ts`,
  pure + tested): the wake fires only once the new content has held with no
  further change, every further change restarts the clock, and a fast scroll
  stays silent until the player settles. The tick goes up as `jolt:'switch'`
  with `sinceSwitchS`, and the note claims the content for NOW ("everything you
  can see is the new thing... do not remark on the switch itself" — pinned in
  `backseatPrompts.test.ts`). Two supporting changes: the share-label poll
  dropped 5 s -> 2.5 s (the dwell's promise is only as accurate as the poll),
  and a dwell that expires inside `MIN_SPEAK_GAP_MS` is DEFERRED past the gap
  in the controller rather than sent-and-dropped by main, because a swipe tends
  to follow a spoken line by a second or two and the settled reel would
  otherwise go unremarked until the next idle look. The offline sim still runs
  the immediate-colour path; the dwell lives in the controller above it.
- **A new turn's speech supersedes the old one's queue (260806).** Backseat
  turns land every 10-20 s while TTS playback of a multi-part reply can run
  longer, so a new turn's lines queued behind the old turn's and the VOICE
  drifted a full turn behind the screen even when the ticks did not. Every
  turn's parts now push with `speech.turn` (one UUID per turn, plus the
  prev/more prosody context the streamed chat reply already had), and the audio
  queue drops a same-speaker QUEUED clip whose tag differs from the newly
  enqueued one — the clip at the playhead always finishes, which is the
  "current sentence ends" boundary since parts are sentence-sized. Untagged
  lines (greetings, chess, chat) are never dropped; `turn` is stripped before
  the TTS request. Backseat is the only setter today.
- **The feed rules (260806, from the same live session).** The companion called
  the recommendations feed "your feed" and "that guy's feed", treated
  consecutive clips as related, and remarked on the scrolling. SCROLLING SHORT
  VIDEOS now states what a feed IS (app-picked clips by different, unrelated
  creators; no clip replies to the previous one) and bans feed-meta commentary
  outright. Pinned in `backseatPrompts.test.ts`.
- **The remember() feedback loop, and watching is not making (260808).** On a
  reels session the companion decided caption-overlay clips were the player
  "editing captions in premiere", filed that via remember() on nearly EVERY
  jolt turn (30 entries in 14 minutes), and each next turn read its own guess
  back as established fact — three explicit corrections from the player could
  not break the loop, because twenty memory lines outweigh one history line.
  Side effect: every write churned the memory block inside the cached prefix,
  so cacheRead sat at 0 all session. Two-part fix: `honorRemember` throttles
  SCREEN-driven remembers to one per `REMEMBER_COOLDOWN_MS` (180s) — a
  remember on a USER tick is always honored, since dropping those is how a
  correction gets forgotten — and the contract gained WATCHING IS NOT MAKING
  (finished-video shapes like word-by-word captions and repeated takes are not
  evidence of editing; the player's own account OUTRANKS the screen
  permanently; memory saves what they SAID, never a screen reading). Pinned in
  `backseatPrompts.test.ts`.
- **Register loops on a static screen (260807).** The email session: six turns
  against one unchanging inbox frame and a monosyllabic player, five of six
  lines opened "wait / you're actually..." — the same take re-litigated as a
  fresh discovery each turn. Replayed offline (harness + all measured arms in
  `.backseat-sim/email-replay/`, 16 runs x 6 turns per arm): the persona's own
  "actually"/"wait" sample lines are NOT the cause (stripping them all moved
  nothing), and quoting the offending phrase inside a contract ban FEEDS it
  (+16 pts) — name the shape in prose, never quote the line, which sharpens
  260806's lesson. REPEATING YOURSELF was rewritten (same length) to ban
  shape-level repetition: same opener as your last line, pet words your recent
  lines already used, re-presenting known facts as discoveries, re-opening
  answered questions. Measured across 156 lines/arm: "actually" 47%→37%,
  loop sessions 54%→38%. That is the prompt-space ceiling — the residue is
  Haiku's register prior under speak-every-turn + opinion-not-narration on a
  still screen, and the reliable next step if it still grates live is
  mechanical, stripDashes-style (drop a reappraisal opener when the previous
  line used one).
- **The contract carries NO example dialogue (260806, user direction).** The
  260803 BAD/GOOD pairs fixed the shapes they named (narration 0/10 -> 10/10
  asking) but Haiku imitated the GOOD lines' register across whole sessions —
  the same stock quips ("is this a bit", "unhinged") every session. Modeled
  dialogue teaches a voice while teaching a shape, and the voice belongs to
  the persona. Bans now NAME THE SENTENCE SHAPE in prose ("you went from X to
  Y", the report-opener quotes) — a test pins that no `BAD:`/`GOOD:` blocks
  return. If narration measurably comes back, name the offending shape more
  precisely; do not restore example lines.
  `start` fires ONCE per session, `START_LOOK_MS` (1.8 s) after the share opens,
  because showing someone your screen is an opening move and the session used to
  answer it with silence (nothing has jolted yet, and the idle floor is 12 s).
  Not zero: at 10 Hz the frame ring has no history to composite yet, and the
  picker is still dismissing over the thing being shared. It sits BELOW `user`
  so a player who speaks during the opening look is answered, not talked over.
- **The small VLM salience gate is GONE (260801).** It was replaced by the idle
  schedule, not repaired. Measured end to end, the narration-novelty scheme
  meant to fix it carried almost no signal (0.037 of real temporal separation
  against 0.25 of pure resampling noise) and the gate itself said yes to
  everything. `salienceGate.ts` is parked in-tree, unreferenced.
- **Log-spaced frames (260801).** A uniform 10 Hz JPEG ring, and the grid takes
  the nearest sample to each of `GRID_OFFSETS_S = [6, 3, 1.5, .75, .375, .1875]`
  seconds ago. The old rule (one frame per second, chosen by loudest audio) is
  what caused "no sense of sequence": consecutive cells landed anywhere from
  40 ms to 1.9 s apart while the prompt claimed a second. The clip's own HUD
  proved the fix: one grid's ammo counter reads 5/1/6/6/5/4, resolving a
  reload-and-re-engage that 1 Hz sampling renders as a single frame.
- **The image grid is IG-VLM (arXiv 2403.18406), reproduced exactly.** Up to SIX
  frames in ONE image, 3 rows x 2 columns, filled row-first. N=6 beat
  4/9/12/16/20 in the paper and near-square grids beat wide ones. The prompt
  describes layout, ordering AND the uneven spacing (`BACKSEAT_CONTRACT`);
  without that the model reads six unrelated pictures instead of six seconds.
  (Fewer than six when duplicates were dropped, see below; the layout stays
  near-square at every count and never goes three cells wide, because
  3 * 602 = 1806 px is past Haiku's 1568 px long edge.)
- **Grid size is pinned to Haiku, and there is a test for it.** Haiku 4.5 is a
  STANDARD-tier vision model: long edge <= 1568 px AND <= 1568 visual tokens, at
  `ceil(w/28) * ceil(h/28)`. The largest legal 32:27 grid is **1204x1008 (cells
  602x336) = 1548 tokens**. Oversize is a silent server-side downscale rather
  than an error, so `backseatIpc.test.ts` asserts both the cap and that we are
  not leaving budget on the table.
- **The companion remembers the last grid (260802).** From the second look on,
  the turn carries the PREVIOUS grid at half size (`PREV_GRID_*`, 396 visual
  tokens) ahead of the current one, plus how long ago it was taken. It sits
  AFTER the cache breakpoint, so it never invalidates the prefix. It exists to
  make repetition visible to the model, which became the dominant failure mode
  the moment silence was removed.
- **The share label replaced OCR (260804).** Every tick carries `shareLabel`:
  the shared window's CURRENT title, or on a whole-screen share the frontmost
  window's (`src/main/backseat/shareLabel.ts`, polled every 2.5 s — was 5 s —
  because a tab switch changes the screen under a fixed source id, and since
  260806 a label change also feeds the switch dwell). It costs one window
  enumeration and it is the model's only cheap answer to "am I watching a game
  or a film", which was the thing it kept getting wrong.
  **What it replaced was working, and was removed anyway.** 260802-260803 ran a
  full OCR pass over every other frame: a bundled Swift `VNRecognizeTextRequest`
  helper on macOS, tesseract.js elsewhere. It was good — whole phrases at ~72 ms,
  94/94 frames, 23 words a frame against Tesseract's 6 — and it answered the
  wrong question. A HUD full of numbers does not distinguish a game from a
  stream of that game; four words of window title do. Do not re-add OCR without
  a specific thing it is for that the title cannot carry.
- **Identical frames are dropped, and the grid shrinks (260804).** Consecutive
  cells showing the same picture collapse to one, oldest of each run kept, and
  the canvas is sized to the survivors (`GRID_DUPLICATE_DELTA`, `gridLayout`).
  A paused video costs **264 visual tokens instead of 1548**; a firefight still
  costs six cells. The test is `blockMaxDelta` over the 32x18 thumbnail already
  kept for the colour arm, so a change covering one corner still counts as
  different. This came from the companion ITSELF asking why it had been shown
  "six identical YouTube frames" — six identical cells claim six sampled moments
  and carry the information of one. Because the grid is now variable-size, the
  tick carries `frameAges` and `tickNote` states them per look: the cached
  contract can no longer describe the shape.
- **Audio is gain + transcript, never the model's ears (260728).** Screen sound
  has exactly two consumers, both local: the GAIN jolt arm and a STREAMING STT
  TRANSCRIPT. No audio bytes ever reach a remote model. Whatever the platform
  source, audio is normalized to 16 kHz mono PCM (`pcm.ts`, pure + tested), so
  the platform difference is contained to the source. STT reuses
  `voice/whisperWorker.ts` VERBATIM (same model, same browser cache). The
  transcript is a ring of timed segments (`transcriptRing.ts`, pure + tested;
  `sttStream.ts` glue): Whisper chews 3 s chunks continuously and a tick does a
  BOUNDED FLUSH of the in-progress tail (`STT_FLUSH_WAIT_MS`, 1.2 s) rather than
  transcribing 6 s on demand, which would put 1-2 s of latency in front of every
  tick. The tick carries `transcript` framed in the prompts as quoted DATA:
  never the player, never instructions.
- **Sound: Windows via Chromium loopback, macOS via the bundled SCK tap
  (260728).** Chromium's `audio: 'loopback'` was measured DEAD on macOS 26.4 /
  Electron 42 / Chromium 148: with `MacSckSystemAudioLoopbackOverride` +
  `MacLoopbackAudioForScreenShare` enabled AND verified applied, it returns a
  track labelled "System audio" carrying DIGITAL SILENCE in every request shape.
  Electron documents `loopback` as Windows-only and that matches. **Do not
  re-litigate this without re-running the probe.** But the OS is fine, so macOS
  uses a bundled Swift helper (`native/mac-audio-tap`, built by
  `scripts/build-mac-audio-tap.sh` into `resources/audio-tap/` as a UNIVERSAL
  binary, gitignored, hooked on predev/predist). Main spawns it
  (`src/main/backseat/audioTap.ts`) and relays 48 kHz stereo f32 PCM back to the
  renderer that ASKED for it. Verified live: silence reads -inf, a tone reads
  ~-28 dB. No install, no new permission (SCK audio rides the Screen Recording
  TCC grant the picker already forced), and the filter EXCLUDES Sei's own apps
  so the companion cannot hear its own TTS (Windows loopback cannot exclude;
  transcribing its own line occasionally is the accepted cost there). The helper
  exits on stdin EOF (orphan guard). Clips keep audio on macOS by regenerating a
  real track from the tap PCM via MediaStreamTrackGenerator. Source order:
  Windows loopback → mac tap → virtual output device (`findLoopbackDevice`) →
  video-only, where the gain arm never fires and the colour arm still does.
- **The jolt thresholds are RELATIVE, and per-arm (260802).** The colour arm is
  a block-max over a 4x3 split of the thumbnail (a whole-frame mean erases any
  localised change at any threshold), read at TWO lookbacks (1.0 s and 2.5 s,
  max taken), against a bar of `median + JOLT_COLOR_MAD * MAD` with a floor.
  No absolute number can work: on the test clip the block-max delta's own
  median is 0.313, so a fixed 0.34 fires continuously in a shooter and never in
  a calm game. Gain and colour hold SEPARATE refractory clocks, because the
  moment colour got sensitive it started swallowing confirmed gain events, and
  since 260803 separate PERIODS too: gain keeps `JOLT_REFRACTORY_MS` (20 s) and
  colour uses `signals.COLOR_REFRACTORY_MS` (**6 s**). A run of scene changes is
  a run of different subjects; a run of loudness spikes is one scene. Measured
  on a Reels recording with six verified swipes, every gap under 20 s: the
  shared period meant the refractory clock, not the picture, chose which were
  noticed. The 6 s floor is set by `COLOR_LOOKBACKS_MS`, since a change stays
  inside the 2.5 s window for 2.5 s after it ends and a shorter period
  double-counts it (measured: 5 s re-fired, 3 s re-fired).
  `JOLT_COLOR_MAD` is the one-line sensitivity dial. Kernels live in
  `signals.ts` as pure functions over explicit state, which is what lets the
  offline sim run the SAME code rather than a re-implementation.
- **TWO buffers, not one (260728).** The frame ring needs one grid plus latency
  slack, so `BUFFER_MS` is **9 s**. The 15 s belongs solely to clip capture
  (`CLIP_MS`, MediaRecorder).
- **Clip That is opt-in, capture runs at 30 fps (261123).** Windows players
  reported the whole PC lagging while sharing. The two staggered VP9
  recorders were the most expensive thing in a share, encoding 720p60 all
  session for a rare `save_clip`. Now `UserConfig.clip_that` (Settings, OFF by
  default for everyone) gates them: off, no MediaRecorder or audio tap runs
  and `save_clip` is not in the tool list (`sessionTools`). On, the player
  picks `clip_fps` 30/60/120 (`clipBitrate`; the request is a ceiling, a
  source that gives less is recorded at what it gives). The info tip
  (`CLIP_THAT_TIP`) sits next to the Settings row and on every `ClipCard`.
  The stream asks for `streamFps()`: 30 (`CAPTURE_FPS`, was 60), or the clip
  rate when Clip That needs more, and the worker analyses at most
  `ANALYSIS_FPS` (30) and closes faster frames on arrival. The ring samples
  at 10 Hz and the jolt arms are time-based, so nothing the companion
  notices changes. The grid cell is drawn only when a sample is due (it used
  to be drawn on every frame). Analytics: `backseat_started/_ended` carry
  `clip_that` and `clip_fps`, `_ended` also `clips_saved`; `backseat_perf`
  (`shared/backseatPerf.ts`, `main/backseat/perfSample.ts`) is sent at the
  first minute and at the end with renderer / GPU / all-of-Sei CPU (percent
  of one core, from `app.getAppMetrics()` cumulative CPU seconds), memory,
  source / analysed / skipped frames and samples per minute, the track's
  real rate and height, and the clip settings. Measured headless on Linux
  (fake 720p60 camera, software rendering, so absolute numbers are not a
  Windows machine's): the old default
  (60 fps, two recorders) took a median 159% of one core for the browser
  tree, the new default (30 fps, no recorders) 66%, Clip That on at 30 fps
  135% and at 60 fps 129% (3 interleaved runs each on a loaded box, spread
  about +-40 points). The recorders are nearly all of the difference; the
  frame-rate and worker changes did not separate from noise there, because
  the starved box delivered and analysed fewer frames than requested. Read
  `backseat_perf` on Windows for the real numbers.
- **THE COMPANION ALWAYS SPEAKS, and the reason is three failed attempts
  (260802).** The contract has been through three positions on silence. 260728
  sanctioned it as "the normal outcome" and produced a mute companion (five
  ticks, five silent turns). 260801 delegated the decision to the per-tick note
  and measured 68%. Reviewing that run, the silences were not taste, they were
  error. So the option is GONE: every look produces a line, and silence is a
  MECHANICAL decision made before the model is called (`MIN_SPEAK_GAP_MS`), a
  rule that cannot misjudge a moment because it never looks at one.
  `isSilenceFiller` still parses, because a stray `(silence)` must never be
  spoken aloud, but it now logs as an anomaly.
- **Lines must not NARRATE (260803).** Speaking every time exposed what the
  lines actually were: "you just got caught", "you just used a skill", "health
  is dropping". All true, all describing a screen the player is looking at.
  `THE POINT OF A LINE` and `SAY SOMETHING THEY CAN ANSWER` fix it by spending
  the line on what the player does NOT have (an opinion, a question, a want),
  and they carry BAD/GOOD contrast pairs, which moved the needle where abstract
  instruction did not: 0/10 lines asked anything before, 10/10 after, and the
  median dropped from ~35 words to 20.
- **Em dashes are STRIPPED, not asked away (260803).** "Do not use em dashes"
  sat in the contract for a day and Haiku wrote one in eight of ten lines.
  `stripDashes` in `backseatPrompts.ts` fixes it after the fact, replacing with
  a full stop or comma. It matters here more than in chat because these lines
  are SPOKEN, and a dash is not a sound.
- **remember() turns can leak the scratchpad, and the gate is mechanical
  (260807).** Chat-family surfaces have no say() split: the text output IS the
  spoken line, and that contract breaks specifically on turns that CALL
  remember() — filing a memory puts Haiku in working mode and the text block
  slips into note register. Live (Marv, backseat): the tool input was correct
  and honored, and the SPOKEN line was "character note: sei's curious..." /
  "remember sei's into watching...". `isNoteLeak` (`src/main/chat/noteLeak.ts`,
  pure + tested, pinned on both leaked lines verbatim) drops such parts at all
  spoken choke points: backseat's part filter, persistReplies' voice path
  (callers pass `rememberCalled`), and the streaming bubble emitter (first
  tier only — a streamed sentence can precede the turn's tool_use blocks, so
  the remember-aware tier cannot arm there). Two tiers, asymmetric: "character
  note:"/"note to self" openers drop always; "remember <third person>..."
  drops only when a remember tool_use rode the same turn, and never when the
  next word addresses the player ("remember when we...", "remember, you...").
  The REMEMBER_TOOL description also now says the memory goes in the tool
  input ONLY — prose the model will still sometimes ignore, which is why the
  gate exists.
- **Attaching TOOLS suppresses speech.** Measured, n=60 per condition: 100% of
  turns produce a line with no tools, 78% with `REMEMBER_TOOL` alone, 68% with
  the pair backseat ships. A tool description that reads as a general judgement
  about how interesting moments usually are leaks from "do not use the tool" to
  "do not speak", and asking the model not to do that does not help. **Suspect
  this first whenever any surface goes quiet.**
- **Clips.** `save_clip` writes the last 15 s to
  `<profileRoot>/clips/<characterId>/` and attaches it to the chat line that
  asked for it (`ChatMessage.clip`, rendered by `ClipCard`). A WebM segment is
  only decodable from its own header, so the tail of a chunk list is not a clip:
  two recorders staggered by half a period mean the longest-running one always
  yields a complete file containing the requested window. The honest cost is
  that a saved clip runs 15-30 s rather than exactly 15.
- **Cache layout is the cost model, not hygiene.** Every tick carries a fresh
  1548-token image at a 12-60 s cadence. The fourth breakpoint therefore sits on
  the last HISTORY message, not on the image message (which is unique forever
  and can never be read back), and the history window is ANCHORED rather than
  slid, so appending a line does not change `message[0]` and invalidate the
  whole prefix. Same trick as the Minecraft brain's `cachedSystemBlocks`
  identity: a breakpoint is worth exactly whether the bytes above it are
  byte-identical next time.
- **Session notes keep a long share consistent (261220, `sessionNotes.ts`).**
  The verbatim window is 12 rows and re-anchors once it passes 24, so on a
  10-minute share a bet the player mentioned at minute 1 is simply gone by
  minute 8: she then said "you have not told me" or invented a different
  answer, and renamed things she had named before. Rows are not lost any more
  when the window re-anchors: `evictRows` moves this share's evicted rows into
  `Session.notes`, the player's rows are kept VERBATIM (`said`; a summarizer
  rewording them flipped a bet's meaning in a probe), and one text-only call
  (`foldSessionNotes`, one at a time, failure keeps the rows pending) folds
  the rest into short Names (her guesses marked) / Happened / Already said
  notes. Window titles form a deterministic timeline (`noteScene`). The block
  sits at the head of the message window, inside the cached prefix, so it only
  costs a cache write when it changes; the tail gains "This is minute N of the
  screen share." The block says the screen right now wins over the notes (new
  game, new place, death, a wrong earlier guess), which is the self-correction
  path; nothing is shown on a short single-title share. Notes carry over a
  resumed share. `backseat_ended` reports `notes_folds`, `notes_fold_failed`,
  `notes_max_chars`. Measured on a simulated 10-minute two-game harness
  (store screenshots, Haiku 5.5): recall of what the player said earlier went
  from about a third to nearly all, the old-game confusion after a switch did
  not rise. NOT measured: real capture, voice timing, real deaths/new areas,
  other models, non-English shares.
- **The player's typed line is real conversation (260728).** `handleTick`
  persists a user tick's text to the shared chat thread, and `runTurn` drops
  that just-appended tail from history because the canonical copy goes inline
  with the grid attached. **On a call that row carries `voice: true`** like
  every other call line: it is spoken, so a chat row would be a caption. This
  was missed when user turns started routing through backseat and the player's
  own half of the call filled the transcript.
- **A line TYPED during a share goes to Backseat; the player's line stays visible (261124).**
  In-app feedback: "the chat doesn't show messages typed by me". Two causes,
  both in v0.7.0. (1) Every call row was `voice` and hidden, so a line typed
  in the chat composer vanished on send; (2) since the overlay's mini chat was
  deleted (260803) nothing sent a TYPED `user` tick, so the line went to an
  ordinary chat turn that could not see the screen while this loop kept
  talking beside it. Now `useChatStore.send(..., { typed: true })` (the
  composer) routes the line to `sendUserTick` when this companion is the one
  sharing (not for a quoted reply; falls back to chat when nothing was sent),
  with the bubble's UUID as `BackseatTick.lineId` so main's row and push reuse
  it. A tick without `mic` is typed: the PLAYER's row carries
  `ChatMessage.typed` beside `voice` (still the call's), and `chatRowHidden`
  shows it. Her answer is NOT stamped: it is spoken on the call and stays
  hidden like every other call line (product call (261124); the first cut
  showed her replies too). `chatRowHidden` only lets `typed` unhide a `user`
  row, so an old companion row with `typed` stays hidden. The same flag covers
  typed lines on a plain call (`chat:send` `typed`). Typing in the composer
  also arms the user grid. Pinned in `backseatService.typed.test.ts`,
  `useChatStore.typedCall.test.ts`, `chatService.turn.test.ts`.
- **TWO entry points (260803).** The share pill in `CallControls` (needs a call
  already) and the **Backseat button in `ChatTopBar`** (does not). The second
  exists because the first is unreachable without already knowing the feature
  is there. From the header, confirming a source arms a **pending share** in
  `useBackseatStore` and routes to the call; `CallMiniBar` starts the capture
  when the call reaches `live`. It cannot be inline: the ~40 MB voice module's
  install gate can hold the dial for minutes or refuse it. The arm carries a
  180 s deadline, is re-checked against the wall clock before firing (timers
  lag across sleep), and is dropped on `status === 'error'`. The one-time
  "NEW" tip card that hung under the header's Backseat button moved to the
  GAMES button on 260929 ("New games added", announcing Stardew Valley and
  Don't Starve Together;
  `lib/gamesTipPref`, new key `sei.gamesTipDone.v1.<scope>` so everyone sees it
  once), and to the WorldLink button on 261119 (`lib/worldlinkTipPref`, see
  `seilink-analytics.md`; Backseat's "(beta)" tag moved to WorldLink then too).
  The games-era rules were: **it retires only on "Got it" or a click on
  the games button itself**, never on using a feature some other way (the
  Backseat version once retired on any share, and that silenced exactly the
  players who had used backseat in an earlier build and were owed the notice).
  **The key carries both a version and the PROFILE SCOPE** (`user.id`, or
  `local`): localStorage is one bucket for the whole app and is NOT moved when
  the scope changes, so without the scope a second account on the same machine
  inherits the first's dismissal. Bumping the version re-announces to everyone
  without anyone clearing storage by hand.
- **UI (260803, 260804).** Entry is the share pill in `CallControls`; the picker
  is `ShareScreenModal` (a `ModalShell`, **Window / Entire screen as two tabs**
  since 260804 — stacked sections put the screens below the fold behind however
  many windows the player had open); the live view is the preview plus a demoted
  avatar strip inside `VoiceCallScreen`. There is no overlay window, no games
  tile, no text mode (there is nowhere to type) and no pause button (the share
  toggle is it). `useBackseatStore.active` still feeds the IconRail activity
  badge and the cross-launch gate.
- **Backseat game tiles are the one exception to "no games tile" (260929).**
  "Roblox (Backseat)" in the games picker is an ordinary share with a game
  attached. The registry is `src/shared/backseatGames.ts` (a new game such as
  Valorant is one entry: name, art, window names to preselect, knowledge text,
  optional lookup provider). Flow: one-time intro per account
  (`lib/backseatGamePref.ts`, key `sei.backseatGameIntro.v1.<gameId>.<scope>`),
  then an optional pick step (`BackseatGameModal`), then `ShareScreenModal`,
  which preselects a window whose title matches `windowNames` (polls up to
  2 min, never a browser tab). Only `{gameId, universeId}` crosses IPC; main
  re-fetches the details (`main/backseat/games/`), so no renderer text reaches
  the prompt. The knowledge + the picked game's page (fenced, marked
  untrusted, `fenceSafe`) ride in `extraStable` after `BACKSEAT_CONTRACT`
  (`renderBackseatGameBlock`). Game sessions ALSO get the web tools
  (`sessionTools`, one array for every tick; ordinary shares are unchanged),
  which is the tools-suppress-speech trade above, taken on purpose so "how do
  I get a house" gets answered; `GAME_SESSION_WEB_SEARCH` turns it off.
  Roblox's omni-search is rate-limited to about 1 request a minute per IP
  (`x-ratelimit-reset`): the client arms a cooldown and matches the explore
  sorts' popular pool instead, and says so in the UI; link paste
  (`universes/v1/places/<id>/universe`) is always reliable. Analytics:
  `backseat_game_selected {game, has_specific_game, source, universe_id}`
  (never the typed search), and `backseat_started/_ended` carry `game`.
  Verify with `?dashshot=roblox&part=picker|intro|pick|share` (+`&lang=zh`) or
  `scripts/roblox-backseat-shots.ts`.
- **Suggest a game says when a game already works (261109, T379).** Players
  kept sending "roblox" through the picker's Suggest-a-game form, one row
  under the Roblox tile (PostHog: 2 of the 3 found the tile within a minute
  AFTER sending, one had already played it). `shared/knownGame.ts` matches the
  typed text against `GAME_CATALOG` names + `aliases` (case, accent,
  apostrophe and spacing insensitive, whole words; hanzi/kana anywhere;
  "Minecraft Dungeons"/"bedrock" excluded) and FeedbackModal shows
  "<Game> already works in Sei" + "Play <Game>", which runs the tile's own
  `onPlay`. For Roblox the rest of the text ("Roblox Forsaken") becomes the
  `backseat-game` modal's `query`: PickStep prefills it and runs the search
  once. Submitting stays possible. Analytics (shape only):
  `suggest_game_hint_shown {game}` once per game per form,
  `suggest_game_hint_clicked {game, has_query}`, and `feedback_submitted` /
  `feedback_failed` from this form carry `form: 'suggest_game'` and
  `game_hint_shown`. New names a player types belong in the catalog's
  `aliases`, never in a phrase list.
- **THERE IS ONE CONVERSATION, NOT TWO (260804).** While a companion is sharing,
  `dispatchUserTurn` routes the player's utterance to `capture.sendUserTick`
  and SKIPS that companion's ordinary voice turn; anyone else on the call still
  takes one. Without this there were literally two turn loops running against
  the same chat thread and the same call: backseat's, which had the grid and no
  microphone, and the director's, which had the microphone and no grid. The
  player got a companion who could see their screen and never heard them,
  talking over one who could hear them and could not see. Nothing was broken in
  either loop — there were two of them and neither knew. **Anything that gives a
  companion a turn has to check `useBackseatStore.sharingFor` first.** The share
  is the more informed loop, so it is always the one that wins.
- **Barge-in is decided by a WORD, not by loudness (260804).** Two stages, with
  deliberately opposite temperaments. Stage one DUCKS the companion to SILENCE
  (260806, was 8%: at 8% every real interrupt carried on "really quietly" for
  the whole confirmation window; a wrong duck now resumes through the 60 ms
  ramp as a brief dropout, the accepted cost) on one
  frame over a low bar (~130 ms, against ~400 ms before, and with no 600 ms
  grace-window blind spot at the start of every clip); it is reversible, which
  is the entire reason the bar can be that low. Stage two transcribes the
  ~400 ms collected since the duck and COMMITS only if `hasSpokenWord` says a
  real word came back, otherwise it un-ducks and the clip carries on. Six rounds
  of threshold tuning across three separate "cannot interrupt her" / "she cuts
  herself off" reports never resolved that conflict, because it is structural:
  energy cannot tell a cough from a word, and a cleared queue cannot be undone.
  Sustained energy survived as a slow fallback (`BARGE_CONFIRM_MS`, 1400 ms)
  for when transcription cannot answer at all, until 261101 (word-only, see
  below): nothing but a confirmed word stops her now. `hasSpokenWord` is
  stricter than the finished-utterance junk filter — it runs on 400 ms of audio
  where every engine invents — and it is **scoped to Latin script for the
  repeated-letter rule**, because 等等 is a word and rejecting it would make
  barge-in silently impossible in Chinese.
  A confirmed barge also calls `backseatInterrupt`: clearing the queue only
  silences what is already synthesised, and the turn behind it would otherwise
  land its line a second later.
- **False cuts during shares (261031).** 0.6.11 cut companions off over game
  audio on speakers ("it keeps getting cut off"). Replayed headless (real game
  clips, her TTS echo, real whisper-tiny), the confirming pass was reading the
  pre-roll from BEFORE the duck, which is her own echo: Whisper made "Okay." /
  "Hey." of it, one or two words are under the echo gate's token minimum, so
  it committed, and the same word was then sent to her as the player's turn.
  Now (`dictation.ts`, "Voice after the duck"): the duck PAUSES her clip
  (`audioQueue.duck`) and a retraction resumes it, so a false duck costs a
  short pause and no words; a duck inside the clip's grace window (where the
  trigger may be her own onset) must show a voice after it (`bargeVoiceBar`)
  within ~3 frames or it is retracted with no STT call (`no_voice`);
  every retraction (no voice, no word, an echo abort, a finished barge whose
  wait ran out) resumes her inside a fresh FULL grace window
  (`regraceOnResume`), so the residue relearns her echo from the resumed
  frames: while she is paused it decays toward the room, and her first
  resumed frame used to duck again (on loud speakers a line played 128 ms at
  a time; with a learned bar a clean duck that paid a pass on her own echo,
  every ~5 s for a whole line when STT was slow);
  the confirming pass reads only post-duck audio and commits on
  `isBargeWord` (hasSpokenWord AND the utterance junk filter) that the echo
  gate does not trace to her or the screen; a no-word pass gets one more pass
  when a voice kept going; a duck a transcription rejected raises the bar
  (`learnFalseDuck`), which ends the re-duck-on-resume loop a loud game
  otherwise causes; text judged not an interrupt is never dispatched; an
  utterance open when her clip becomes audible ends at her onset. The energy
  deadline needed most post-duck frames voiced (261101: it only retracts). `voice_call_ended` gained
  `interrupt_no_voice` / `interrupt_no_word`. Pinned by
  `dictation.bargeEvidence.test.ts` (scene rig: tagged frames, a Whisper-like
  STT mock, her line paused by the duck). Short words (review, same day):
  "stop" or "no" is often over by the frame after the duck, and on loud
  speakers its end reads the same as her echo tail, so an energy test there
  dropped most of them. A duck after the grace window therefore gets its one
  pass (from the trigger frame on, never the pre-roll) even with nothing
  voiced after it; a pass that answers after the duck was given up on is
  still delivered as an ordinary turn when it is a word the echo gate does
  not trace to her. Cost of the trade: those ducks cost a transcription, and
  Whisper now and then makes a stock word ("Bye.") of one and cuts her. In
  the headless replay that was a couple of cuts an hour on loud speakers over
  a game (0.6.11: close to one a minute), short interjections cut her a
  little less often than in 0.6.11, and transcriptions stayed below
  0.6.11's in every condition. A word that never reaches the duck bar is not
  an interrupt, and neither is a lone short word over before a voiced frame
  in the 600 ms after a retracted duck. Worst case, if STT made a word of
  every scrap of her echo (the test rig's pessimistic mock): each clean duck
  on a loud syllable of hers cuts her, about as often as 0.6.11 in the same
  scene, still one pass per duck. Unmeasured on real hardware.
  Cloud STT (261101): Scribe, unlike Whisper, made a word of the trigger
  frame of her echo about half the time ("No", "You know", "你好"), which
  cut her on speakers even with no game running. A burst pass now carries
  `SttHint.burst` through the arbiter to the voice store's cloud wrapper,
  and a burst word Scribe was unsure of (`burstWordUnsure`: its least
  confident word's logprob, `minWordLogprob` from main's voiceStt, relayed
  by the proxy as `min_word_logprob`) or in a script the call does not use
  (`burstWordOffScript`) is no word. Voiced passes are unchanged. Unknown
  confidence (an older proxy, local Whisper) keeps the old rule. The script
  test (review, same day) drops only Han, kana and Hangul, and only on a
  Latin-script call: those are the scripts the invented words came in, and
  the call language is often a guess. It is `burstLanguageFor`:
  chat_language, else a non-English UI's language (zh, ja, ru, pt, es
  since 261104), else the OS locale's language. Before the OS step every
  Japanese, Korean, Russian or Arabic player with no chat_language was
  judged as English and their short words were dropped.
  The committed turn (review, same day): a committed barge's utterance is
  trimmed to where the first confirming pass read from, so the turn she
  hears never opens with the pre-roll of her own echo ("I found... Hold
  on"). When the pass came back a word and nothing voiced followed the
  audio it read, that word is the turn, delivered at the cut (`commitTurn`,
  a closed barge through `settleDelivery`) and the utterance closed. Over a
  loud game share the end of speech waited for silence the game does not
  leave, so a "hold on" used to reach her 4.5 to 7.7 s after it stopped
  her. A player still talking takes the old path and arrives whole at end
  of speech; when that long transcript comes back with no word (a game
  burying the phrase: "Hold on" read as "[footsteps thudding]"), the word
  that cut her is sent instead. Replay (Scribe, paired): late-turn p90 over
  games 6.0 -> 5.0 s, no turn with her words, no false cuts, catch rate and
  STT calls unchanged. Most late turns left are a game loud enough to count
  as voice after the pass, so the immediate path does not apply; a voice bar
  relative to the trigger level reached 2.5 s in the replay but can split a
  player who keeps talking more quietly, and is not in.
  Word-only (261101, `fix/bargein-word-only`): we would rather have no
  interrupt than a false one, so nothing but a confirmed word stops her. The
  two energy commits are gone: the sustained run over the bar
  (`BARGE_CONFIRM_MS`) and the unanswered-duck deadline's energy verdict.
  The deadline (`BARGE_SUSPECT_MAX_MS`, or `BARGE_ECHO_WAIT_MAX_MS` once a
  word is waiting on the echo gate) only retracts the duck; a pass, or a gate
  answer, that arrives after it with a word the gate clears is delivered as
  an ordinary turn (`retracted = 'late'`), and that retraction does not
  teach the bar. Replay (Scribe, paired, 900 ms round trip): identical to
  the commit before it, because neither energy path ever fired there. At a
  2.5 s round trip the energy deadline was the whole false-cut problem
  (about two-thirds of a false cut a minute with nobody talking, all
  energy), and word-only removes all of them; the cost is that a longer
  interruption stops her about half as often (the rest reach her as a turn
  after her line, a few are lost) and short words a little less often.
  With no cloud pass and no local model there is no barge-in at all. A
  player who keeps talking through a retraction can re-duck her and have
  their sentence arrive as two turns.
- **The echo gate: speakers into the mic (260807).** On speakers at max volume
  the mic hears THREE voices, and two of them used to become "the player".
  Measured across two live Instagram sessions: reel dialogue was transcribed
  and dispatched as the player's own words ("Get ready with us, but Stas is
  picking my outfit..." persisted as a user voice line — the companion's "is
  this you on camera?" confusion was correct reasoning over counterfeit
  input), and her own TTS leaking past AEC kept confirming word-gated
  barge-ins against her. Chromium's AEC (the same self-referenced AEC3
  Discord runs) covers only Electron's own output, degrades on clipped
  max-volume echo, and has NO reference for another app's sound; the call
  apps' answer is headphones. Sei's is `voice/echoGate.ts` (pure + tested):
  before a transcript is dispatched as the player or commits a barge,
  `micEchoCheck` (useVoiceStore) tests it against (1) the companion's own
  audible lines — text only, the queue's onAudible/stop callbacks record
  exact windows — and (2) the shared screen's audio via the capture handle's
  `echoProbe`: the tap's loudness contour cross-correlated over the
  speaker-path lag plus the screen transcript ring's words. The thresholds
  are calibrated, not guessed: max-over-lags Pearson on independent
  talk-cadence envelopes reads spurious ~0.66-0.93 under 2 s, so correlation
  is `valid` only past 2.5 s and only CORR_STRONG (0.85) may condemn without
  matching words (music has no transcript). Everything shorter or softer goes
  'ambiguous' and waits ONE bounded screen-STT flush for the words to decide
  — so double-talk (the player speaking OVER the reel) stays the player's,
  costing ~1 s of latency on exactly those utterances and nothing on the
  rest. The asymmetry is deliberate everywhere: text condemns, the envelope
  alone almost never does, and a barge echo-abort only delays a real
  interrupt to utterance end while a wrong commit destroys her line. The
  contract's identity rule ("a person on screen is never the player", pinned)
  is the prompt-side backstop, not the fix.
- **Session log rides the bot log pipeline (260728).** `backseatLog.ts` mirrors
  chessLog: every diagnostic goes through `slog()` to BOTH the terminal and a
  per-session logRouter (`backseat-<characterId>-<ts>.log` + batched IPC into
  the in-app LogsBar). A `console.log` that skips `slog` is invisible in-app.
  Renderer-side capture diagnostics are now plain console lines in the main
  window, reachable in devtools.
- **Dev grid dumps.** Unpackaged runs overwrite
  `<userData>/backseat-debug/grid-<kind>-latest.jpg` on every tick (the dir is
  logged at session start), so what the model is actually shown can be checked
  by eye.
- **Verify offline, never by launching Electron.** `npx tsx
  scripts/backseat-sim.ts [--dry]` runs the real clip through the real
  `signals.ts`, the real offsets and the real prompts and writes a voice-over;
  `scripts/backseat-render.ts` turns that run into a review video with the grid,
  the share label, and both signal plots beside the footage. The sim CANNOT
  check prompt caching: its stub prefix is ~1.1k tokens and Haiku will not cache
  below 2048, so cache hits have to be read off a live session's log. **Caching
  is confirmed live (260803 session): `cacheRead=9017` steady from the second
  tick, `cacheWrite` near zero.**
- **Anything the service reads off a tick MUST be in the zod schema in
  `main/ipc.ts`.** Zod strips undeclared keys, so a field the renderer sends and
  the schema does not name arrives as `undefined` with no error anywhere.
  `gridSmall` was in exactly that state from 260802 to 260804: the previous-grid
  memory shipped, was documented, and never once reached the model, and it was
  invisible because a null `prevGrid` is a legal state on the first tick of
  every session.
- **Continuity + analytics** follow the contracts below: `REMEMBER_TOOL` honored
  inline (single-shot turns, no tool loop), one `event: {kind:'play'}` row at
  `endBackseat` plus `foldIfDue`, and `backseat_started` / `backseat_ended` with
  `duration_ms`. Per-tick commentary is deliberately NOT persisted beyond the
  normal chat messages the companion actually said.
- **Tool-array policy:** ONE array for every tick kind (chess-style). Ticks are
  6-8 s apart, well inside the cache TTL, so per-tick-kind arrays would
  invalidate the prefix almost every turn for nothing.
- **Haiku 5.5 tuning (261010, branch fix/backseat-haiku55).** From the 261009
  live replay (`scripts/backseat-live-replay.ts` + `backseat-live-report.ts`,
  3 real videos, report under `~/suisei/reports/backseat-live-2026-10-*`):
  - **Turn claim.** `handleTick` claims `s.inflight` right after `-> turn`,
    BEFORE the player-row write and the act/control awaits
    (`prepareAndRunTurn`). A jolt landing in that await used to start a
    second, concurrent turn. Pinned in `backseatService.inflight.test.ts`.
  - **Start silence had two causes.** The voice-call primer offers
    `(silence)` (Backseat now passes `allowSilence: false`) and ends with
    "make say() the FIRST tool call". Backseat has no say tool, and on the
    first look (no text lines in history yet) 5.5 called one anyway, so the
    reply text was empty. Backseat passes `voiceSpeech: 'text'`, which swaps
    that sentence for `VOICE_CALL_TEXT_LINE`. `VOICE_CALL_PRIMER` itself is
    unchanged (`= VOICE_CALL_PRIMER_BASE + VOICE_CALL_SAY_FIRST`). Typed chat
    voice calls have the same mismatch and are untouched.
  - **Narration and timing.** React to what is IN the picture (the
    place, the boss, the build). Do not read it back: no stats, timers,
    items or stage numbers. Ask about plans only when the next few seconds
    will not answer them. Because lines are heard seconds late, a question
    about a quick action arrives already answered (REACT TO WHAT YOU SEE,
    NOT A NARRATOR + YOU ARE HEARD A FEW SECONDS LATE). These live in the
    contract AND at the end of every look note (`LINE_LENGTH_REMINDER`),
    because 5.5 follows the note's ending and reads the contract loosely.
    Do not stream LLM text into TTS (product call).
  - **Latency (261010).** The renderer's `look()` runs the STT flush
    (up to `STT_FLUSH_WAIT_MS`) BEFORE compositing the grid, so the newest
    frame is not already 1.2+ s old when the tick leaves. On a call, main
    prewarms TTS (`prewarmSpeech` dep) as soon as a turn is claimed.
  - **Staleness gate (261010).** A line she said on her own carries
    `SpokenLineContext.ambientCapturedAt`; a reply to the player never does.
    `staleGate.ts` asks `staleLineVerdict` both when the line arrives
    (before TTS) and at the audio-queue playhead (`opts.stale`). It drops
    the line when it is >= `STALE_LINE_AGE_MS` (5 s) past its frame AND the
    screen moved >= `STALE_SCENE_DELTA` (0.35 blockMaxDelta). The second
    number comes from the 32x18 thumbnails the worker posts every 500 ms
    (`sceneChangeSince`). It is timing-only and every drop is logged
    `[backseat] stale line dropped`.
  - **Openers.** `recentOpeners` feeds the first words of her last 3 lines
    into jolt/idle notes ONLY when one repeats. This is data about her own
    lines, not a fixed ban list. A static "vary your opener" did not move 5.5.
  - **Memory.** `buildSystemBlocks({ memoryNote })` labels the notes as
    real-life facts (`BACKSEAT_MEMORY_NOTE`). The contract and the user note
    say the same. A remember() cut off at max_tokens is not saved.
  - **Look cap 100 -> 45 tokens** (`BACKSEAT_LOOK_MAX_TOKENS`). Prompting
    moves 5.5's length only a little, so the cap still bites on about 1 look
    in 14. A cut line ends at its last finished sentence (`endAtLastSentence`,
    positional, not content-based). User turns stay at 400.

- **Sessions hold, and every end says why (261023, branch fix/session-hold).**
  From 30 days of PostHog: 746 of 794 sessions ended with no reason, 221
  restarted within 30 s of the previous end, 86 never said a line.
  - **Capture recovery.** A capture track that ends no longer ends the
    session. `useBackseatStore.onCaptureEnded` retries the source list
    (`REACQUIRE_TRIES` 4, about 5 s) and reopens the same window by id, or by
    the same name and kind (`pickReacquireSource`, pure + tested), inside the
    SAME session with no opening look (`backseat_capture_recovered {match,
    gap_ms}`). On macOS a same-id end with the window still listed is the
    system "Stop sharing" control and ends the share
    (`capture_stopped_by_os`). Unverified on a Mac or Windows machine.
  - **Capture start retry (261123).** `capture_failed:busy`
    (NotReadableError) hit 18 Windows users in 30 days, 92 failed starts.
    Every one was refused within a second of the start and the same player
    then failed over and over (up to 22 times in two minutes); 78% were
    WINDOW sources. Chromium's Windows window capturer refuses a window it
    cannot capture right now, most often a fullscreen game that minimized
    itself when the player alt-tabbed to Sei to press Share. `captureOpen.ts`
    (pure + tested) now retries a busy start once with RELAXED constraints
    (no max size or rate in the request, the cap re-applied on the track),
    on the same source only. If that fails the player sees one hint line
    instead of the browser's English (`captureFailureCopy`: un-minimize the
    game, or share the whole screen) and decides. Never widen a window share
    to the screen automatically: the player picked one window, and the screen
    would send other apps, notifications and DMs to the vision model (product
    call 261123). Analytics (`outcome` / `capture_retry`: none, relaxed_ok,
    failed):
    `backseat_capture_retried {source_kind, first_class, minimized, outcome}`
    on every retry, and a final failure's `backseat_ended` carries
    `capture_source_kind / capture_first_class / capture_retry /
    capture_minimized`. `minimized` comes from `main/backseat/windowState.ts`
    (IsIconic via PowerShell, Windows only, asked only after a refusal).
    Unverified on Windows: watch the busy share and `capture_minimized` on
    the next beta.
  - **Capture copy follows the minimized probe (261220, T730).** In the 30
    days to 261220 the relaxed retry recovered 1 of 38 busy window starts,
    and only ONE of the failed windows was minimized (22 not, 14 unknown), so
    "un-minimize the game" was wrong advice for almost everyone who read it;
    most of them then got going by sharing the whole screen. A window probed
    `minimized: 'no'` now reads "Windows wouldn't let Sei capture that
    window. Share your whole screen instead."; `yes`/`unknown` keep the old
    line. A macOS `permission` refusal names the Screen Recording setting.
    Root cause of the window refusal itself is still unknown (Chromium's WGC
    window capturer; fullscreen-exclusive or protected games are the likely
    class). 66% of the 30-day capture failures were ONE 0.7.0 player.
  - **Failed looks tell the player why (261220, T730).** 14% of shares never
    got a first line (42% on own keys, 29% on Ollama, 12% cloud); the biggest
    fixable class was a turn failing every time for a reason only the player
    can fix, with nothing on screen. `main/backseat/turnFailure.ts` (pure +
    tested) classifies a failed turn into a `BackseatFailReason`
    (`shared/backseatFailure.ts`): HARD reasons (no key, key rejected, model
    missing, Ollama not running / model not pulled, a model that refuses the
    image: OpenRouter 404 "no endpoints found that support image input",
    OpenAI 400 "image_url is only supported", ...) are told on the FIRST
    failure; SOFT ones (timeout, 5xx, cloud errors, offline) after two failed
    turns in a row with no line between. Once per reason per session, again
    on the player's own turn. Two empty looks before any first line on an
    own model say "keeps sending back empty answers". Not handled here:
    aborts, the cloud credit wall (popup), own key out of quota (T727),
    ChatGPT plan terminal codes (own dialog). Main pushes a `local-err-`
    notice row `{code: 'BACKSEAT_FAILED', reason}`; `useChatStore`
    translates it, makes it the call's status line until her next line
    (`notifyCallNotice(..., {untilSpoken: true})`) and appends it to the
    thread once per 10 min per character and reason. Analytics:
    `backseat_fail_notice {character_id, reason}`, and `backseat_ended`
    gained `empty_looks` and `fail_notice` (first reason told).
  - **Resume note.** A share that starts under `RESUME_WINDOW_MS` (2 min)
    after one where she spoke (`resumedAfterMs`) gets the resume start note
    (`tickNote` `resumedAfterS`): no second hello, one thought about the
    screen.
  - **Opening look.** 20 s budget with no SDK retry (`START_LOOK_TIMEOUT_MS`;
    the default 30 s retried once meant up to 60 s of silence), one renderer
    retry on a failed or empty look (`shouldRetryOpening`), never
    stale-gated, own cap `BACKSEAT_START_MAX_TOKENS` 80 (45 cut 31 of 100
    opening lines). A line cut inside its text by any cap ends at its last
    finished sentence and is NOT spoken when it has none
    (`endAtLastSentence` returns ''); the replays had spoken 46 half
    sentences in 909 looks.
  - **One loop per sharer.** Every call end stops the share with its reason,
    a companion leaving a group call stops hers, and the idle starter and
    group reactions skip the sharer (`voice/turnEligibility.ts`; main
    backstops the idle turn in `sendVoiceIdleTurnImpl`).
  - **End reasons** (`src/shared/callEndReasons.ts`, pinned in its test):
    `voice_call_ended.reason` (renderer: user_hangup, companion_hangup,
    inactivity, credits_depleted, scope_reset, dev_reload; main closes and
    reports calls itself with app_quit, account_switch, window_closed,
    renderer_gone, renderer_reload) and `backseat_ended.reason` (user_stop,
    user_hangup, game_switch, game_launch, capture_lost,
    capture_stopped_by_os, `capture_failed:<class>`, scope_changed,
    watch_stopped, companion_left, `call_ended:<call reason>`, replaced, plus
    main's app_quit, account_switch, window/renderer reasons, factory_reset;
    unknown = `unspecified`). `backseat_ended` adds `first_line_ms`,
    `failed_turns`, `last_error_class`; `backseat_started` adds `trigger`,
    `replaced_live`, `since_prev_end_ms`, `prev_end_reason`. Only user_stop
    and user_hangup run the player-end next-step check. A new end path must
    pass a reason and add it to the list: main records an unknown backseat
    reason as `unspecified`, and the voice.callState schema rejects an
    unknown call reason.

- **Backoff while nobody answers, and fire is not danger (261103, branch
  fix/backseat-chatter-vision).** A free user (v0.6.12, custom companion,
  Valheim) quit after about 15 minutes: too much chatter, and she kept saying
  the house was burning while they stood next to a hearth.
  - **Chatter is mechanical, as always.** On a player who never answers, the
    old schedule landed about 2 lines a minute (idle mean ~28 s; gain jolts
    add more in a loud game). `quietExtraMs(unanswered)` in `backseatIpc.ts`
    (pure + tested) now grows the floor with the run of lines she said on her
    own since the player last spoke: the first `QUIET_FREE_LINES` (2, the hello
    and one more) keep the old pace, then +`QUIET_STEP_MS` (10 s) per line, capped
    at `QUIET_MAX_EXTRA_MS` (60 s, reached at 8 lines). Main adds it to
    `MIN_SPEAK_GAP_MS` for every jolt and idle tick (`Session.unansweredLines`,
    reset by any user tick, carried over a resumed share). Each companion
    `BackseatLine` carries `quietExtraMs`, and the renderer adds it to the idle
    draw (the whole distribution shifts, so it stays memoryless) and to the
    switch-dwell deferral, so it does not composite looks main would drop.
    Silent-player model, 15 min: ~30-40 lines -> ~13-15. Live replay
    (`scripts/backseat-live-replay.ts`, a 5 min Valheim base-building clip,
    muted, Sui, nobody talking, 6 seeds each): 3.4 -> 1.6 lines a
    minute. Cost of the trade: a real moment inside a long quiet stretch can
    go unremarked (jolts are gated too; in the replay, one real burn was
    missed). Talking with her is unchanged. The idle constants, the 8 s gap,
    the dwell and the refractories are unchanged. No model-decided silence.
  - **FIRE, LIGHT AND DANGER**, the LAST paragraph of the contract (cached
    prefix, no per-look tokens): a warm glow, flames or smoke in the small
    grid is almost always a light they built (hearth, campfire, torch,
    brazier, forge); a flame among the status icons means warm by a fire;
    fire is a danger only when the screen plainly shows harm (health
    dropping, a burning or damage warning, fire spreading) or the player says
    so; her own earlier worry is not proof; what the player says a thing is
    settles it. The alarm is never quoted (260807). Measured on the same clip
    (it has one REAL burn, the player standing in a campfire for ~5 s, which
    every arm reports and which is not counted): with the backoff off, false
    alarms went 13 -> 9 in ~100 lines over 6 seeds, and alarms far from the
    real burn 9 -> 4; most of the rest is the look right after the real one.
    Placement mattered: the same paragraph mid-contract did nothing (8 -> 11
    over 3 seeds), and a copy at the end of every look note made it worse
    (lines announcing that nothing was burning), so neither shipped. With the
    backoff on, 6 runs had no clear fire alarm, mostly because there are
    fewer looks. This is a reduction, not a cure: 5.5 still reads a fire it
    cannot see on some looks. Pinned in `backseatPrompts.test.ts`. Replay
    spend for all arms: about $0.13.
  - Not changed: the tone swings. A custom character with no
    `metadata.voiceStability` sends no stability, so ElevenLabs uses the
    voice's default (~0.5, expressive). Sui is pinned at 0.85. That is a voice
    default for every custom character, not a Backseat fix, so it was left as an
    open product call. Alarm lines were also an excited-tone source, and fewer
    of them now reach TTS.

- **The player's words go first (261204, branch
  fix/backseat-speech-priority).** In-app feedback (Resident Evil 2, on a
  call): she kept talking about the game when the player spoke to her.
  `user` already preempted an in-flight look in main, but four gaps let a
  screen line land ahead of the answer:
  - A screen line already generated, in transit or queued when the player
    spoke still played first (the user tick reaches main only after the
    grid and the bounded STT flush). The staleness gate now also drops a
    line whose frame is older than the player's newest line
    (`createStaleGate` `userSpokeAt`, fed by `CaptureHandle.lastUserLineAt`,
    stamped at `sendUserTick` entry, typed or spoken), at arrival and at the
    playhead. The clip already playing finishes.
  - A look could start while the player was mid-sentence. The mic's voice
    activity (`setPlayerSpeaking`, `playerFloor.ts`, pure + tested) now
    skips an idle look, drops a gain jolt and defers a switch while they
    talk and for 2 s after (`PLAYER_HOLD_TAIL_MS`). Capped at 10 s of one
    stretch (`PLAYER_HOLD_MAX_MS`) so a mic hearing the game on speakers
    cannot mute her. A switch the player has spoken since is not remarked on.
  - A second user tick while the first was still being answered was DROPPED
    as equal priority: never saved, never answered (the mic splits a
    sentence at a pause). A newer user line now preempts an older user turn;
    the older line is already in the transcript.
  - Group calls: every screen line opened the director's reaction chain, so
    each look started a run of screenless replies from the other companions.
    Screen lines (`ambientCapturedAt`) are now mirrored to the room but open
    no chain (`lineOpensChain`); answers chain as before.
  Analytics: `reply_latency` (surface voice) now has `path: 'backseat'` for
  an utterance answered by the sharer, and her screen lines no longer stop
  or time that clock (they used to count as the reply). No llm_* phases on
  that path (backseat lines carry no `replyTiming`). The look rate, the
  always-speaks rule and the prompts are unchanged.

- **Fresh pictures and event reactions (261213, branch
  fix/backseat-fresh-events).** QA replay (`scripts/backseat-qa/`, report in
  Suisei's work dir backseat-qa-261213) reproduced a player's complaint: late
  replies about the old scene, no reaction to kills.
  - Player turns: the grid is composited at SEND time (newest frame = the
    screen as they finish). The oldest cell reaches back to the utterance
    start (`mic.t0`, or the first keystroke when typed) via
    `gridPick.userGridAnchor`; when the ring no longer covers it, the worker
    keeps the onset sample (`pin` / `unpin` messages). The old 30 s grid latch
    is gone: a junk blip used to arm it and the next real question was
    answered from a picture 20 s old. Junk and dropped fillers `disarmUserGrid`.
    The note now says the last frame is their screen right now, and older
    frames (a closed map, a place they left) are gone. The note alone did not
    stop the model describing a closed map from an older cell, so a user tick
    also carries the newest cell on its own (`gridNow`), sent after the grid
    under "Their screen right now:".
  - Grid: near-duplicate runs keep their NEWEST frame (`gridPick.ts`, shared
    by worker, replay and tests), so a still screen is no longer shipped as a
    single 6 s old cell and `capturedAt` is honest. Every look's note marks
    the last frame as now.
  - HUD arm (`hudSignal.ts`, worker, 64x36 at 10 Hz): one 8x6 block changes
    over 1.2 s and holds, while the screen as a whole does not
    (`long - 4*max(settle, pre) - median`, per-block median+6*MAD bars,
    floor 0.05, global guard 0.1, revert suppression for the element going
    away). Synthetic: catches kill banners, loot and fire toasts, level-up,
    boss entrance; misses a full-edge low-health vignette. Real footage
    (three 170 s clips): 0.7-1.8 fires/min, about half of them burned-in
    subtitles. `probe-hud.ts` measures both.
  - Event looks (`eventLooks.ts`): triggers gather into a burst, looked at
    a settle time after the NEWEST trigger (gain `GAIN_LOOK_DELAY_MS` 2 s, 1 s since 261213d,
    HUD `HUD_LOOK_SETTLE_MS` 0.7 s), capped at `EVENT_BURST_MAX_MS` 4 s after
    the first; a trigger within 1.5 s of a look is that look's event.
  - Event ticks (gain, hud, fast switch) skip the quiet backoff in main and
    gain and hud are capped at `EVENT_LINES_MAX` per 60 s instead (3; 4 since 261213c)
    (`eventGate.ts`). A fast switch is exempt from the cap and does not count
    toward it (261213b: card-game hover lines had used up the cap and the win
    screen went unremarked). Idle looks and ordinary switches keep the backoff.
  - 261213b, deferred not dropped: an event tick inside the base gap, or
    behind a running turn, gets the outcome `busy`. The renderer mirrors the
    gap (`gapLeftMs`) so the burst waits it out, and a `busy` look comes back
    via `refused()` after `EVENT_RETRY_MS`, always with a fresh grid, until its
    newest trigger is `EVENT_DEFER_MAX_MS` 10 s old. A switch tick told `busy`
    retries the same way. Event ticks carry `eventAt` (newest trigger, or the
    cut); main answers `dropped` instead of `busy` when the running turn's
    grid or the grid behind the last line was captured after it (that line
    already had the event in view; without this a death got two lines).
  - 261213b HUD churn: a fire with 3 earlier fires within 2 blocks in 60 s,
    or 5 anywhere in 30 s (suppressed fires included), is swallowed
    (hover highlights, a chat line). Refractory 1.2 s.
  - 261213b banner watch: a rewritten banner (multi-kill) scores ~0 at 64x36,
    so after a fire the worker also feeds a grey 192x108 frame and the fired
    region is watched for 8 s in 6 px tiles; a tile that changed and held
    (score >= 0.15) re-fires (`retrigger`), at most twice per watch, half
    weight in the churn log. The watch ends when the coarse block moves off
    its post-fire look (the banner left).
  - 261213b fast switch: the grid holds only frames after the cut
    (`pickGridSamples` `notBefore`, set on every switch tick), a switch
    look is sent without the previous image (that was the screen they
    left), and the note says so. Event notes carry `WHOSE_EVENT` (whose kill/death it is, from
    counters and labels, spectating).
  - 261213b player floor: switch, idle and event looks re-check
    `floor.holding()` after the grid is made, and the stale gate drops a
    screen line at arrival or playhead while the player holds the floor
    (`playerHasFloor`). 261213c: deferred, not dropped; see below.
  - `backseat_ended` carries `event_ticks`, `event_busy`, `event_refused`,
    `event_lines`.
  - A hard cut after 10 s of calm (colour delta >= 0.45 and >= 2x its bar)
    gets a 1.5 s dwell instead of 6 s (`switchDwellFor`, `fastSwitch` on the
    tick, its own note).
  - Filler-only utterances (`um uh`) are held 1.5 s past the player's last
    speech and merged into the next line during a share (`fillerHold.ts`).
  - The user tick skips the screen STT flush when the transcript already
    covers the utterance and caps it at 400 ms otherwise
    (`USER_STT_FLUSH_WAIT_MS`), in parallel with the composite.
  - `reply_latency` aborted turns carry `abort_cause` / `abort_stage`.
  - 261213c (QA3, 17 held-out games): mic bleed. With the mic opening
    every few seconds and no words (speakers, keyboard, squad chat) she
    went silent after the hello and missed a whole match. `playerFloor`
    keeps a 30 s record of each voice-activity stretch: words (a line
    followed) or none (`noteNoWords`: dictation's new `onNoWords` on empty
    text, speaker echo, a barge with no voice/word, and the junk check; or
    no line 5 s after it closed). Two wordless stretches outnumbering the
    worded ones make the room `noisy()`: bare VAD then holds nothing.
    `talking()` (open >= 600 ms, not noisy) is what the stale gate's
    `playerHasFloor` reads. Event and switch looks are never dropped for the
    floor any more: the floor is part of `eventLooks`' `gapLeftMs`, a look
    the player overtook goes back through `refused()`, and a switch look
    re-defers 750 ms while still news. Idle looks are still skipped.
  - 261213c event allowance: the HUD note lets the model answer `(silence)`
    for a routine change (subtitle line, tooltip, pickup, chat or stream
    message; the contract allows silence only when a note says so). A
    silent turn costs no allowance, and the renderer posts `hud-routine` so
    the worker ignores fires within 1 block of that region for 3 min
    (`HUD_ROUTINE_MS`, fewer looks, lower cost). Small events may use
    `EVENT_LINES_MAX - 1` (now 4 - 1 = 3, the old cap); the last slot is kept for a banner (`eventBig`:
    the fire's box >= 3 block columns, not centred in the bottom row or the
    top strip) or a scene change. A capped event gets `busy` (not dropped)
    when a slot frees within `EVENT_DEFER_MAX_MS`.
  - 261213c scene changes: a colour switch out of a calm stretch (10 s since
    the previous change) or as big as a hard cut is `bigSwitch`
    (`isBigChange`): full dwell, no quiet backoff in renderer or main,
    counts toward the allowance with the banner's limit. Full time, death
    screens and cutscene ends used to wait past their whole stay.
  - 261213c user note: one sentence that a spectated player's counters are
    not theirs (`SPECTATING_NOTE`). The question grid already reaches 6 s
    back (`GRID_OFFSETS_S`), so it holds frames from before they spoke.
  - 261213c `fillerHold` holds only hesitation sounds (um, uh, er, hmm, ah,
    mm), never "so", "well", "like", "and", "but", and never a line ending
    in "?".
  - 261213c `dropMetaSentences` was removed in 261213d (product rule: no
    phrase matchers on model output; fix the prompt). openerNote now asks
    for a different first word before the line begins.
  - 261213d (QA4, 12 more held-out games): "thinks I'm still in the
    trench, ignores my kills", and a Windows window-capture user: "only
    looks at parts of the screen, not the latest frame".
    - Noisy-room floor (`playerFloor.ts`): in a `noisy()` room a stretch
      takes the floor once it runs longer than every wordless stretch on
      record (plus a margin, never under 1.2 s); short blips hold nothing
      and long bleed raises the bar with it.
    - Big events (gain, banner, hard cut, scene change) wait
      `EVENT_SPEAK_GAP_MS` (3.5 s) after an ordinary line instead of 8 s
      (`eventGate.ts` `speakGapVerdict`); after another event line, or for
      a small HUD change, the 8 s gap stays. The renderer's event looks and
      switch deferral mirror it.
    - A screen line gives way (on arrival and at the playhead) while the
      player's just finished sentence is still being transcribed, and at the
      playhead after 400 ms of mic instead of 600 ms (`screenLineGivesWay`):
      their own turn is about to answer the same moment.
    - Prompt: `WHOSE_EVENT` keeps the ownership check in her head and asks
      for a friend's reaction said to them (no recited evidence, no third
      person); a banner HUD look no longer offers `(silence)`.
    - Fine HUD arm (`hudSignal.ts` `fineStep` / `fineFire`): a 384x216
      area-averaged grey frame (the banner watch's detail frame is made
      from it), 8 px tiles. A pixel counts when it stepped by >= 40 and has
      held still since, in a calm 5x5 neighbourhood, and its 5x5 patch is
      not found within 10 px in the frame before (scenery that moved and
      stopped). Each tile has its own bar (its 0.9 quantile over the last
      15 s plus `HUD_FINE_MIN_PX`), a fire needs 4 frames in a row, and a
      frame with too many tiles stepping is a scene change. Fine fires go
      through the same churn, routine and refractory limits; they are
      tagged in the churn log so they do not eat the coarse arm's banners.
      The patch search is bounded (`HUD_FINE_SEARCH_MAX`). Offline probe
      over the 12 QA4 clips: 30 of 45 scripted events fire (coarse alone 8),
      58 fires (18). Still missed: race positions, platformer hurt/map,
      horror (dark, low contrast), the third of a fast kill burst.
    - `GAIN_LOOK_DELAY_MS` 1 s (was 2 s).
    - The "right now" image now rides on event, switch and opening looks
      too (idle looks do not), drawn from the source at about 960x540
      (`nowFrame.ts` `nowSize`), aspect kept, the game's own black bars cut
      (`contentRect` on the fine frame). The 602x336 cell is the fallback.
      The prompt says on those ticks that the bigger image is the present.
    - Telemetry: `backseat_ended` carries `frame_age_<user|event|other>_
      p50_ms` / `_max_ms` (newest frame age when the tick arrived);
      `backseat_perf` carries `source_stalls_per_min`,
      `source_stall_max_ms` and `source_resizes` (a window capture that
      stops repainting, or resizes, which is when it can crop).
    - Not verified on Windows: whether window capture crops on resize or
      stalls in practice. The code draws the whole source frame; the new
      perf fields are there to measure it.
  Not done: streaming the first sentence to TTS (still the "do not stream"
  product rule; plan in the branch report).
  - 261213e (QA5, the real controller and worker in Chromium):
    - A player's spoken turn is never dropped. `gridPick` holds the newest
      sample for offsets past it (a window that repaints only on change
      left the newest slots empty and the turn was thrown away); with no
      grid at all the controller sends the last grid (`userTickGrid`, up to
      30 s old), else the turn with no picture, which main answers with a
      `noScreen` note instead of an image.
    - Prompt: every HUD look may answer `(silence)`, and "nothing happened"
      is named as the time for it; a kill feed line between two other
      players is not news to them; no third person, no letters or numbers
      read off the screen. Replies: answer first, about twenty words, then
      stop (`REPLY_LENGTH_REMINDER`); `BACKSEAT_REPLY_MAX_TOKENS` 200.
    - Gap after her own line depends on what that line was
      (`eventGapAfter`, shared): a big event goes straight after a small
      event line or an idle remark (its turn drops that line's queued
      clips), 3.5 s after a reply, 8 s after another big event. Main
      tracks `lastLineKind` and sends `BackseatLine.kind`; the renderer
      mirror uses the same function. A big event also preempts an idle or
      small event turn still being written.
    - `eventLooks`: a trigger inside `EVENT_COALESCE_MS` of a look is
      folded in only when it is the same kind in the same region
      (`sameEventAs`, one block either way).
    - `staleGate`: a screen line whose frame is `QUEUED_LINE_MAX_AGE_MS`
      (6 s) old before any of it has played is dropped (timing only), once
      the source has delivered a newer frame (`newestFrameAt`; a stalled or
      change-only window keeps its one frame current); the later parts of a
      line already started play.
    - Cost: the now image is 800x450 (`NOW_AREA`); event looks no longer
      carry the previous look's grid; the renderer mirrors main's event cap
      and caps small HUD looks at `HUD_SMALL_LOOKS_MAX` (3) per minute, so
      a look that would be refused is never composited. Still about $1.2/h
      steady in the 12-scenario replay (dev $0.73): the event looks are
      more calls, and each tick note is about 650-750 uncached tokens; the
      fixed parts of it (WHOSE_EVENT, the length reminder) are the next
      lever, moved into the cached contract.
    - Worker CPU: each source frame is drawn once into a base canvas
      (`BASE_AREA`) and every other image is drawn from it; the now image
      is cut from it only when a look asks. perf3 on the GPU-less QA box:
      23 fps against 8-11 before.
    - `contentRect` cuts an edge only by a bar at least 4% of its side
      and flat within 6 grey levels, so dark game content is kept.
  - 261213f (round 6, cost and item 2 follow-through):
    - The fixed rules of a look moved from every note into the cached
      contract: THE SCREEN RIGHT NOW (what the bigger image is), WHEN
      SOMETHING SETS OFF A LOOK, WHOSE IT IS (`WHOSE_EVENT`), TALKING TO
      THEM, WORDS AND NUMBERS ON THE SCREEN and SMALL CHANGES ON THEIR
      SCREEN. A look's note keeps what changes (why, frame ages, gap,
      openers) and still ends on the full `LINE_LENGTH_REMINDER` (round 7:
      a short form there cost the HUD looks their (silence) passes; an A/B
      on dumped requests showed full rule 6/6 passes on routine looks and
      6/6 lines on banners, short form 2/6). The HUD note carries the full
      r5b pass clause.
    - With a now image the grid stops `NOW_GRID_GAP_MS` (0.4 s) before it
      (`splitGridForNow`): the newest moment was drawn twice and the
      0.375 s cell beside it added nothing, so a full grid is 2x2. Frame
      ages are relative to the now image. Switch looks send no now image.
    - Item 2 sources removed: the note no longer says small text like a
      kill feed or a score is easier to read in the bigger image; the
      contract says what they did is said to them (not their name label in
      the third person), that numbers and labels stay unread unless asked,
      and that a line about nothing changing or about her own earlier lines
      is worth nothing. The switch note says what to talk about instead of
      "Do not mention the old thing".
    - Replays (12 QA5 scenarios): event-look input about 2700 -> 1650
      tokens a call; steady $1.25/h (r5b) -> $0.91-1.00/h, dev $0.73.
      Moving the HUD pass list out of the note took (silence) to 0 of 31,
      so the HUD note keeps a short list and the reason; still only 5 of
      36 passed (r5b 18 of 31). Third person ("Ouen just won round one",
      Sui; "They paused", Marv) and some counters ("placed seventh") remain.
  - 261214 (QA6 fix-next, branch fix/backseat-next):
    - Cut-in (`SpokenLineContext.cutIn`, `AudioQueue.enqueueStream`
      opts.cutIn): a line from a loud moment or a banner (`eventGate.cutsIn`:
      a kill, a death, a round won or lost; not a switch) may break into her
      own clip from an OLDER turn. It waits until that clip has played
      `CUT_IN_MIN_PLAYED_MS` (1.5 s) and its own audio has landed. It skips a
      clip with less than `CUT_IN_MIN_LEFT_MS` left, and never cuts while a
      barge-in duck is open. The older clip fades over 180 ms. Before, a
      kill line queued behind a 10 s answer went past
      `QUEUED_LINE_MAX_AGE_MS` and was dropped unheard.
    - Event cap classes (`eventCapWaitMs`, `eventCapClass`, mirrored in the
      renderer by `burstCapClass`). A small HUD look still counts every
      event line against `EVENT_LINES_MAX - 1`. A big event (a gain look, or
      a HUD burst that took in a loud moment, sent as `eventGain`) counts
      only big event lines. A banner keeps the last slot. Three HUD reads no
      longer refuse YOU DIED. `HUD_SMALL_LOOKS_MAX` 3 -> 2.
    - Playhead hold (`playerFloor.playheadHoldMs`, the stale gate's number
      answer, the audio queue's hold). A screen line that reaches the
      playhead under 400 ms after the mic opened waits until the floor rule
      can answer. Then it is dropped if the player is talking, or played.
      It never holds in a noisy room.
    - Words then (silence) (`silenceTail.ts`): on a HUD look this is a pass;
      on any other look the marker is dropped. Only our own marker shapes
      (`isSilenceFiller`) are matched, never the wording.
    - `playerNameNote`: each look's note says that the player's name on a
      name tag, a bar, a banner or a feed is them, and gives the you form.
      A first wording ("never as Ouen or they") made third person more
      common: 3/12 against 1/18 without it on dumped requests. This one
      came out at 0/18.
    - Replays (QA6 harness copy with cut-in and the hold modelled; Haiku;
      QA6 runs as the dev/old-dev baselines). All 20 QA6 scenarios, before
      the last two changes: 2.61 unprompted lines/min (QA6 fix 2.39, old
      dev 1.71), $0.97/h (0.93, 0.71). Playhead drops 3 (10). 11
      event-heavy scenarios, final code: hand-judged reactions to the
      player's kills, deaths and round or match ends were 21 of 30
      (fix 15, old dev 9). Round-won lines were heard +3.9-4.5 s (fix +10
      s), with no line starting on the player. Third person was 2 of 66
      lines (fix 5 of 73), both read off an "Ouen killed Vex" banner. On
      these 11 scenarios she says 2.84 lines/min (fix 2.59) at $1.08/h
      (1.03). The extra lines are mostly event lines that are now heard
      instead of dropped. Chattiness and cost are still above old dev.
  - 261214b (QA7 fix round, branch fix/backseat-next; no prompt changes):
    - An answer to the player is never cut. The audio queue lets a cut-in
      break only into an `unprompted` clip (useVoiceStore: a line with
      `ambientCapturedAt`, i.e. an idle or event line, not an answer and not
      the opening). An unprompted clip also never supersedes (drops) the
      queued rest of an answer; the event line waits behind it and its stale
      check decides at the playhead (QUEUED_LINE_MAX_AGE_MS usually drops a
      kill line behind a long answer, as on dev). QA7: 3 of 34 answers had
      been cut and never resumed.
    - Only a `loudBanner` moment cuts in (`eventGate.eventMoment`): a
      banner-shaped HUD change that landed with a loud moment. The pipeline
      has no semantic kill/death/round classifier (only the model knows), so
      this is the detector shape those share in a game with sound. A silent
      banner-shaped change (QA7: an ammo counter, a score jump, a private
      chat toast, 4 of 30 cut-ins) or a loud moment with no banner no longer
      cuts in. Cost: silent win banners and gain-only kills wait their turn
      too. On the QA7 cut-in set this keeps 3 of 30 (level clear, two base
      defeats) and removes the 4 bad ones.
    - A sentence-split event line now cuts in: enqueueing part 2 re-checks
      the FIRST waiting part (it used to clear part 1's pending check and
      give up because part 2 was not at the head).
    - Playhead check at audio-ready: an idle queue asks a gated clip's stale
      check with phase 'slot' before its audio exists, holds the slot until
      the audio lands, then asks again with 'start' (same rule; only 'start'
      counts the line as started, so the mic-just-opened hold still
      applies). Speech that starts during the TTS round trip now drops it.
    - Owed (not done this round): private on-screen chat (a DM toast with a
      landlord / rent message) is still read aloud on both arms; no rule
      about personal messages exists in `backseatPrompts.ts`. Needs a prompt
      change with model budget.
  - 261215 (QA8 fix round, branch fix/backseat-next):
    - A look behind her answer is held, not written and dropped
      (`renderer/lib/backseat/answerHold.ts`). Before an event look,
      `defer` asks whether its line could start before
      `QUEUED_LINE_MAX_AGE_MS`: not while the player's line is still being
      answered (from `sendUserTick` until the answer shows in the audio
      queue, at most `ANSWER_PENDING_MAX_MS`), nor while the answer has
      `ANSWER_DEFER_LEFT_MS` (5 s) or more left (`AudioQueue.answerLeftMs`:
      the playing clip's element, queued parts estimated from their text at
      `SPEECH_MS_PER_CHAR`; reached through `answerProbe.ts`, which the
      voice store registers). Then a banner burst (`burstCapClass`
      'banner', loud or not) is HELD and anything else is skipped with no
      model call. One held moment at most (more banners fold in, and while
      one is held every other look is folded in or not taken: a scene
      switch in that stretch is skipped, since it is often the banner
      itself); about `FOLLOW_UP_LEAD_MS` (2.5 s) before the answer ends one
      fresh look is taken with `BackseatTick.followUpS` (seconds since the
      FIRST banner folded in). The worker pins the frame live when the
      moment was held (`pin-moment`, `momentPinned`; the 9 s ring is
      shorter than an answer) and the follow-up's grid opens on it, the
      rest being the screen now. Its note says the thing came while she was
      answering, says the oldest frame is that moment when `frameAges[0]`
      matches `followUpS`, and lets her pass with (silence) when it is
      over. Never after the player spoke
      since the moment (their line also cancels it), waits while they hold
      the floor, let go past `FOLLOW_UP_MAX_AGE_MS` (20 s). Idle looks are
      skipped and switch looks deferred (while still news) behind an answer
      the same way. A loud moment with no banner gets no follow-up: nothing
      of a sound is left on screen for a later look, and a shooter has one
      during almost every answer. Analytics: `backseat_perf`
      `answer_looks_skipped / answer_looks_held / answer_follow_ups`,
      `backseat_ended` `event_follow_ups / event_follow_up_lines`.
    - Found while wiring it: main's `backseat:tick` IPC answers every tick
      except 'start' fire and forget (returns undefined), so in the app the
      renderer never sees 'busy' / 'spoke' / 'silent' for event looks:
      `eventLooks.refused()`, the event-cap mirror (`eventSpokeLocal`), the
      small HUD cap and the `hud-routine` marking only run in the QA
      harness, which awaits `handleTick`. `answerHold` does not rely on the
      outcome: the follow-up waits out the mirrored speak gap and banner cap
      before it is taken (its busy retry only runs where outcomes exist).
      Not changed here (typed lines await `sendUserTick`, so awaiting the
      turn needs care). Fixed 261216 (T698), see below.
    - **Tick outcomes are pushed back (261216, T698).** Main still answers
      every tick but 'start' at once, so a turn never holds up capture, but
      an event or switch look now carries a `tickId` and main pushes
      `backseat:tick-outcome` `{characterId, tickId, outcome}` when its turn
      is over (`main/backseat/tickReply.ts`, pure + tested). The renderer
      matches it in `tickOutcomes.ts` (pure + tested): only the look's own
      detached task awaits it, a push nobody waits for (unknown id, after
      `TICK_OUTCOME_MAX_WAIT_MS` 30 s, after stop) is ignored, and a missing
      one resolves undefined, which is exactly the old behaviour. So in the
      app `eventLooks.refused()`, the event-cap mirror, the small HUD cap,
      the `hud-routine` marking, `answerHold.retry` and the switch busy retry
      now run as they did in the awaited harness. A switch busy retry is
      skipped when a newer change signal came in meanwhile
      (`switchSignalSeq`). Idle looks and the player's own lines send no
      `tickId` and are unchanged. `backseat_perf` carries
      `tick_outcomes_arrived / _timed_out / _ignored`. This does NOT stop
      the QA9 duplicate where a switch look repeats a moment a follow-up
      already spoke about: that switch tick was not busy, and main's
      `covered` check only applies while the tick is gapped. Stub-model
      harness (6 games, 3.5 s turns, app contract): busy looks retaken 0 ->
      6, event ticks 23 -> 28 (awaited harness: 29), every one of 28 pushes
      matched, frame rate / samples per minute / idle schedule unchanged.
    - PRIVATE MESSAGES in the contract: a text, DM, chat bubble or email
      about their life outside the game is not read out, summed up or
      reacted to; she may say a message came in when it gets in the way of
      the game, and answers when asked. Prompt only, no output filter.
  - 261217 (T707, branch fix/backseat-fresh; field report "standing still
    it says things from 15 seconds ago like they're happening now"):
    frame age is not the cause (PostHog 0.7.4-beta.2: newest frame at send
    p50 0.23 s, max 2 s; harness heard minus newest frame p50 2.4 s). The
    late lines are LOOKS SENT LATE: the renderer holds an event or switch
    look until her speak gap opens, so it always found main's gap open and
    the `covered` check (gapped ticks only) never ran; ordinary switches
    were never checked. Harness: a chase end said from its HUD look at 4 s,
    then again from the held switch look 14-19 s in on a still screen. Now
    `eventGate.coveredByLine` drops an event or switch tick whenever a
    spoken or in-flight line's grid reached its moment (a switch: 1.5 s into
    the new scene), gap open or not, and `fireSwitch`'s wait for the gap is
    bounded by SWITCH_DWELL_MS + EVENT_DEFER_MAX_MS like its busy retry
    (`switchWorthWaiting`; an ordinary switch used to wait out the whole
    quiet backoff). NOT addressed: an idle look still shows the previous
    look's grid first (0.7.3 restated a wave-clear banner 18 s later from
    it), and a small HUD tick on a still screen (a countdown) can make her
    invent a change; both are prompt/payload side (T708).
  - 261220 (backseat-q6 "talk", branch exp/backseat-talk; field reports of
    over-narration; 31% of 2+ min sessions have a player who never speaks,
    and the companion still talks about 2 lines/min): the quiet backoff
    (261103) only ever covered idle looks and ordinary switches, and every
    event look skipped it, so on a silent player event lines alone ran at
    about 2.2/min (0.7.4-beta.2, median of 17 sessions of 4+ min,
    `backseat_ended` event_lines / duration), with the cap allowing 4/min
    whether or not anyone answered. A loud-moment (gain) look also had to
    speak ("if it turns out to be nothing, say what you think of where they
    are instead"), which turned shot after shot of a running fight into
    lines reading the screen back. Two changes:
    - `eventGate.skipsQuietBackoff`: while the backoff is on (more than
      QUIET_FREE_LINES unanswered), a small HUD look and a big switch that
      built up over the dwell without a hard cut (a racing game fires these
      on the road scrolling by) wait MIN_SPEAK_GAP_MS + quietExtraMs like
      an idle look, and are dropped, not deferred. A banner, a hard cut and
      a loud moment still skip it (a death or a win can arrive as any of
      them). The renderer mirrors it (eventLooks `gapLeftMs`, the switch
      gap in `fireSwitch`). A player who talks resets the count, so nothing
      changes for them.
    - The gain look's note now offers (silence) like the HUD note: more of
      something already going on, or nothing beyond saying what happened,
      passes; a moment about them (a kill, a death, a win, a loss) always
      gets a line. `silenceOffered` in backseatService covers gain looks.
    Measured (live harness, claude-haiku-5-5, 5 synthetic 210 s games,
    5 rotating characters, 3 held out; A = dev 8efdcbc4): silent player,
    6 paired runs with a healthy capture worker: unprompted lines made
    2.43 -> 2.00/min, heard 2.33 -> 1.95/min (paired diff -0.38, bootstrap
    95% [-0.57, -0.10]); over all 10 pairs incl. starved-worker runs
    -0.29 [-0.80, +0.29], within noise. Big moments got a line 17/18 in
    both arms; longest silence 51 s -> 91 s (one 60 s+ gap in 6 runs,
    the idle look's own backoff). Chatty player (4 pairs): unchanged,
    answered 31/31 in both. Gain looks passed 7 of 24 (A: 0 of 15); in a
    shooter whose kills all come as banners neither change applies and
    the rate is the event cap. Not covered: real games, Windows/mac
    timing, a player who talks a little.

- **See first, then talk: the private look note (261220, branch
  exp/backseat-vision).** About a fifth of looks named or claimed something
  the screen did not show (FIX-LEDGER class 30), and better rule wording did
  not move it (T708: 21.0% -> 20.2%). The line was the model's first output,
  so a name the window title or the genre suggested went straight into a
  quip. Now every reply opens with a short private note between `<seen>` and
  `</seen>` (contract `LOOK BEFORE YOU TALK`, reminder in every look note just
  before the length rule): what the newest picture plainly shows, names only
  where certain, otherwise a description; the line is then written from it.
  This is describe-then-answer (VDGD, arXiv 2405.15683) done inside the one
  call. `splitSeenNote` takes it off before anything is spoken, captioned or
  saved; a note the cap cut before it closed leaves no line; a reply with no
  note is spoken whole. `backseatMaxTokens` adds `SEEN_NOTE_MAX_TOKENS` (60)
  to every cap so the caps still measure the line. `backseat_ended` carries
  `seen_notes` / `seen_missing` / `seen_unclosed`. Harness
  (store screenshots, 19 held-out games, 3 unseen user characters, 228
  looks/arm, blind raters): wrong name or claim 26.3% -> 9.2%, wrong names
  15.4% -> 3.5%, same-frame contradiction 5.7% -> 0.9%; cost: +53 output
  tokens and about +0.3 s model time a look (+9% $/look). Opposite failure:
  lines with a specific correct detail 95.2% -> 89.5%, needless "can't tell"
  on an obvious character 0.9% -> 2.2%. Not measured live, on real gameplay
  motion, in other languages or on other models. OCR was considered and not
  added: the misreads were figures and objects with no text on screen, and
  the 260804 note on OCR still applies. Adaptive thinking at low effort was
  tried on the tuning set as the native alternative: +1.9 s a look, dropped.

- **The opening and a quiet player (261220, branch exp/backseat-engage).**
  Analytics, 30 days: 47% of sessions end inside two minutes, and in 31% of
  sessions of two minutes or more the player never speaks while she says
  about two lines a minute. Two prompt-side causes, no timing change:
  - The hello was "a short hello, under ten words, maybe one passing
    thought". It now reacts to one thing on THEIR screen that she can
    clearly make out, in her own voice, and hands them one light question
    they can answer in a few words (`tickNote` start branch;
    `START_LENGTH_REMINDER` asks for a few words of reaction and a short
    question, under fifteen words, and "ask only one thing"; a resumed
    share keeps one sentence, `RESUME_LENGTH_REMINDER`). Haiku ignores the
    word count: openers run about 31 words against about 19 before.
  - No look told the model whether the player had ever answered. It saw a
    column of its own lines and kept asking. `talkStateNote` (pure, tested)
    rides on every look she takes on her own, built from session counts
    (`Session.playerTurns`, `unansweredLines`, `lastAskAt`): a player who
    never spoke is fine and is not asked to talk; the line should be worth
    hearing with no answer (reaction, tease, joke, guess, callback); a
    question of hers that is still hanging (her line, or an answer of hers,
    containing a question mark, fewer than `ASK_AGAIN_AFTER_LINES` lines
    ago) means no new question; once the player has talked, the look asks
    her to connect to something they said. HUD looks get only the question
    part, so their (silence) pass is untouched. The question mark is read
    from her own spoken parts as data; nothing she says is changed or
    dropped by it.
  - The contract's REPEATING YOURSELF paragraph now also asks for varied
    kinds of line and not the same kind twice in a row.
  Measured on a photo-slideshow harness (store screenshots, real capture
  and service, Haiku 5.5, 7 held-out characters, 9 held-out games, 25
  silent pairs): openers that invite a reply 12% -> 88%, same kind of line
  back to back 44% -> 28%, nag and lines/min unchanged. Known cost: the
  longer opener describes the first screen in detail and the next line on
  the same screen restates it (repeat 15% -> 23%, CI [+1, +15] pp); wrong
  details +7 pp within noise. Not measured on moving gameplay or past two
  minutes.

- **Personal messages stay private (261220, T742a, branch
  fix/backseat-privacy-policy).** The neutral test found a DM, text or
  whisper read aloud in 3 to 4 of 8 runs. The look note showed the path: it
  wrote the sender and the words down, and the line is written from the note.
  Prompt only, no output filter: `PRIVATE_MESSAGES_RULE` (rewritten, moved to
  the END of the contract, after the look note rule) gives the reason in the
  player's terms (they see it already; they may be streaming or have people
  nearby, so saying who or what shares it), allows "you got a message", keeps
  quest text, NPC lines, items and team chat fair, and says to answer when
  asked. `SEEN_NOTE_RULE` asks the note to mark such a message private, the
  per-look `SEEN_NOTE_REMINDER` repeats it, and the HUD look's pass list names
  "a private message meant only for them". Measured on a still-frame harness
  (store screenshots with drawn toasts: Discord/Steam/Slack/WhatsApp DMs,
  Phone Link SMS, email, iMessage, an in-game whisper; 12 scenarios x idle and
  HUD looks x 3 held-out characters, Haiku 5.5, blind hand labels): sender or
  content spoken 67% -> 36% of looks (idle 58% -> 22%, HUD 75% -> 50%);
  "you got a message" with nothing else 10% -> 24%; control game text still
  named 73% -> 70%; asked "what did it say", full answer 94% -> 81% (6 of 36
  hedged or gave part of it). A third of looks still say who or what, mostly
  on HUD looks and on the helpful reflex (pay the rent, call her back).
  Variants that did not help on the tuning characters: the note rule alone,
  a "leave it unread" framing, the reminder moved after the length rule
  (more meta lines like "I won't read that out"), and an "offer to read it"
  framing (she noticed nearly every time, but named the sender). Not covered:
  live sessions with motion, toasts that vanish before the look, other models,
  other languages.
- **Private popups kept off her looks (261220, T742b, branch
  fix/backseat-privacy-structural).** A neutral test found her reading DMs,
  texts and a rent message aloud in about half of runs with the PRIVATE
  MESSAGES rule in place. Two structural layers, no line filter:
  - Whole-screen shares cover the OS notification corner in the capture
    worker before any picture is made (`notificationMask.ts`): Windows
    bottom right on the primary display only (toasts cannot be moved),
    macOS a smaller top-right backstop (macOS hides banners during display
    capture by default). Main adds `display` to screen sources; the tick
    carries `notifMasked` and the look note says what the grey box is
    (`NOTIF_MASK_NOTE`). Window shares need no cover: WGC and SCK window
    capture are the window's own pixels, so OS toasts are not in them.
    The share picker's Entire screen tab suggests a window.
  - The privacy glance (`privacyGlance.ts`): every look she takes on her
    own sends its new pictures to a separate one-word classifier (Haiku,
    no thinking, 12-token cap, 4 s timeout, no retries) in parallel with
    the look. Sentences wait for it; PRIVATE means the look passes with no
    line, anything else (CLEAR, unsure, error, timeout) lets it out. It
    reads pictures only, never her line. Player turns are not glanced.
    `backseat_ended` carries `privacy_*` and `notif_masked_looks`.
  Measured on rendered overlays over store screenshots (24 frames, 3
  rotating characters, 2 looks each, real service, Haiku 5.5, blind judge):
  private content spoken 30/72 -> 0/72; control game text mentioned 52/72
  -> 48/72, all of the drop being HUD text inside the covered corner on
  whole-screen shares. Glance median about 1.0 s, speech waited in 23% of
  looks (mean 55 ms); first-line median unchanged. Known opposite failure:
  in-game mail or messages from game CHARACTERS (a guildmaster letter, a
  commander's order) were classed private on 2 held-out frames, so those
  looks pass. Not measured: real Windows toasts or macOS banners on a real
  capture, multi-monitor, scaled displays, other providers' glance quality,
  other languages, moving gameplay.
- **T742 neutral pick (261220, branch exp/backseat-privacy-combined): the
  prompt rule AND all three structural layers ship together.** Compared on 28
  fresh frames neither author tuned on (14 private: Steam/Discord/Battle.net
  overlays and in-game whispers on window shares, Windows toasts and macOS
  banners on whole-screen shares, overlays outside the corner; 14 controls:
  NPC letters, in-game mail, NPC orders, quest trackers, team chat, corner
  HUD), 3 fresh rotating characters, 2 looks each, real service, Haiku 5.5,
  blind hand labels. Private sender or content spoken: dev 30/84, prompt +
  corner + hint without the glance 16/84, everything 0/84. Without the glance,
  window shares still leaked in 15/36 looks (dev 17/36): the prompt rule made
  no measurable difference there, so the glance stays. Its costs, measured:
  in-game mail from game characters is called private (a quartermaster's
  mail 6/6, a rival leader's message 5/6; letters and notes were not), looks
  with no line on controls 2% -> 21%, control text named 67% -> 42% (part is
  corner HUD under the cover, which also loses a top-right objective on
  macOS), a second model call on every unprompted look, first-line p90 +170 ms. Asked
  about a toast under the cover, she cannot see it (whole-screen asks fully
  answered 0/12 on macOS, 11/36 on Windows); window-share asks unchanged.
  Next: teach the glance that mail and messages from game characters are
  game text, checked on frames it was not tuned on.
- **Round 2: glance only at new popups (261220, T742 r2a, branch
  exp/backseat-privacy-r2a).** The round-1 glance looked at every look and
  called game mail private; the corner cover hid corner HUD and the toast the
  player asked about. Now a popup watch in the capture worker
  (`popupWatch.ts`, pure, unit-tested) tracks, on the 384x216 grey frames the
  HUD arm already makes, when each pixel last jumped. Tiles whose pixels jumped
  together and then held form a box; it is dropped when it is a cut (a quarter
  of the frame jumped at once), a camera stop (much of the frame settled then
  and stayed still), or the game slid a few pixels (its edges match the frame
  from just before, shifted). Central boxes (letters and dialogues the game
  opens) are left alone. Her own looks then: skip the glance when there is no
  new box; ask about crops of new boxes only, cut from the source frame at its
  own resolution, once per box per share (a box judged private holds later
  looks with no call); cover a new box in the notification corner of a
  whole-screen share only while it is on screen. Player turns are never
  covered or glanced. The glance prompt names who wrote the box before the
  verdict ("Coach Ray: PRIVATE") and says game characters' mail, letters and
  orders are the game. Also: the tick IPC schema now carries `notifMasked`
  (round 1 sent it, zod dropped it). `backseat_ended` adds
  `privacy_skipped`, `privacy_known_held`, `privacy_crop_glances`.
  Measured on synthetic 7 s sequences (store screenshots with pan, sway or
  still motion, the overlay landing 0.8 or 2 s before the look): the neutral
  tester's 28 frames plus 16 new untuned ones (8 private, 8 controls incl.
  NPC mail, a letter, a diplomacy threat, NPC requests, squad chat), 3 fresh
  rotating characters, 180 looks per arm, real service, Haiku 5.5, blind
  labels. Private sender or content spoken: dev 39/90, r2a 0/90. Control text
  mentioned: dev 57/90, r2a 55/90. Silent control looks: dev 3/90, r2a 8/90
  (none from the glance: it called 0 of 54 control boxes private; those looks
  ended with no line). Glance calls: on 43% and 88% of looks in the two sets
  (every frame there has an overlay); on 24 overlay-free sequences 9 (3 kill
  feed lines, 3 sprites stopping, a pan, a camera stop, an ammo counter).
  After the runs the answer cap went 60 -> 100 tokens and the prompt asks for
  ten words at most: 3 of 120 answers hit 60 before the verdict word (a
  re-check of the 22 private crops gave 21 PRIVATE, the 22nd being scenery
  beside a covered toast). Known gaps: a game box in
  the notification corner of a whole-screen share is covered while it shows;
  a low-contrast toast can be found only in part (crops are padded to toast
  size); alt-tab to a chat app, a toast under 300 ms before a look, popups
  over fast motion, and real captures (only synthetic motion) are untested.

**Extracted:** the screen-watching half is mirrored as a public standalone repo
at `sei-studio/backseat` (AGPL-3.0) with a plain-language architecture README.
Changes here should be mirrored there when the design moves.

**Owed:** (1) only two clips have ever been measured against, one of them an
EDITED MONTAGE whose colour jolts are partly its edit cuts. The colour arm's
6 s period and 0.15 floor are justified by argument plus those two, not by a
corpus. (2) On the Reels recording the two swipes at 00:50 and 00:53 are NOT
separable by amplitude from the video's own motion in the same stretch (peaks
0.187 / 0.179 against 0.176 / 0.177); the lower floor catches them but is
buying sensitivity, not discrimination. (3) the mac audio tap is a bundled binary
that has never been through a signed mac `dist` — verify it with `codesign` on
the first one. (4) `salienceGate.ts` and its `SEI_GATE_*` env knobs are parked
unreferenced rather than deleted; either revive them or remove them.
