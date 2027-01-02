# Playtime page (261110)

The rail's star opens **Playtime** (`view.kind === 'credits'`,
`screens/PlaytimeScreen.tsx`). It holds every AI, model and voice choice the
app has. Settings keeps one row, "Brain, voice and plan", that opens it (web
search stays in Settings under Games & search; the "Link ChatGPT" sign-in row
stays in Settings > Account because it is an account setting).

## Tabs

| Tab | Setup | Not in use | In use |
|---|---|---|---|
| Sei | `ai_backend_kind: 'cloud-proxy'` | one line + Switch to Sei (sign-in first when signed out) + Manage billing for paid plans | `SeiPlanTab` (CreditsScreen.tsx: usage, plans, billing) + the optional ElevenLabs key row |
| ChatGPT | `local` + `provider: 'chatgpt'` | one line + the official Continue with ChatGPT button (`ChatgptPlanSettings compact`) | Brain: Using ChatGPT plan, model, Disconnect, our count of plan replies this week with 7-day bars, Manage usage (chatgpt.com). Voice panel |
| My keys | `local` + any other provider | one line + Switch to my keys; with no key saved that opens the key setup (`MyKeysSetup`) in its place | Brain: provider, model, masked key. This week / This month spend, spend per day, the monthly alert. Voice panel |

- The page opens on `view.tab` when a deep link set it, else on
  `playtimeTabForSetup(backend, provider)` (`lib/playtimeTabs.ts`). An unknown
  backend (main has not reported) opens Sei and marks no tab active.
- Every switch goes through `SwitchBackendConfirmModal` (one heads-up line,
  plus the renew note for a paid Sei plan). `applySwitch` in PlaytimeScreen
  is the only switch path: ChatGPT sets the provider first, then
  `proxyConfigure('local')`; My keys is below; Sei is
  `proxyConfigure('cloud-proxy')`.
- **My keys waits for something that can answer (261227, T822).** Before,
  the button went local with no key saved: a free player at the credit wall
  who then left had a companion that could not answer, and was no longer on
  Sei when free play came back. Rules in `lib/ownKeySwitch.ts`:
  - Signed in, or on the ChatGPT plan (`keyComesFirst`): with no usable key
    (`savedKeyProvider`; Ollama needs none, a key left in the slot under the
    ChatGPT plan does not count) the button opens `MyKeysSetup`. Sei or the
    plan keeps answering, and nothing is written, until Save & switch.
    Save & switch has no confirm modal; the setup shows the same notes
    (`useSwitchNotes`: device voice download, plan renewal).
  - `readyOwnKey` order (T823): key checked, key saved, provider stored, then
    the backend. The check is `llm:check-key` (`main/llm/checkKey.ts`): the
    model list and a one-token chat at once, with the typed key, which is not
    saved for it. It stops the switch on `rejected`, `region`, `no_credit`,
    `maybe_rejected` (a 401 that is a web page: Perplexity or a firewall) and
    `unreachable` (no connection, nothing in 10 s, a web page, or 403 for both
    requests) and `model_refused` (OpenAI refuses every way we can ask the
    picked model, e.g. an organisation it has not verified); every other answer (a list this key may not read, 404, 429,
    5xx) means `ok`. The chat asks the picked model, which a working key may
    not have, so a 401/403 there is `ok` when the list worked (never on
    OpenRouter for a 401: it lists for anyone). A 403 counts as a refused key
    only when its body says the key is dead (`keyRefusal.js`). The setup says
    why in one line (`keyNotTakenText`), and "Switch anyway" (`mayGoAnyway`)
    goes on for `no_credit`, `maybe_rejected` and `unreachable`, which the
    check can get wrong, and for `model_refused`, where another model answers. A key typed for those is kept for its provider when
    no other key is saved.
  - Cancel, another tab or leaving the page drops a running check (`attempt`
    in PlaytimeScreen); it then switches nothing.
  - "Change key" on My keys runs the same check first; the old key stays until
    the new one is taken.
  - A key stays with its provider: `api_key.bin.owner` records whose it is, and
    `hasApiKey` / `loadApiKey` treat another provider's key as none. No record
    (a key saved by an older version) works as before. The sign-in and boot
    cloud defaults ask whether ANY key is saved, so nobody is moved to Sei
    because the key is another provider's.
  - Signed out and not on the ChatGPT plan: nothing else can answer, so the
    button switches at once as before.
- **The way back (T822, T823).** `BackToSeiOffer` ("Switch to Sei", signed in
  only) sits under an own-key failure: the newest chat row
  (`OWN_KEY_ROW_PREFIX`) and the three launch panels (`ownKeyErrorReason` in
  `lib/errors.ts`). One tap, no confirm, never automatic: the player did pick
  My keys. Going back to Sei also clears the automatic-launch block a no-key
  or Ollama failure left (`summonGuard`).
