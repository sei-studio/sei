# Guided first moment (260926)

A new player's first session ends in their companion's chat, with the
companion greeting first and one concrete next step under the greeting. Before
this, onboarding landed on Home: 24% of new installs never used any surface.

- **Who gets it.** `firstMomentCompanion(res, suiId)` (`lib/firstMoment.ts`)
  in `App.tsx` `handleOnboardComplete`, only on the `res.tutorial` branch (a
  NEW player; the returning-user / `accountHasProfile` route passes
  `tutorial:false` and never arms). The companion is the generated one, else
  Sui. Every backend works: the greeting is the ordinary first-meeting turn on
  `buildLlmProvider()`.
- **Flow.** `useFirstMomentStore.arm(id)` starts a Minecraft install probe.
  The tutorial still runs; its end (`TutorialOverlay.finish` ->
  `enterFirstMoment()`) navigates to that companion's chat instead of Home.
  `useChatStore.load()` on the empty transcript asks `greetingOptions` (waits
  at most `MC_PROBE_WAIT_MS` for the probe) and passes
  `chatOpened(id, {firstMoment: {primary}})`; main adds
  `thoughtFirstMoment(primary)` after `THOUGHT_FIRST_MEETING`, so the greeting
  (which already knows `preferred_name`) ends on the invitation. After the
  whole greeting is revealed the store goes `ready` and `ChatScreen` renders
  `FirstMomentCard` at the end of the message list (hidden while the tour is
  active or a game is open). The full tour opens the chat at its say-hi step,
  so the greeting can land mid-tour; the card waits for the tour to end.
- **Buttons reuse existing paths.** Chess and Minecraft go through
  `requestGameLaunch` + `openGame` (the Play together tiles), Backseat through
  `requestGameLaunch` + the top bar's cold `share-screen` picker (confirming a
  source starts the call too), the call through `startOrOpenCall`.
- **What leads (261023).** Backseat leads ("Show me your game"), then
  Minecraft when offered, then chess, then the call. Minecraft leads instead
  when a LAN world is open, and is offered at all only then or when an install
  was detected. Backseat is left off (and chess leads) only when the vision
  probe says the model cannot see images (`visionBlocked`, same rule as the
  top bar button). Why: on fresh 0.6.8 installs (10-10..10-22, n=307 real) the
  card led with chess for 255 of 258 people and chess was tapped 13 times;
  Backseat was the first activity for 80 people (Minecraft 27, chess 15)
  without being on the card, and /ai-backseat-gamer is the top download page
  after the home page. 20 people
  finished onboarding and never used anything; 14 of them saw the card and
  left without tapping it (~/suisei/reports/onboarding-funnel-2026-10-23.md).
  `thoughtFirstMoment('backseat')` makes the greeting invite a screen share.
  Primary styling is borderless: an art tile lifts on `--shadow-pop`, an icon
  tile takes the accent fill.
  "Not now", any tile, or the player typing a message instead (`typed`)
  retires the card for the session. Nothing persists; an account scope change
  resets the store. LAN state is read from main at planning time (the state
  main's greeting turn sees), falling back to the renderer's cached copy.
- **No card without a greeting.** An existing transcript, a chat already
  loaded this app session (`already_loaded`), a message sent before the card
  was up (`typed_first`), an empty greeting, a failed greeting call or a
  planning error settles the store as `failed`: the plain chat, no card.
- **A failed greeting says why (T862), for every new companion, not only the
  first moment.** Main tags it `GREETING_FAILED[<source>:<class>]`
  (`shared/greetingFailure.ts`, `main/chat/greetingFailure.ts`); the chat shows
  one row `local-err-greeting-<reason>-<time>` as the app's own line
  (`components/GreetingFailure.tsx`): no portrait, no name, never saved, never
  sent to a model, not a preview on Home. All its lines are existing ones
  (`lib/greetingLine.ts`). One button: Try again, Switch to Sei, or Open
  Playtime (`greetingAction`). The greeting stays owed until the player writes
  or it works: the button, opening the chat again, and coming back to the
  window (only for reasons fixed outside Sei) ask once more; nothing retries on
  a timer. Superseded, account-switch and persona-refused greetings show
  nothing. A retry that works after a failed call still brings the card.
  A failed greeting leaves `.first-greeting-owed` in her memory folder, so a
  call dialled in between (which stamps `last_chatted`) or a restart does not
  cost her the greeting. One rate limit, server error or empty answer reads
  "Something went wrong"; a Sei error with an HTTP status is never "check your
  connection", and a Sei 401 offers Sign in.
  The first chat row removes that mark; the "called for" row a hang-up writes
  is not a conversation (`nothingSaid`), so she can still greet after it.
- **A refused greeting (T857)**, chat or call, is asked once more
  (`llm/refusedTurn.ts`, `greeting: true`, its own note: there is nothing to
  turn down). Then it is her words, or the failed-greeting line. The refused
  half line is never shown. Counted once, as `model_refusal` with
  `turn: greeting` and what the second try did.
- **A failed call greeting (T864)** uses the same tag and lines. Main pushes a
  `GREETING_FAILED` notice (`greetingNotice`); the renderer shows it as the
  call's status line until she speaks, never in the thread. A spent allowance
  or a refused persona keeps its own popup and no line. Counted as
  `surface_error {surface: voice, turn: greeting}`.
  Main pushes the greeting's thoughts only after `prepareChatTurn` succeeds,
  so a failed prep cannot leave "a button will appear" queued for the
  player's first message. The one-time header tip (WorldLink since 261119) is held back while the
  moment is pending or showing (`shouldShowWorldlinkTip.firstMomentLive`).
- **Analytics (shape only, renderer `sei.track`):** `first_moment_shown
  {primary, minecraft_offered, backseat_offered, companion: sui|generated}`,
  `first_moment_action {action: backseat|chess|minecraft|call|dismiss|typed,
  primary, ms_since_shown}`, `first_moment_fallback {reason}`, sent once per
  arm. A card after a retry has `first_moment_shown {after_fallback: true}`:
  that moment is in both counts. Not session events, so nothing to add to `SESSION_EVENTS`. `typed`
  counts spoken lines too; since T862 it (and `typed_first`) carries `input:
  typed|spoken`. A failed greeting is `surface_error {surface: chat, turn:
  greeting, error_class}`, once per companion, source and class in an app run;
  the source is the event's `ai_provider`.
- **Verify in a tab:** `?dashshot=chatfirst` (Backseat + Minecraft + chess +
  call), `&nomc=1` (no Minecraft), `&lan=1` (Minecraft leads), `&novision=1`
  (text-only model: chess leads, no Backseat). The harness greeting is
  a stub; the live greeting's wording is the model's.

## The WorldLink tour is a second tutorial mode (261105, T337)

`useTutorialStore` also runs the guide's short WorldLink tour (`mode:
'seilink'`, steps `sl_offer` / `sl_button` / `sl_room`). It never runs in the
session that ran onboarding (`noteOnboardingThisSession` in
`handleOnboardComplete`), waits for a calm Home, is not persisted in
`tutorial_state`, and does not hand off to the first moment. Details in
`docs/agents/seilink-host.md`, "Entry points and the first link".
