import Anthropic from '@anthropic-ai/sdk'
import { logHaikuQuery, logHaikuResponse, logHaikuError } from './log.js'
import { applyAnthropicModelDefaults } from './llm/anthropicModelDefaults.js'
import { applyPickedModelRules } from './llm/pickedAnthropicModel.js'
import { applyPromptBudget, describeBudgetReport } from './llm/promptBudget.js'
import { promptVariant } from './promptVariant.js'

/**
 * Per-call URL path for the proxy's explicit-vision route (15-02, VIS-07/D-09).
 * Passed as `call({ ..., path: VISION_MESSAGES_PATH })` for EXACTLY the one LLM
 * turn that follows an explicit `visualize`, and ONLY in cloud-proxy mode — the
 * SDK joins this onto the proxy baseURL (api.sei.gg, no path component).
 * 260705: the proxy's vision_hourly cap was REMOVED (explicit renders are
 * metered by the credit ledger like any turn); the route survives purely so
 * vision traffic stays separately observable server-side. Single-sourced here
 * so the orchestrator imports the literal from ONE place (no string drift).
 * BYOK/local providers never set it (D-11).
 */
export const VISION_MESSAGES_PATH = '/vision/v1/messages'

/**
 * 260502-h6i: Stamp `cache_control: {type:'ephemeral'}` on the LAST tool entry
 * so Anthropic's prompt-cache boundary lands at the end of the tools array.
 * Marking only the last system block leaves `tools` outside the cached prefix
 * (cache_read stays at 0). Exported for the verify harness.
 */
export function stampLastToolCacheControl(tools) {
  if (!tools?.length) return undefined
  return tools.map((t, i) => i === tools.length - 1
    ? { ...t, cache_control: { type: 'ephemeral' } }
    : t)
}

/**
 * 260730: moving cache breakpoint for the loop conversation. Without it, every
 * iteration re-bills the ENTIRE accumulated thread at full input price — the
 * one quadratic cost in a long action chain (measured live: the uncached share
 * of a call grew 1.2k → 13k tokens across a 9-minute session while the cached
 * prefix stayed flat).
 *
 * The marker goes on the last block of the last ASSISTANT turn, never the last
 * message: the final user turn is volatile (buildAnthropicPayload strips its
 * snapshot block the moment it stops being last — D-43 — so its bytes change
 * on the next call), while everything up to and including the last assistant
 * turn is already in final form and re-sent verbatim. Each call therefore
 * cache-reads the whole prior thread and pays full price only for the newest
 * turn-and-a-half. Thinking blocks are skipped as a stamp target (cache_control
 * is not accepted there); with tool calls present the last block is a tool_use
 * anyway. Known cache-buster: demoteOlderImages rewrites an old frame block in
 * place when a new one arrives, costing one full re-bill — rare and accepted.
 *
 * Returns the ORIGINAL array untouched when there is no assistant turn to
 * stamp (the fresh-loop seed call); callers use that to fall back to the tools
 * marker so the 4-breakpoint budget is never exceeded. Never mutates input.
 */
export function stampThreadCacheControl(messages) {
  if (!Array.isArray(messages)) return messages
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m?.role !== 'assistant' || !Array.isArray(m.content)) continue
    for (let j = m.content.length - 1; j >= 0; j--) {
      const b = m.content[j]
      if (!b || b.type === 'thinking' || b.type === 'redacted_thinking') continue
      const content = m.content.slice()
      content[j] = { ...b, cache_control: { type: 'ephemeral' } }
      const out = messages.slice()
      out[i] = { ...m, content }
      return out
    }
    return messages
  }
  return messages
}

// Anthropic refuses a request with more cache markers than this.
const MAX_CACHE_MARKERS = 4

/**
 * 261227: a continuation call can carry five markers: the system tail, the
 * seed's two, the thread marker above and the one loop.js puts right before
 * the last turn's snapshot, and a sixth when the history changed further up
 * (loop.js markBeforeChange). The seed's give way, the first one first: a
 * marker further on covers everything before it.
 * Returns the messages (a new array only when a marker had to go).
 *
 * The system tail's marker always stays: the cloud proxy leaves the system
 * prompt and the tools out of a player's per-minute limit only while one of
 * them carries a marker. Without it every call counted both in full, and a
 * busy session ran into the limit.
 */