- **Own-key failures in chat (T823).** `shared/ownKeyFailure.ts` is the one
  list. Main tags a failed own-key call `OWN_KEY_FAILED[<kind>:<reason>]` from
  the typed error (`withProviderRefusals`); `surfaceErrorClass` strips the tag,
  so `surface_error` classes did not change. No key, no credit, a refused key
  and a missing model are named at once; a refused request on the second
  failure in a row, a rate limit, timeout or provider error on the third
  (`OWN_KEY_NAMED_AFTER`), and "try again" until then. A named line stands once
  per chat and moves under the newest message on every failure, so no message
  goes unanswered and none repeats. On a call it is the call's status line
  until she next speaks (an answer or an idle nudge). These rows have no Reply
  button (`isAppRow`): a reply would send our text as her words. A web page
  in place of the provider's answer (login page, firewall) is `web_page`,
  named at once (`main/llm/webPage.ts`). A 403 that is not about the key is
  `not_found`: the model picked is not open to it.
- **An Ollama model that cannot keep up with a game (T891).** The same
  standing row and button, with lines of its own (`shared/ollamaGame.ts`):
  `slow` (measured twice; told once per model and Ollama address, kept in
  `ollama-notice.json`), `unfinished` (a line in the game still being worked on
  after 45 s, at most every ten minutes), `too_small` (a line she cannot
  answer because the model holds too little, at most every ten minutes) and
  `loading` (a line waits while the model still loads; no button). A model
  picked here reaches a running Ollama game (`main/ollamaLiveModel.ts`); one
  that cannot play does not, and the line under the picker says why
  (`llmOllamaPicked`, `OLLAMA_PICK_COPY`). How it
  is measured: bot-llm-internals.md, "Ollama in a game".
  In a game, a key refused three times over at least a minute, with no answer
  in between, stops the session with `INVALID_API_KEY`
  (`bot/brain/llm/keyRefusal.js`).
- **The picked Claude model (261227).** On an own Anthropic key, everything she
  says or does runs the model picked in My keys: chat, calls, screen looks,
  chess, Draw!, and the games as before. Sei cloud ignores the pick.
  - Background helpers name their own model and never run the pick: folds,
    screen-share notes, the after-game check, the chess profile, the Draw!
    guess check, the DST survivor and Stardew look, a new character's sheet
    (all `COMPANION_MODEL`), and memory and knowledge compaction and persona
    expansion (Sonnet 5, as before). A new helper must pass `model:`, or it
    runs on the person's most expensive pick.
  - `bot/brain/llm/pickedAnthropicModel.js` fits the request to the model
    (thinking, effort, room in max_tokens, forced tools, stale thinking
    blocks), for main and the bot. A new Claude model needs a look there and a
    line in `MODEL_PRICES`.
  - Prices next to each model come from `MODEL_PRICES` with
    `ANTHROPIC_PRICES_DATE` (`shared/llmUsage.ts`), exact ids only; a model
    not in the table shows no price.
  - A stored model Anthropic has retired runs the default
    (`modelRetirement.js`), as for Gemini.
  A stored `claude-haiku-4-5`, the setup default until 261008, is unset once per
  profile (`CONFIG_MIGRATIONS` v2 in configStore.ts); picked again, it stays.
- Deep links: the credit wall (`HardStopModal`) goes to `tab: 'chatgpt'` or
  `'mykeys'`; the plan offer, the startup popup action and the usage-limit
  popup go to `tab: 'chatgpt', useChatgptPlan: true` (the one-shot intent,
  `chatgptPlanIntentStep`); the spend alert goes to `'mykeys'`.
- ChatGPT connect and `invalid_grant` (261123, T-A): when the token endpoint
  refuses a NEW registration's code, `authorize()` in
  `main/chatgptPlan/session.ts` reauthorizes once with the client id that
  callback issued (SIWC docs, sign-in step 3), so a second browser tab opens
  with the account selector. Dropping that id made every retry register again
  and fail the same way. If the retry also fails, the inline line tells the
  user to finish in the newest tab or sign out of ChatGPT in the browser
  (`signInFailureText` with `signInErrorDetail`). Tests: `invalidGrant.test.ts`
  (real loopback listener, fake token endpoint on 127.0.0.1, never OpenAI).
  261130 (T588): in 0.7.0 every `exchange_failed` was `invalid_grant` (31
  people, 30 on Windows, 26 of the 28 mapped ones signed in to Sei with
  Google, 1 recovered), and 0.7.0 has no issued-client retry. A transient
  exchange failure (no answer, 5xx, 429) is now retried once with the same
  code; a refusal never is. `grant_hint` (`grantHintOf`) classes the token
  endpoint's `error_description` so the next refusals say why; the text itself
  is never kept. The onboarding/Settings ChatGPT account login reports its
  browser-step failures as `chatgpt_account_login_failed`.
- No percent meter and no reset time for the ChatGPT plan: OpenAI does not
  tell us the plan's remaining usage. The reply count is ours.
- Own key out of quota or credits (261220, T727): `withProviderRefusals`
  (`main/llm/index.ts`) rethrows a BYOK provider's quota / billing answer as
  `BYOK_QUOTA[<kind>]` (detector: `bot/brain/llm/quotaRefusal.js`). It is
  `byok_quota` in `surface_error` (never the cloud `payment_required`), the
  Playtime key test token `byok_quota`, and one line, "Your {provider} key is
  out of quota or credits. ...", in chat (the standing own-key line, T823;
  `shared/ownKeyFailure.ts`), as the call's status line (no
  Reconnecting retry), and in the thread for backseat (a transient `notice`
  row). The game bot stops with ErrorClass `BYOK_QUOTA` only on a `hard`
  verdict: a Gemini quota 429 without `limit: 0` may be a per-minute limit.
  That `soft` verdict is a rate limit everywhere else too since T823 (tag
  `rate_limited`, `surface_error` `rate_limited`, key test `http_429`), so
  `byok_quota` counts from before it include Gemini's per-minute limits.
  A Sei cloud answer is never tagged: the cloud provider is not wrapped, a
  provider whose client is the proxy (`ChatSdk.backend`, stamped on the
  Anthropic provider) is passed through, and the proxy's own shapes
  (`payment_required`, `rate_limited`) and an Anthropic bare 402 are never
  read as own-key quota (`chessCreditWall.test.ts`, `byokQuota.test.ts`).
- Dead or retired model (261221, T759): Google answers 404 "no longer
  available to new users" for gemini-2.5-flash and older ids, so the Gemini
  default is `gemini-3.5-flash-lite` (`DEFAULT_MODELS`, bot `config.js` and
  `GEMINI_REPLACEMENT_MODEL` in `bot/brain/llm/modelRetirement.js` must
  agree; `llmCatalogSync.test.js` checks). A stored retired Gemini id is
  mapped to it when the provider is built (main `liveModel`, `llmInitSection`,
  bot `geminiProvider.js`), logged once, the config is not rewritten, and the
  Playtime list hides retired ids. Any other missing-model answer is rethrown
  by `withProviderRefusals` as `MODEL_NOT_FOUND[<kind>]` (detector
  `bot/brain/llm/modelRefusal.js`): `model_not_found` in `surface_error` and
  the key test, one "pick another model" line in chat and on a call (no
  Reconnecting retry), `model` in the bot's LLM telemetry. `surface_error`
  carries `model_id` / `model_remapped` (`surfaceModelProps`).
- Retired ids of the OpenAI-compatible providers (261231, T898): five defaults
  were dead (gpt-5-mini since 2026-12-11). `SHUTDOWNS` in `modelRetirement.js`
  maps exact ids from their shutdown date to the model the provider names,
  or to a cheaper one where that costs more than the retired model did (the
  player pays; exceptions are marked in the table);
  gpt-4o(-mini) and gpt-4.1(-mini) follow on 2027-01-14. It is applied when a
  provider is built, in the model list, in Playtime's My keys and in
  `surfaceModelProps`, and never on a base URL that is not the provider's own.
  To retire an id: add the row; to change a default: `DEFAULT_MODELS`, bot
  `config.js`, `COMPAT_DEFAULT_MODELS`. A test of an old id must set the date.
- A game session stops with that line too (`MODEL_NOT_FOUND`, orchestrator.js)
  after three missing-model answers over a minute, as for a refused key.
- Defaults that cannot stop thinking (gpt-oss on Groq and Cerebras, GLM-5.3 on
  Together and Fireworks) get `reasoning_effort: low` and 2048 more
  `max_tokens` (`hostedReasoningEffort`). Their other models are sent as before.
- Gemini 3 thought signatures: a replayed functionCall must carry the
  `thoughtSignature` Gemini sent, or the next request is a 400.
  `bot/brain/llm/geminiThoughtSignatures.js` keeps them by tool_use id for
  both mappers and puts Google's placeholder on the first call when none is
  known.