export function fitCacheMarkers(systemBlocks, messages) {
  if (!Array.isArray(messages)) return messages
  const marked = (blocks) => (Array.isArray(blocks) ? blocks.filter((b) => b?.cache_control).length : 0)
  const over = marked(systemBlocks) + messages.reduce((n, m) => n + marked(m?.content), 0) - MAX_CACHE_MARKERS
  if (over <= 0) return messages
  const seed = messages[0]
  const at = (seed?.content ?? []).flatMap((b, i) => (b?.cache_control ? [i] : []))
  const drop = new Set(at.slice(0, over))
  const content = seed.content.map((b, i) => {
    if (!drop.has(i)) return b
    const { cache_control: _omit, ...rest } = b
    return rest
  })
  return [{ ...seed, content }, ...messages.slice(1)]
}

/**
 * Build SDK constructor options. When `config.anthropic.cloudMode` is set, the
 * client is configured to route through the Sei Fly.io proxy with the user's
 * Supabase JWT as a Bearer token. Otherwise the legacy BYOK path (apiKey) is
 * preserved verbatim (D-57).
 *
 * SDK semantics verified against node_modules/@anthropic-ai/sdk/client.js
 * v0.91.1 (13-15 CHECKER warning #1 + #2):
 *   - `authToken` is stored on `this.authToken` at construction (line 78) and
 *     read PER REQUEST by `bearerAuth()` (lines 129-134). So live rotation
 *     works by mutating `sdk.authToken = newJwt` — no SDK re-init needed.
 *   - `process.env.ANTHROPIC_AUTH_TOKEN` is read ONCE at construction
 *     (`readEnv` on line 50). A per-call env read does NOT propagate to the
 *     SDK after construction. We therefore expose `setAuthToken()` for the
 *     rotation pump (13-14) to push new JWTs into the live SDK instance.
 *   - `authHeaders()` concatenates BOTH `apiKey`-based `X-Api-Key` AND
 *     `authToken`-based `Authorization: Bearer` headers if both are set
 *     (lines 120-134). Passing a dummy `apiKey: 'unused'` would leak
 *     `X-Api-Key: unused` upstream. We pass `apiKey: null` instead — line 77
 *     coerces non-string to null, and `apiKeyAuth()` returns undefined when
 *     `this.apiKey == null` (line 124), so NO X-Api-Key header is emitted.
 */
function buildSdkOptions(config) {
  // 260610: SDK auto-retries are OFF — `call()` owns retrying. The SDK's
  // retry loop honors a server `Retry-After` header by `await sleep(...)`
  // with NO abort-signal wiring and NO cap in v0.91.1 ("If the API asks us
  // to wait a certain amount of time, just do what it says"). The Sei proxy's
  // rate-limit gate sends `Retry-After: <seconds-to-window-reset>` (up to
  // 60); one such 429 parked a messages.create() in a 30s un-abortable sleep
  // that ignored BOTH the 20s deadline controller and the player-chat
  // preempt abort — the bot read as frozen for 30s (260609 incident).
  // call() re-implements the single rescue retry with a short, ABORTABLE
  // sleep under the same deadline controller.
  const maxRetries = 0
  if (config.anthropic.cloudMode) {
    return {
      baseURL: config.anthropic.cloudMode.baseURL,
      authToken: config.anthropic.cloudMode.authToken,
      apiKey: null,
      maxRetries,
    }
  }
  return { apiKey: config.anthropic.api_key, maxRetries }
}

// ── Retry policy for call()'s own (SDK-independent) retry ─────────────────
// Up to two rescue retries, only when the failure is transient and there is
// enough budget left for the next attempt to plausibly finish. Transient
// failures (5xx / 429 / connection blips) are origin-wide — the vision path
// and plain /v1/messages share the same proxy origin, so the policy is shared
// too. Extra attempts trade remaining budget, not worst-case latency: the
// deadline controller stays the authoritative wall-clock cap, and every sleep
// is abortable, so a player-chat preempt still cuts through instantly. A
// dropped turn (silent bot, discarded frame) costs more UX than retrying
// inside the budget we were going to spend anyway.
const MAX_RESCUE_RETRIES = 2
const RETRY_MIN_REMAINING_MS = 2_500
// 261227 (T820): past its time limit a streamed answer may go on while its
// events come at most this far apart, and up to this many times the limit.
const SLOW_GAP_MS = 6_000
const SLOW_TOTAL_FACTOR = 2
// Default sleep before rescue attempt N (when the server sends no
// Retry-After): 500ms catches a connection blip / single dropped response;
// 1.5s rides out a short origin restart (a Fly machine cycles in ~1-2s).
const RETRY_SLEEP_DEFAULTS_MS = [500, 1_500]
// Sleep ceiling: server Retry-After is honored but never beyond this — a
// denied early retry is a cheap rejection, a long sleep is a frozen bot.
const RETRY_SLEEP_CAP_MS = 2_000