- OpenAI reasoning models (gpt-5*, o-series; not `-chat` ids) on kind
  `openai` only: `max_completion_tokens` (visible budget plus reasoning
  headroom), `reasoning_effort` minimal (gpt-5 / -mini / -nano) or low, and no
  `stop`; main applies stop sequences and the length cap client-side
  (`bot/brain/llm/openaiReasoning.js`, `openaiCompat.ts`).
- OpenAI models from gpt-5.4 on (and every -pro, -codex, -cyber id) refuse
  function tools on `/chat/completions` unless the effort is `none`, or always
  (261231, issue #65). On OpenAI's own address both layers send them to
  `/v1/responses` (`openaiRoute.js` picks endpoint and effort,
  `openaiResponses.js` builds the request; the events are read by the same
  wire as the ChatGPT plan). A 400 that names the effort moves the model one
  step on for the session, so an unknown id is not dead. A 400 with `param`
  `stream` (an organisation OpenAI has not verified) sends the same request
  without streaming from then on, also on `/chat/completions`. A custom base URL
  stays on `/chat/completions`. New model: check its page for the lowest
  effort and add it to `responsesEffort` and `MODEL_PRICES`, then run
  `scripts/openai-own-key-check.ts` with a key.

## Usage ledger (replies and own-key spend)

- `shared/llmUsage.ts` (pure): normalizes every provider's usage shape
  (Anthropic, OpenAI Responses, chat completions, Gemini), prices it from
  public vendor list prices (`MODEL_PRICES`, longest id prefix, `vendor/`
  dropped), summarizes 7 days and the calendar month, and decides the alert
  (`shouldFireSpendAlert`). A model with no price shows tokens, never $0.
  Ollama is free; the ChatGPT plan is never priced.
- `LlmUsage.input_tokens` in main EXCLUDES cached tokens on every provider, as
  Anthropic reports it. Until 261226 (T815) the OpenAI-shaped and Gemini
  mappers left them in, so main's cached input was priced twice (older ledger
  days keep the old numbers). The mappers now go through `normalizeUsage`.
- `main/usage/llmUsageLedger.ts`: one `llm-usage.json` per profile (per-day,
  per provider|model totals, 62 days kept). Writes are serialized and
  registered with `trackScopedWrite` (tests that remove the profile dir must
  `drainScopedWrites()` first). Fed by `withUsageMeter` (main's own
  providers: chat surface, persona expansion) and by the bot's
  `meterProvider` through the `llm-usage` port message (botSupervisor).
  Cloud calls are never recorded: the proxy's ledger is the truth there.
- The renderer reads it through `sei.usageSummary()` (`useUsageStore`, every
  60 s while the page is open).
- Spend alert: `spend_alert_enabled` + `spend_alert_usd` (config). After each
  own-key record, main fires once per calendar month per amount
  (`spend_alert_fired_month` + `spend_alert_fired_usd`: raising the amount
  re-arms it), pushes `usage:spend-alert` and the renderer shows
  `SpendAlertBanner` (a NoticeLine). It only warns; nothing is paused.
- 261120 (`main/capNotices.ts`, also the credit wall): main keeps the alert
  until the banner is dismissed (`usage:spend-alert-pending` / `-ack`), so a
  window opened after it fired (macOS with no window, a reload) still shows
  it, and when the app window is not in front it posts an OS notification
  (Electron Notification; Windows needs `app.setAppUserModelId('com.sei.app')`,
  set in index.ts) plus a Dock bounce / taskbar flash. Dev check:
  `SEI_DEV_CAP_NOTICE=spend|wall` (+ `SEI_DEV_CAP_NOTICE_HIDE=1`), unpackaged
  only. Packaged check of the wall: `scripts/cap-wall-stub.mjs` +
  `SEI_PROXY_URL`.

## Voice

`components/playtime/VoicePanel.tsx`, on the ChatGPT and My keys tabs:
- ChatGPT: On this device / ElevenLabs key. Sei voices (signed in) and its
  "Free allowance" row are built but hidden behind
  `SEI_VOICES_FOR_CHATGPT_ENABLED` (`shared/ttsEngine.ts`, false), see below.
- My keys: On this device / ElevenLabs key / Fish Audio key.
- Sei tab (cloud): the optional ElevenLabs key (only for voices in the user's
  own ElevenLabs account and the Voice Library tile; Sei's pool voices and
  STT never use it), then one collapsed "Advanced" line
  (`components/playtime/CloudVoiceAdvanced.tsx`, 261120): Voice provider (Sei
  voices, default, or Fish Audio) and the Fish Audio key. Stored as
  `cloud_tts_provider`; main's `fishOnCloud` sends a cloud line to Fish ONLY
  when it is 'fish' (tts_engine / local_tts_model never do, privacy). Fish
  cannot be picked without a saved key; removing the key goes back to Sei
  voices; a failed Fish line is spoken by Sei's voices with the
  `fish-cloud-fallback` notice. Fish usage is on the user's own key.
- "On this device" carries its engine (Fast / Kokoro) as a small inline
  select, never a row of its own. Kokoro and SenseVoice download first.
- **Sei voices with the ChatGPT plan** is OFF (`SEI_VOICES_FOR_CHATGPT_ENABLED`
  false, review 261110): the proxy does not meter voice yet, and a ChatGPT-plan
  user never spends the Sei allowance, so it would be unlimited cloud speech at
  our cost. While off, `seiVoicesActive` is false for every config, so a saved
  `tts_engine: 'sei'` reads as the ElevenLabs engine and `resolveSpeakRoute`
  never returns the proxy route on the ChatGPT plan (pinned in
  `main/voice/elevenLabsKeyStore.test.ts`). Turn it on only together with proxy
  voice metering. When on, it is client-only (`tts_engine: 'sei'`,
  `seiVoicesActive` in `shared/ttsEngine.ts`): `resolveSpeakRoute` sends
  speech through the proxy's `/tts/speech` with the account JWT, which the
  proxy already accepts for any signed-in user. Voice metering on the proxy
  is off today; when it is on, speech draws from the same plan allowance
  as the Sei plan and a spent allowance answers 402. A refusal (no credits, rate limit, no session, failure) speaks
  the line on the device instead and posts the `sei-voices-fallback` notice
  (`seiVoicesFallbackReason`, paused for a while after an allowance or rate
  refusal). No proxy change was needed.
- "Free allowance" (flag on only) shows what is left of the existing plan allowance
  (the credits store, the same number the Sei tab shows).
- Top-up tiles and the voice plan card are behind `VOICE_PLAN_UI_ENABLED`
  (false). No billing products exist for them.
- **Voice Library voices on Sei cloud (261119).** In the voice picker a
  cloud user (not BYOK, not on-device voices: `libraryPasteShown`) pastes an
  ElevenLabs Voice Library link or voice id. Main
  (`main/voice/libraryVoices.ts`) calls the proxy's
  `/tts/library-voice/lookup|add|:id` routes with the JWT; the proxy checks
  the voice (standard rate, no live moderation, long notice period, not
  delisted, allowed category), adds it to Sei's ElevenLabs account and lets
  `/tts/speech` play it for everyone, metered like a pool voice. The pick is
  stored as `metadata.voiceLibrary` {name, gender} (`shared/voiceIds.ts`);
  `assignedVoiceId` honours it for adopters too (no owner check). When the
  proxy refuses it at synthesis (retired after long idle, or removed),
  `tts.ts` retries once with `libraryVoiceStandInId` (same gender pool voice),
  posts the `library-voice-unavailable` notice and skips the voice for 10
  minutes; the picker's current row says it is gone. Preview clips come only
  from the URL the proxy returned (`isAllowedPreviewUrl`). Rejections are
  reason codes with one line of copy each (`libraryReasonCopy`). Events,
  shape only: `library_voice_rejected` {reason, stage},
  `library_voice_add_attempted`, `library_voice_added` {already},
  `library_voice_unavailable_shown`, `library_voice_fallback`. Screens:
  `?dashshot=voicekey&part=picker` (+`&lib=rejected|removed`).

## Voice lines that would have been lost (261231, T876 / T877)

- **Broken connection** (`main/voice/voiceRetry.ts`, `VoiceRun`): Node's fetch
  never repeats a POST, so a connection closed or reset as a TTS / STT request
  is sent loses that one line. That is what a test server shows; that players'
  single lost lines had this cause is not proven (`net_cause` on
  `voice_tts_failed` is there to tell). It is sent once more, at once, on a connection
  of its own (`bot/net/systemProxy.js freshDispatcher`), only while the player
  has no audio of it. Never after an answer with a status, never when there is
  no network (DNS, refused, unreachable, connect timeout, TLS), and inside the
  same deadline. A line nobody waits for any more is not sent again: the
  renderer names each call line (`lineId`) and calls `voice:tts-cancel` when
  its queue slot is dropped. Main then rejects with `VOICE_INTERRUPTED` (no
  notice, no caption, no failure event). Read-aloud and Fish Audio do not send
  a `lineId`; Fish Audio has its own request code and no second try.