// 261224 (T789 review): an SSE `event: error` sent after the 200 response
// started reaches call() as an APIError with no HTTP status; its type says
// what the status would have been. Mapped onto `status` so the retry rules
// (and the caller's status handling) treat it like the same error sent as
// an HTTP response.
const STREAM_ERROR_STATUS = {
  overloaded_error: 529,
  api_error: 500,
  rate_limit_error: 429,
  timeout_error: 504,
}

/**
 * Normalize an error thrown while READING an SSE stream (not while opening
 * it): a mid-stream `event: error` gets the status its type stands for, and a
 * dropped connection (undici `TypeError: terminated`, `fetch failed`, ...)
 * becomes an APIConnectionError, so isRetryableError applies the same rules
 * as to the same failure on a plain request.
 */
function normalizeStreamReadError(err) {
  if (err && err.status === undefined) {
    const t = err.error?.error?.type ?? err.type
    if (typeof t === 'string' && STREAM_ERROR_STATUS[t]) {
      try { err.status = STREAM_ERROR_STATUS[t] } catch {}
      return err
    }
    if (err instanceof TypeError || err.name === 'TypeError') {
      const e = new Error(`stream read failed: ${err.message ?? String(err)}`, { cause: err })
      e.name = 'APIConnectionError'
      return e
    }
  }
  return err
}

function isRetryableError(err) {
  const s = err?.status
  if (s === 429 || s === 408 || (typeof s === 'number' && s >= 500)) return true
  // Connection-level failure (no HTTP status): APIConnectionError family.
  if (s === undefined && (err?.name === 'APIConnectionError' || err?.name === 'APIConnectionTimeoutError')) return true
  return false
}

/** Server-suggested retry delay in ms from an SDK APIError, or null. */
function retryAfterMsFrom(err) {
  try {
    const v = err?.headers?.get?.('retry-after')
    if (!v) return null
    const n = Number(v)
    return Number.isFinite(n) && n >= 0 ? n * 1000 : null
  } catch { return null }
}

/** setTimeout that resolves early (without throwing) when `signal` aborts. */
function abortableSleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
  })
}

/**
 * @param {{anthropic:{api_key?:string,model:string,timeout_ms:number,cloudMode?:{baseURL:string,authToken:string}}}} config
 */