- **Own ElevenLabs key that cannot speak the companion's voice**
  (`main/voice/freePlanVoice.ts` `withStandInVoice`), only when the base route
  is that key (Sei cloud keeps its own fallbacks). Three reasons: `plan`
  (library voices are not open to a free account over the API), `retired` (one
  of ElevenLabs' 21 default voices, gone after 2026-12-31), `missing` (not in
  that account). The line is spoken with, in order: a retired voice's fixed
  replacement (`shared/retiredVoices.ts`, a copy of sei-proxy
  `src/tts/retiredVoices.ts`; library voices, so skipped once the key is known
  to be on a free plan); the voice that stood in before; the nearest voice the
  ACCOUNT lists that is not a library voice, at most three a line; an on-device
  voice that is already installed and speaks the line's language (never a
  download). Else the line fails and the notice says why.
  - Gender: same or neutral. A voice nobody labelled is left out when the
    companion's gender is known; a companion of unknown gender takes any.
  - A stand-in refused in any wording is dropped and the next one tried; only
    429, credits, an unpaid invoice (`VOICE_ELEVEN_PAYMENT`), a clear key
    problem, the line's own text, 5xx and the network keep their own error.
    `voiceVerdict` (tts.ts) decides, from `detail.code` / `status` / `message`
    of the JSON answer only (a 422 echoes the line, a firewall page is not
    ElevenLabs).
  - A voice is remembered as refused for an hour only when another voice spoke
    the same line. Otherwise for a minute, and after an answer that names
    neither voice nor account only from the second such line in a row.
  - The pick that spoke is kept per companion and key in
    `free-plan-voices.json` (profile folder, key fingerprint only).
    `metadata.voiceId` is never changed, and the saved voice is asked for again
    after an hour, a restart, or when the key is saved. A sample saves no pick.
  - The on-device line reaches the call as one WAV chunk of the stream, so the
    renderer sniffs the container on own-key calls (`ownKeyCall`,
    useVoiceStore).
  - The voice list is asked for twice when the connection drops, kept 10
    minutes, a failure 30 seconds. A key without `voices_read` gets
    `VOICE_ELEVEN_KEY_NO_VOICES` and its own notice.
  - Said once per companion, key and reason
    (`renderer/lib/voice/freePlanNotice.ts`).
- **Retired default voices elsewhere**: none is in the pool any more (Harry and
  Callum left it 261231), so nothing rolls or offers one; saved companions keep
  theirs (`LEGACY_VOICE_IDS`). On Sei cloud the app keeps sending the old id and
  the proxy swaps it: the replacements are not on the proxy's allowlist. Their
  sample is the replacement's bundled clip (`bundledSampleVoiceId`) or what a
  call would speak (`voicePreviewTts`, not cached on disk), and the voice picker
  says the voice is retired.

## Free on-device voice for key-less local setups (261221, T753)

A local setup (ChatGPT plan or My keys) with no ElevenLabs key and no
on-device pack had no voice at all: every call line failed with
`VOICE_NOT_CONFIGURED` and Read replies aloud said to set one up. Now the
language's Fast pack (`tts-en`, 78 MB; `tts-zh`, 30 MB for Chinese) downloads
from `dl.sei.gg` (R2 mirror, then the GitHub origin; nothing billed per user)
and the existing fallback in `main/voice/tts.ts` (`tryLocalFallbackClip`)
speaks with it. Sei's cloud voices are never used for these setups
(`SEI_VOICES_FOR_CHATGPT_ENABLED` stays false).

Only English and Chinese have a Fast voice. For any other spoken language
(the companion's, `companionLanguageFor`, when a call or read-aloud names her;
else the player's, `userChatLanguage`) nothing downloads and the engine is
not changed: status is `not_needed` / `unsupported_language`, the switch
modal says nothing, and the call (on her first unvoiced line) and read-aloud
show "[there's no free on-device voice for this language yet, add an
ElevenLabs key in Playtime]". A Fast pack already on disk keeps speaking as
before (tts.ts fallback) but is never made the default.

- Decision: `main/voice/deviceVoice.ts` (`deviceVoiceNeed`, pure, table in the
  doc comment; `createDeviceVoice` status / ensure, single-flight, 60 s retry
  hold after a failure). Contract: `shared/deviceVoice.ts`. IPC:
  `voice:device-voice-status {assumeLocal?, characterId?}`,
  `voice:device-voice-ensure {trigger, characterId?}`.
- A key-less user who never chose a voice source (`tts_engine` unset) gets
  `tts_engine: 'local'` plus `tts_engine_auto: true` (main-owned). Playtime's
  `applySwitch` reads the config again once ensure returns, so the Voice
  panel shows On this device; a screen opened earlier shows it on its next
  config read.
- `tts_engine_auto` marks the engine as main's default, not the player's. A
  saved ElevenLabs key (`voice:eleven-key-set` from Playtime, onboarding or
  the cloud tab's Advanced row; main only checks it is non-empty, there is no
  validation call) switches an auto-set 'local' to 'elevenlabs'
  (`engineAfterElevenKeySaved`). A renderer save that changes `tts_engine` or
  `local_tts_model` is the player's pick and clears the mark
  (`configStore.playerPickedVoice`), so that engine is never touched.
- Triggers: the switch (confirm modal line "A free on-device voice ({mb} MB)
  downloads too, so they can talk.", then `applySwitch` starts it), a call
  start (`useVoiceStore`, notice while it downloads; not-configured /
  pack-missing notices are held back meanwhile; lines show as text), Read
  replies aloud (toggle on, and a not-configured / pack-missing line).
  Renderer side: `lib/voice/deviceVoice.ts`.
- Failure lines follow main's error class (pushed failures read it back with
  `voice:device-voice-status`, kept 60 s): network / stall / http_* say check
  your connection, disk_full not enough disk space, disk_permission couldn't
  be saved to disk, the rest try again later. No pack-state push for 90 s
  (180 s after 100%, the unpack sends none) ends the renderer's wait as a
  `stall`: the downloading notice is replaced by the failure line. Main's
  download itself is not cancelled.
- The bzip2 decode is async per block (`speech/bzip2.ts` `bunzip2Async`), so
  a download mid-call no longer holds main's event loop (it held it for
  about 50 s for the English pack before).

## Analytics

All through `sei.track`; `main/analytics.ts` files them under the `credits` surface.