export function createAnthropicClient(config) {
  // `let` (not `const`): setBackend() rebuilds this instance on a live
  // cloud↔local switch (WR-05 follow-up). `call` reads `sdk` per invocation
  // through the closure, so a reassignment here is picked up by the next
  // outbound request without re-summoning the bot.
  let sdk = new Anthropic(buildSdkOptions(config))
  const model = config.anthropic.model
  const defaultTimeoutMs = config.anthropic.timeout_ms

  /**
   * Make a Messages API call.
   * @param {object} req
   * @param {{type:'text',text:string,cache_control?:{type:'ephemeral'}}[]} req.systemBlocks  // last block carries cache_control (D-17/D-18)
   * @param {{name:string,description:string,input_schema:object}[]} req.tools
   * @param {{role:'user'|'assistant',content:string|Array<any>}[]} req.messages — content may be a `ContentBlockParam[]` (text blocks, tool_use, tool_result). The SDK union accepts both `string` and block-array shapes; Loop.buildAnthropicPayload() emits the block-array form.
   * @param {AbortSignal} [req.signal]
   * @param {number} [req.timeoutMs]
   * @param {number} [req.slowLimitMs]  the most time a streamed answer that is still coming in may take (default: twice timeoutMs)
   * @param {number} [req.maxRetries]  rescue retries after a transient failure (default MAX_RESCUE_RETRIES)
   * @param {number} [req.maxTokens]
   * @param {Array<{role:string, content:Array<{type:string, name?:string, text?:string}>}>} [req.namedUserBlocks] Canonical pre-strip messages array carrying `name` fields on text blocks; used by log.js for cache-prefix hash elision. Logger-only; not sent to API.
   * @param {string} [req.path] Per-call SDK request path override. Used ONLY by the post-explicit-`visualize` turn to hit the proxy `/vision/v1/messages` vision-cap gate (15-02, VIS-07/D-09), and ONLY in cloud-proxy mode (BYOK/local providers never set it — D-11). When undefined the SDK uses its built-in `/v1/messages`.
   * @param {string} [req.model] Per-call model override (260703). Used by the MEMORY.md compactor to run on the latest Sonnet while the main loop stays on the configured (Haiku) model. When undefined the client's configured model is used.
   * @param {(text: string, toolUseId: string, info: {input: object, prior: Array<object>}) => (boolean|void)} [req.onSay] Early say (260724 voice calls; every game turn since 261224, T789): when set, the request is made with SSE streaming and this fires the moment the FIRST `say` tool_use block's input JSON completes — typically seconds before the full turn finishes — so the caller can start TTS while the rest of the turn (remaining scratchpad, world-action calls) is still generating. Fires at most once per call(), for the first say block; `info.prior` is the content blocks that streamed before it. Returning `false` declines the line (not recorded as spoken, never replayed). The resolved response is byte-identical in shape to the non-streaming path. 260725: an error after it fired is no longer terminal — the retry REPLAYS the spoken line instead of speaking a new one (see below), so the tool calls bundled after the say() are recovered.
   * @param {{id:string,text:string}} [req.spokenSay] A say() line the caller ALREADY delivered to the player in an earlier attempt of this same turn (the orchestrator's timeout retry). Suppresses `onSay` for this call and collapses every say block in the response down to this one — same tool_use id, same text the player heard — so the caller's early-say bookkeeping still pairs up and the bot never repeats itself. call() sets this for itself on its own rescue retries.
   * @returns {Promise<{toolUses:Array<{id:string,name:string,input:any}>, text:string, usage:object, stopReason:string}>}
   */
  async function call({ systemBlocks, tools, messages, signal, timeoutMs, maxTokens = 1024, namedUserBlocks, thinking, path, model: modelOverride, onSay, spokenSay, slowLimitMs = Infinity, maxRetries = MAX_RESCUE_RETRIES }) {
    logHaikuQuery({ messages, tools, systemBlocks, namedUserBlocks })
    // Breakpoint budget is 4 (Anthropic hard limit): the system tail carries
    // one and the seed turn two (cuboid grammar + heartbeat). The fourth is
    // the moving thread marker on continuation calls (260730); a seed-only
    // call has no assistant turn to stamp, so it keeps the fourth on the last
    // tool entry as before (260502-h6i). Tools render before system in the
    // cache prefix, so the system marker covers them on continuation calls —
    // dropping their own marker there loses only the fallback for a
    // mid-session system-prefix change (mode switch), which aborts the loop
    // anyway. 261227: a turn with a snapshot brings one more (loop.js); then
    // one of the seed's goes (fitCacheMarkers).
    // 261013: prompt-size guard (llm/promptBudget.js). Logs a request over
    // Haiku 5.5's 100k long-prompt price tier (sent untouched), and only past
    // 90% of the model's hard context limit drops the oldest whole turns so
    // the call does not 400. messages[0] is the seed turn and is pinned. Runs
    // BEFORE the thread stamp so the marker lands on a turn that is sent.
    const sizeReq = { model: modelOverride ?? model, system: systemBlocks, tools, messages }
    const budget = applyPromptBudget(sizeReq, { pinFirst: 1 })
    if (budget) console.warn(describeBudgetReport(budget, 'bot'))
    const sent = sizeReq.messages
    const _messages = fitCacheMarkers(systemBlocks, stampThreadCacheControl(sent))
    const _tools = sent.some((m) => m?.role === 'assistant') ? tools : stampLastToolCacheControl(tools)
    // Extended thinking: when enabled, the model emits private `thinking`
    // blocks BEFORE any text/tool_use. They are never relayed to chat but
    // MUST be preserved in conversation history when the same assistant turn
    // also produced a tool_use (Anthropic 400s otherwise). Caller gets the
    // raw content array so it can round-trip thinking blocks intact.
    // Budget is the smallest allowed (1024) by default — keeps latency low
    // while still giving the model a structured scratchpad to separate
    // private reasoning from in-character speech.
    const req = {
      model: modelOverride ?? model,
      max_tokens: maxTokens,
      system: systemBlocks,
      tools: _tools,
      messages: _messages,
    }
    if (thinking) req.thinking = thinking
    // 261008: Haiku 5 thinks by default and rejects a fixed thinking budget,
    // sampling params and prefill. This is the one request builder for every
    // bot-process call (game brains, in-game voice, the compactor), so the
    // rules are applied here (see anthropicModelDefaults.js).
    // An own key runs the model picked in Playtime, which has rules of its own.
    if (!config.anthropic.cloudMode && !modelOverride) applyPickedModelRules(req)
    else applyAnthropicModelDefaults(req)

    // 260607: bound the TOTAL wall-clock of this call across the SDK's internal
    // retries. The SDK `timeout` is PER-ATTEMPT, so maxRetries×timeout (+backoff)
    // is the true ceiling — that is the mechanism behind the 30-60s freezes.
    // A single controller aborts the request on EITHER the caller's signal (FSM
    // preempt) OR a wall-clock budget, whichever fires first, so the in-flight
    // request is actually cancelled (not left running to burn a proxy
    // reservation) and the player-visible stall is hard-capped at `budgetMs`.
    const budgetMs = timeoutMs ?? defaultTimeoutMs
    const ctrl = new AbortController()
    let timedOut = false
    const onExternalAbort = () => { try { ctrl.abort(signal.reason) } catch { ctrl.abort() } }
    if (signal) {
      if (signal.aborted) onExternalAbort()
      else signal.addEventListener('abort', onExternalAbort, { once: true })
    }
    // 261227 (T820): slow is not stuck. A streamed answer that is still coming
    // in at the limit may finish: cutting it and starting over at the same
    // limit gave a 13 s model no answer at all. It goes on while events keep
    // arriving (SLOW_GAP_MS), up to twice the limit in all, which is what the
    // cut and its one retry took before. A call that has sent nothing, or went
    // quiet, is cut at the limit as before. Pings do not count: they come on a
    // stalled answer too.
    let lastEventAt = null
    const onDeadline = () => {
      const now = Date.now()
      const until = lastEventAt === null ? 0 : Math.min(lastEventAt + SLOW_GAP_MS, startedAt + Math.min(budgetMs * SLOW_TOTAL_FACTOR, slowLimitMs))
      if (until > now) { deadline = setTimeout(onDeadline, until - now); return }
      timedOut = true
      ctrl.abort()
    }
    const startedAt = Date.now()
    let deadline = setTimeout(onDeadline, budgetMs)

    // 260724: the say() line handed to onSay is already in the player's ear.
    // 260725: rather than making every later failure terminal (which dropped
    // the come()/remember() calls the model bundled AFTER the say — the player
    // heard "sure, coming!" and the bot never moved), the block is kept here
    // and REPLAYED onto any retried attempt: onSay never fires twice, and the
    // retry's own say blocks are collapsed into this one, so the turn's tool
    // calls are recovered without the bot speaking a second, different line.
    let spokenSayBlock = spokenSay
      ? { type: 'tool_use', id: spokenSay.id, name: 'say', input: { text: spokenSay.text ?? '' } }
      : null
    let sayFired = spokenSayBlock !== null
    // 261224 (T789): onSay gets the say block's full input and the blocks
    // that streamed before it, and may DECLINE the line by returning `false`
    // (the caller sends it after the response instead, as without onSay).
    // A declined line is not recorded as spoken, so a retry does not replay
    // it. Still offered at most once per call: only the first say block.
    const fireSayOnce = (block, prior) => {
      if (sayFired || typeof onSay !== 'function') return
      sayFired = true
      const spoken = { type: 'tool_use', id: block.id, name: 'say', input: block.input ?? {} }
      let took = true
      try {
        took = onSay(block.input?.text ?? '', block.id, { input: spoken.input, prior }) !== false
      } catch { /* caller's problem, not the turn's; it may have spoken */ }
      if (took) spokenSayBlock = spoken
    }

    /**
     * Collapse a REPLAYED attempt's say blocks down to the one line the player
     * already heard: the first say block becomes `spoken` (same id, so the
     * caller's early-say record still matches and its tool_result bookkeeping
     * is unchanged), any further say blocks are dropped, and everything else —
     * the tool calls this retry existed to recover — passes through untouched.
     * If the retry produced no say at all the spoken block is appended (never
     * prepended — a `thinking` block must stay first), so the assistant turn
     * always carries exactly one record of what was said.
     */
    function replaySpokenSay(content, spoken) {
      const out = []
      let placed = false
      for (const b of content) {
        if (b.type === 'tool_use' && b.name === 'say') {
          if (!placed) { out.push(spoken); placed = true }
          continue
        }
        out.push(b)
      }
      if (!placed) out.push(spoken)
      return out
    }

    /**
     * Streaming attempt (260724 voice-call turns; every game turn with onSay
     * since 261224, T789). Accumulates the SSE
     * events back into the exact `messages.create` response shape the rest of
     * call() consumes, and fires `fireSayOnce` at the first say-block close.
     * Thinking/signature deltas are accumulated so history round-trips intact
     * if extended thinking is ever enabled on a voice turn.
     */
    async function streamOnce(reqOpts) {
      lastEventAt = null // an attempt that failed says nothing about this one
      const stream = await sdk.messages.create({ ...req, stream: true }, reqOpts)
      const content = []
      let usage = {}
      let stopReason = null
      let cur = null
      let curJson = ''
      let gotStop = false
      // True while waiting on the stream (as opposed to handling an event),
      // so only errors from the stream itself are treated as stream errors.
      let reading = true
      try {
      for await (const ev of stream) {
        reading = false
        if (ev.type !== 'ping') lastEventAt = Date.now()
        if (ev.type === 'message_start') {
          usage = { ...(ev.message?.usage ?? {}) }
        } else if (ev.type === 'content_block_start') {
          cur = { ...ev.content_block }
          curJson = ''
        } else if (ev.type === 'content_block_delta' && cur) {
          if (ev.delta.type === 'text_delta') cur.text = (cur.text ?? '') + ev.delta.text
          else if (ev.delta.type === 'input_json_delta') curJson += ev.delta.partial_json
          else if (ev.delta.type === 'thinking_delta') cur.thinking = (cur.thinking ?? '') + ev.delta.thinking
          else if (ev.delta.type === 'signature_delta') cur.signature = ev.delta.signature
        } else if (ev.type === 'content_block_stop' && cur) {
          // A native web_search call streams as `server_tool_use` with the
          // same input_json_delta shape as a tool_use; both need the parse or
          // the block lands in history with no `input` (260917).
          if (cur.type === 'tool_use' || cur.type === 'server_tool_use') {
            if (curJson) { try { cur.input = JSON.parse(curJson) } catch { cur.input = cur.input ?? {} } }
            else cur.input = cur.input ?? {}
            if (cur.type === 'tool_use' && cur.name === 'say') fireSayOnce(cur, content.slice())
          }
          content.push(cur)
          cur = null
        } else if (ev.type === 'message_delta') {
          stopReason = ev.delta?.stop_reason ?? stopReason
          if (ev.usage) usage = { ...usage, ...ev.usage }
        } else if (ev.type === 'message_stop') {
          gotStop = true
        }
        reading = true
      }
      } catch (err) {
        throw reading ? normalizeStreamReadError(err) : err
      }
      // 261224 (T789 review): the SDK (core/streaming.js) ENDS the event loop
      // quietly when the request is aborted after the first bytes; it does
      // not throw. Returning the partial blocks resolved the call with
      // stopReason null: a timeout or a player preempt after the early say
      // left "coming!" said and the goTo after it dropped, with no retry and
      // no preempt fold. Throw what the plain request throws instead, so the
      // timedOut / preempt branches below run as they do there.
      if (ctrl.signal.aborted) {
        const e = new Error('stream aborted')
        e.name = 'AbortError'
        throw e
      }
      // A stream that ends without message_stop (connection closed by the
      // proxy or upstream with no error event) is a dropped connection, not
      // a finished turn: retried by the same rules, never a partial turn.
      if (!gotStop) {
        const e = new Error('stream ended before message_stop')
        e.name = 'APIConnectionError'
        throw e
      }
      return { content, usage, stop_reason: stopReason }
    }

    try {
      // Attempt loop: an optional 404 vision-path reroute plus up to
      // MAX_RESCUE_RETRIES transient-failure retries, ALL under the SAME
      // deadline controller. SDK auto-retry is disabled (buildSdkOptions)
      // because its Retry-After sleep is un-abortable and uncapped — the
      // mechanism behind the 30s frozen-bot incident (260609). Our rescue
      // sleeps are short, capped, and abort with the controller.
      let rescueRetries = 0
      while (true) {
        // Captured BEFORE the attempt: non-null only when a say() was already
        // spoken (by an earlier attempt here, or by a previous call() for this
        // same turn via `spokenSay`), which is exactly when the response needs
        // the replay collapse.
        const replaySay = spokenSayBlock
        try {
          // Per-attempt timeout sits just above the REMAINING budget so the
          // deadline controller is always the authoritative cap.
          const remainingMs = budgetMs - (Date.now() - startedAt)
          // VIS-07/D-09: a per-call `path` (set only on the post-visualize turn
          // in cloud mode) routes this single request to the proxy's vision
          // route (observability only since 260705 — no hourly cap); undefined
          // keeps the SDK default `/v1/messages`.
          const reqOpts = { signal: ctrl.signal, timeout: Math.max(1_000, remainingMs + 2_000), ...(path ? { path } : {}) }
          // 260724: onSay callers get the streaming attempt (early say emit);
          // everyone else keeps the plain create. Both resolve the same shape.
          const resp = typeof onSay === 'function' ? await streamOnce(reqOpts) : await sdk.messages.create(req, reqOpts)
          const elapsedMs = Date.now() - startedAt
          const rawContent = resp.content ?? []
          const content = replaySay ? replaySpokenSay(rawContent, replaySay) : rawContent
          const toolUses = content
            .filter(b => b.type === 'tool_use')
            .map(b => ({ id: b.id, name: b.name, input: b.input }))
          const text = content
            .filter(b => b.type === 'text')
            .map(b => b.text)
            .join('')
          logHaikuResponse({ text, toolUses, usage: resp.usage, stopReason: resp.stop_reason, elapsedMs })
          return { toolUses, text, content, usage: resp.usage, stopReason: resp.stop_reason }
        } catch (err) {
          const elapsedMs = Date.now() - startedAt
          // Budget exhaustion: normalize to an AbortError so runIterations
          // treats it as a clean dropped-turn (loop + any in-flight
          // long-runner stay intact), not a hard error — and surface it
          // (previously a slow call was invisible: a [haiku?] with no
          // [haiku!]).
          if (timedOut) {
            logHaikuError({ elapsedMs, name: 'TimeoutError', message: `exceeded ${budgetMs}ms call budget${lastEventAt === null ? '' : ' (answer had started)'}` })
            const e = new Error(`anthropic call exceeded ${budgetMs}ms budget`)
            e.name = 'AbortError'
            e.isTimeout = true
            throw e
          }
          // External preempt (player chat / attack) is expected, not a
          // failure — bail out immediately, never retry across it.
          if (signal?.aborted || ctrl.signal.aborted) {
            logHaikuError({ elapsedMs, name: 'AbortError', message: 'aborted (preempt)', status: err?.status })
            throw err
          }
          // Vision-path fallback: a 404 on the per-call `path` override means
          // the deployed proxy doesn't expose /vision/v1/messages (route added
          // client-side ahead of the proxy rollout). Strip the override and
          // re-hit the default /v1/messages instead of dropping the turn — the
          // vision route is a proxy-side observability split, not worth a dead reply
          // after a successful render. Cannot loop: `path` is cleared before
          // the continue, so this branch fires at most once per call. It is a
          // REROUTE, not a retry — it deliberately does not touch
          // rescueRetries, so the fallback request keeps its full transient-
          // failure allowance (a 502 right after the 404 detour killed a
          // rendered frame on 260610).
          if (path && err?.status === 404) {
            logHaikuError({ elapsedMs, name: 'NotFoundError', message: `404 on ${path} — falling back to /v1/messages`, status: 404 })
            path = undefined
            continue
          }
          // 260725: an error after the early say() emit is NOT terminal any
          // more. It used to be (a retry could speak a second, different
          // line), but that dropped every tool call the model bundled after
          // the say — the player heard "sure, coming!" and the bot never
          // moved, with no retry anywhere. The retry now rides the normal
          // rescue path below with `spokenSayBlock` set, which suppresses a
          // second onSay and replays the spoken line into the response.
          // Rescue retries for transient failures (429 / 5xx / connection
          // blip), only with enough budget left to plausibly finish. Sleep
          // honors the server's Retry-After but hard-caps it: a denied early
          // retry is a cheap rejection; a long obedient sleep is a dead bot.
          const remainingMs = budgetMs - (Date.now() - startedAt)
          if (rescueRetries < maxRetries && isRetryableError(err) && remainingMs > RETRY_MIN_REMAINING_MS) {
            const sleepMs = Math.max(100, Math.min(
              retryAfterMsFrom(err) ?? RETRY_SLEEP_DEFAULTS_MS[rescueRetries],
              RETRY_SLEEP_CAP_MS,
              remainingMs - RETRY_MIN_REMAINING_MS + 1_000,
            ))
            rescueRetries++
            logHaikuError({
              elapsedMs,
              name: err?.name ?? 'Error',
              message: `${err?.message ?? String(err)} — retry ${rescueRetries}/${maxRetries} in ${sleepMs}ms`,
              status: err?.status,
            })
            await abortableSleep(sleepMs, ctrl.signal)
            if (!ctrl.signal.aborted) continue
            // Aborted mid-sleep: loop once more; the create() call rejects
            // instantly on the aborted signal and routes through the
            // timedOut / preempt branches above with correct attribution.
            continue
          }
          // Terminal: 402 (depleted ledger), 4xx, exhausted retry — caller
          // handles by status.
          logHaikuError({
            elapsedMs,
            name: err?.name ?? 'Error',
            message: err?.message ?? String(err),
            status: err?.status,
          })
          throw err
        }
      }
    } finally {
      clearTimeout(deadline)
      if (signal) signal.removeEventListener('abort', onExternalAbort)
    }
  }

  /**
   * Helper: build the cached system prefix array. cache_control marker stays
   * on the LAST (tool) block per D-18. The caller provides the ordered list
   * of static text blocks; the tool block is appended automatically.
   *
   * Block order (current orchestrator wiring — see rebuildPersonalitySystem):
   *   0. baseline instructions (brain/prompts.js → BASELINE_INSTRUCTIONS)
   *   1. persona + still-learning line (brain/prompts.js → renderPersona)
   *   2. capability paragraph (adapter/<game>/prompts.js → CAPABILITY_PARAGRAPH)
   *   3. world primer (adapter/<game>/prompts.js → WORLD_PRIMER)
   *   4. game-specific action rules (adapter/<game>/prompts.js → ACTION_RULES)
   *   5. tool list ← cache_control here
   *
   * log.js indexes [1] for persona and [2] for capability — keep those slots
   * stable if you reorder.
   *
   * @param {string[]} staticBlocks
   * @param {{name:string,description:string,input_schema:object}[]} tools
   */
  function buildCachedSystem(staticBlocks, tools) {
    // Server tools (web_search) carry no description; the model knows them
    // from the tool list itself, so the prose copy skips them.
    const described = tools.filter(t => t.description)
    // T848 comparison (promptVariant.js): the tools array alone.
    if (promptVariant().toolListOnce && described.length && staticBlocks.length) {
      return staticBlocks.map((text, i) => (i === staticBlocks.length - 1
        ? { type: 'text', text, cache_control: { type: 'ephemeral' } }
        : { type: 'text', text }))
    }
    const toolBlock = described.length
      ? `Available actions:\n` + described.map(t => `- ${t.name}: ${t.description}`).join('\n')
      : 'No actions available.'
    return [
      ...staticBlocks.map(text => ({ type: 'text', text })),
      { type: 'text', text: toolBlock, cache_control: { type: 'ephemeral' } },
    ]
  }

  /**
   * Update the Bearer token used for cloud-proxy mode. The Anthropic SDK
   * reads `this.authToken` per-request in `bearerAuth()` (client.js:129-134),
   * so direct mutation propagates to the next outbound request without an
   * SDK re-init. No-op when cloudMode is not active (BYOK path keeps the
   * stamped apiKey).
   *
   * Called by the bot's parentPort message handler on `{type:'jwt'}` ticks
   * from the supervisor's `updateJwt()` (driven by jwtBridge in main, which
   * forwards Supabase TOKEN_REFRESHED events).
   *
   * @param {string|null} token New JWT, or null to clear (proxy will 401).
   */
  function setAuthToken(token) {
    if (!config.anthropic.cloudMode) return
    sdk.authToken = token
  }

  /**
   * Live-swap the backend between cloud-proxy and BYOK without re-summoning
   * the bot (WR-05 follow-up — was previously deferred to a "restart your bot"
   * banner). Rebuilds the SDK instance rather than mutating individual fields:
   * this is robust regardless of which options the SDK reads at construction
   * vs per-request (only `authToken` is documented as per-request; `baseURL`
   * and `apiKey` are read at construction in v0.91.1), and reuses the exact
   * `buildSdkOptions` semantics (apiKey:null suppresses X-Api-Key in cloud
   * mode). The captured `config.anthropic` is mutated in lockstep so
   * `setAuthToken`'s cloudMode guard stays correct after the switch — i.e. a
   * stray rotation tick no-ops once we're back on BYOK, and JWT rotation
   * resumes once we're on cloud.
   *
   * An in-flight `call` keeps using the SDK instance it already captured; the
   * NEXT call uses the rebuilt one. No re-validation through ConfigSchema —
   * we're past parse time, and BYOK-with-empty-key is a legal runtime state.
   *
   * @param {{cloudMode?:{baseURL:string,authToken:string}, api_key?:string}} backend
   */
  function setBackend(backend) {
    if (backend && backend.cloudMode) {
      config.anthropic.cloudMode = {
        baseURL: backend.cloudMode.baseURL,
        authToken: backend.cloudMode.authToken,
      }
      config.anthropic.api_key = ''
    } else {
      delete config.anthropic.cloudMode
      config.anthropic.api_key = (backend && typeof backend.api_key === 'string') ? backend.api_key : ''
    }
    sdk = new Anthropic(buildSdkOptions(config))
  }

  return { call, buildCachedSystem, model, setAuthToken, setBackend }
}