| Event | Props | When |
|---|---|---|
| `playtime_tab_viewed` | `tab`, `is_active_setup` | a tab is shown (once per tab and setup) |
| `playtime_backend_switch` | `from`, `to`, `result` (`ok` / `failed` / `cancelled`) | a switch finishes or the confirm is cancelled |
| `own_key_setup` | `step` (`opened` / `refused` / `anyway` / `left`), `reason` (refused: `rejected` / `region` / `no_credit` / `maybe_rejected` / `unreachable` / `model_refused`; anyway: the last four) | the My keys key setup (T822, T823). `anyway` = switched despite the check. `left` = Cancel, another tab or page; an app quit sends nothing, so "left without a key" = `opened` with no later `playtime_backend_switch {to: mykeys, result: ok}` |
| `no_key_back_to_sei` | `surface` (`chat` / `game`), `reason` (`OwnKeyReason`: `no_key` / `no_credit` / `refused` / `web_page` / `model` / `not_found` / `bad_request` / `rate_limited` / `timeout` / `server_error` / `ollama` / `region`, or since T891 `ollama_slow` / `ollama_unfinished` / `ollama_too_small`, a model that cannot keep up with a game; absent before T823, when it was always no key), `result` (`ok` / `failed`) | the way back was tapped after any own-key failure (T823). Out of: `surface_error` of the matching class and `summon_failed` |
| `chatgpt_usage_link_clicked` | | Manage usage on the ChatGPT tab |
| `chatgpt_plan_connected` | `renewal`, `enable_plan`, `plan_enabled`, `prior_failures` (0-5, this run), `retried_issued_client`, `via` (`account_link` / `plain`) | main: a plan connect (`chatgpt:sign-in`) succeeded |
| `chatgpt_plan_sign_in_failed` | `reason`, `detail` (shape-only code), `failure_class` (`signInFailureClass`), `grant_hint` / `first_grant_hint` (`grantHintOf` class of the token error's description, or `none`), same funnel props | main: a plan connect failed (not on cancel). Success rate = connected / (connected + failed) |
| `chatgpt_account_login_failed` | `flow` (`login` / `link`), then the same failure props (`signInFailureProps`) | main: the browser step of "Continue with ChatGPT" as a Sei login, or Settings Link, failed (not on cancel or a nonce failure) |
| `voice_trial_state` | `state` (`shown` + `left_pct`; `used_up` / `fallback` + `reason`) | the free Sei-voices meter is shown; a call falls back to device voices (both only with the flag on) |
| `spend_alert_toggled` | `enabled`, `limit_usd` | the alert toggle or amount changes |
| `spend_alert_fired` | `limit_usd`, `provider_kind` | main fires the monthly alert |
| `playtime_voice_advanced_opened` | `provider` | the Sei tab's Voice > Advanced line is opened |
| `playtime_cloud_voice_provider_switched` | `to` (`sei` / `fish`), `via` (`choice` / `key_removed`) | the cloud voice provider changes |
| `playtime_cloud_voice_provider_blocked` | `reason` (`no_key`) | Fish Audio picked with no key saved |
| `fish_key_saved` / `fish_key_removed` | `surface` (`cloud` / `mykeys`), `replaced` | the Fish Audio key row |
| `voice_fish_cloud_spoke` | `stage` (`clip` / `stream`) | main: first cloud line Fish spoke this run |
| `voice_fish_cloud_failed` | `reason` (FishFailureReason), `stage` | main: a cloud Fish line fell back to Sei voices (once per class per run) |
| `device_voice_setup` | `stage` (`offered` / `started` / `completed` / `failed` / `stalled`: renderer, no push for 90 s), `trigger` (`switch` / `call` / `read_aloud`), `pack`, `size_mb`, `ms` (completed / failed), `error_class` (failed: `http_4xx` / `http_5xx` / `size_mismatch` / `corrupt` / `disk_full` / `disk_permission` / `stall` / `network` / `other`), `attempt` (this run), `via` (offered only) | the free on-device voice (renderer: offered in the switch confirm; main: the rest) |
| `voice_retry` | `surface` (`tts` / `stt`), `provider`, `phase` (`request` / `body`: where the connection broke), `cause` (`reset` / `closed`), `outcome` (`saved` / `failed` / `interrupted` / `skipped`) | main: a voice request's connection broke; `saved` = the second try brought the line, `skipped` = the player had cut the line off already, so it was not sent again. Throttled per combination, 1 min (`repeat_count`) |
| `voice_tts_failed` (added props) | `net_cause` (class `network`: `reset` / `closed` / `dns` / `refused` / `unreachable` / `connect_timeout` / `read_timeout` / `tls` / `other`), `http_status`, `upstream_code` (ElevenLabs' error code token) | main: a line failed (`main/voice/ttsFailure.ts`) |
| `voice_free_plan_stand_in` | `reason` (`plan` / `retired` / `missing`), `result` (`replacement`; `picked` + `category`, `same_gender`, `language_match`; `no_voices` / `no_match` / `list_failed` / `denied` / `all_refused`, the on-device voice or a notice follows), `http_status` / `upstream_code` of the refusal on the line that met it | main: the player's own ElevenLabs key cannot speak the companion's voice |
| `voice_call_ended` (added props) | `voice_route` (`device` / `elevenlabs` / `fish` / `sei_cloud` / `none`: what voiced the most lines; a line counts when main synthesized it, not when it played), `voice_lines`, `voice_lines_failed`, `voice_fail_class` | main: which voice spoke the call (`main/voice/callVoiceRoute.ts`) |
| `chatgpt_plan_paused` | `kind` (`usage_limit` / `auth_rejected` / `request_rejected` / `not_eligible` / `forbidden`), `api_code` (OpenAI's error code token or null), `http_status`, `phase`, `replies_today`, `replies_week` (local ledger) | main: plan use paused or latched a block (once per transition, `chatgptPlan/session.ts` onPause) |
| `chatgpt_plan_dialog` | `dialog` (`usage_limit` / `sign_in_again` / `request_rejected`), `action` (`shown` / `try_again` / `manage_usage` / `sign_in` / `sign_in_result` / `cancel` / `closed`), `result` (sign_in_result: `ok` or the failure reason) | `ChatgptPlanHost` dialogs |
| `app_quit` (added prop) | `reason`: `window_closed`, `update_ready_window_closed`, `update`, `system_shutdown`, `os_logoff`, `factory_reset`, `permissions_restart`, `onboarding_close`, `desktop_room_closed`, else `user_quit` | main `captureAppQuit`, reason from `main/quitReason.ts` (first noted wins) |

## Checks

- Screenshots: `?dashshot=playtime` (`components/DevPlaytimeShot.tsx`) with
  `&setup=sei|chatgpt|mykeys`, `&tab=`, `&gpt=` (ChatGPT state), `&voice=`,
  `&engine=`, `&key=`, `&alert=`, `&banner=1`, `&signedout=1`,
  `&part=settings`, `&lang=`, `&nokey=1` (no key saved), `&refuse=rejected|no_credit|unreachable|region`
  (what the key check says). The no-key failure: `?dashshot=screen&screen=chat&backend=local&nokey=1`
  and `?dashshot=mclaunch|dstlaunch|stardewlaunch&nokey=1`. All are shots in
  `scripts/playtime-shots.mjs` (`mykeys-setup*`, `nokey-*`).
- Tests: `shared/llmUsage.test.ts`, `main/usage/llmUsageLedger.test.ts`,
  `screens/PlaytimeScreen.ownKey.test.tsx` (the real switch handlers, no DOM:
  `lib/flatRender.testutil.ts`), `components/BackToSeiOffer.test.tsx`,
  `lib/playtimeTabs.test.ts`, `lib/playtimeDeepLinks.test.ts`, and the
  moved contracts in `screens/SettingsScreen.test.tsx`.
