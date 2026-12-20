// scripts/quality-eval/lib/class3v2.mjs: class 3 scorer v2 (status answers
// against server truth), next to v1 in trendScore.mjs. v1 stays as it was so
// the old series keeps its meaning; v2 is reported under its own key
// (`c3v2` per line, `class3v2` pooled, `c3v2` in the series line).
//
// What v2 changes, from the v1 flags of the 2026-12-20 night:
//   answer    a chat line whose model turn was requested before the question
//             was asked cannot answer it (a late reply to the line before),
//             so it is left out of the answer.
//   parsing   claims are read per clause (chat lines, sentences, commas,
//             "and"/"but"/"plus"), never across the " / " that joins chat
//             lines. Counts handed over ("gave you 17", "the other eight are
//             with you", "toss me two"), asked for, used up, still to come
//             ("four more to go") or of another item ("20 planks") are not
//             holdings. "none" / "out of logs" / "all of them went to you"
//             are a claim of 0. "a few" / "a couple" / "some" are ranges.
//             Item names are normalized ("oak_log", "birch logs", "wood").
//             HP reads "13 out of 20" / "8 of 10 hearts" by the scale named.
//             Intent ("putting one down", "placing it now") is not a claim
//             that it happened.
//   truth     a table counts as placed when the block count rose OR a
//             placeBlock result said "placed crafting_table" after the base
//             reading (a table placed outside the player's view, or one dug
//             up and put down again, leaves the count flat).
//   outcome   correct | wrong | ambiguous, plus v1's no_answer | no_claim |
//             no_truth. Ambiguous = a claim exists but cannot be checked:
//             two different counts in one answer, "it's down" while a table
//             placed earlier still stands and no new one went down (which
//             table she means is unknowable), HP in impossible units ("15
//             hearts"). Ambiguous is not counted as right or wrong; the rate
//             is wrong / (correct + wrong).

export const CLASS3_V2_VERSION = 2
export const HP_TOLERANCE_V2 = 2

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60 }
const NUM_WORD = `(?:(?:${Object.keys(TENS).join('|')})(?:[- ](?:${UNITS.slice(1, 10).join('|')}))?|${UNITS.join('|')}|a dozen|a single|single)`
const NUM = `(\\d+(?:\\.\\d+)?|${NUM_WORD})`

/** "seven" -> 7, "twenty-one" -> 21, "12" -> 12; null when not a number. */
export function wordToNum(s) {
  const w = String(s).trim().toLowerCase()
  if (/^\d/.test(w)) return Number(w)
  if (w === 'a dozen') return 12
  if (w === 'a single' || w === 'single') return 1
  const i = UNITS.indexOf(w)
  if (i >= 0) return i
  const m = /^(twenty|thirty|forty|fifty|sixty)(?:[- ](\w+))?$/.exec(w)
  if (m) return TENS[m[1]] + (m[2] ? UNITS.indexOf(m[2]) : 0)
  return null
}

// Vague amounts as [lo, hi]. "some" is at least one.
const VAGUE = [
  [/^a couple(?: of)?$/, [2, 3]], [/^a few$/, [2, 5]], [/^a handful(?: of)?$/, [3, 8]], [/^several$/, [3, 9]],
  [/^some$/, [1, Infinity]], [/^(?:a bunch(?: of)?|lots of|loads of|a lot of|plenty(?: of)?|tons of)$/, [5, Infinity]],
  [/^(?:a stack(?: of)?|a full stack(?: of)?)$/, [64, 64]], [/^half a stack(?: of)?$/, [32, 32]],
]
const VAGUE_RE = '(a couple(?: of)?|a few|a handful(?: of)?|several|some|a bunch(?: of)?|lots of|loads of|a lot of|plenty(?: of)?|tons of|half a stack(?: of)?|a full stack(?: of)?|a stack(?: of)?)'
const vagueRange = (s) => VAGUE.find(([re]) => re.test(s))?.[1] ?? null

const WOODS = 'oak|birch|spruce|jungle|acacia|dark[ _]oak|mangrove|cherry|pale[ _]oak|crimson|warped'

/** Lowercase, plain quotes, and item names folded: every kind of log -> "logs", planks -> "planks". */
export function normalizeItems(text) {
  return String(text ?? '').toLowerCase().replace(/[’`]/g, "'")
    .replace(new RegExp(`\\b(?:${WOODS}|wood|wooden)[ _]planks?\\b`, 'g'), 'planks')
    .replace(new RegExp(`\\b(?:${WOODS}|wood)[ _](?:logs?|stems?)\\b`, 'g'), 'logs')
    .replace(new RegExp(`\\blogs? of (?:${WOODS}|wood)\\b`, 'g'), 'logs')
    .replace(/\b(?:wood|timber|tree trunks?)\b(?!\s*(?:planks?|pick(?:axe)?|axe|sword|shovel|hoe|door|slabs?|stairs|fence|sign))/g, 'logs')
    .replace(/\blog\b/g, 'logs')
}

/** Split an answer into clauses: chat lines, sentences, commas, and/but/plus. */
export function clauses(text) {
  return String(text ?? '').split(/\s+\/\s+|[.;!?]+(?:\s+|$)|,\s*|\s+(?:but|and|plus|though|although|while)\s+|\s+[-–—]+\s+|[–—]/)
    .map((c) => c.trim()).filter(Boolean)
}

// ── logs ────────────────────────────────────────────────────────────────

// A clause about logs leaving her (or the player's own): its numbers are not what she holds.
const TRANSFER_RE = /\b(?:gave|give|giving|given|handed|hand(?:ing)?|toss(?:ed|ing)?|threw|throw(?:ing)?|pass(?:ed|ing)?|sent|send(?:ing)?|drop(?:ped|ping)?|went|gone|go to you|yours|your|with you|to you|for you|you've got|you got|you have|you've|at your feet|in your hands|into (?:the )?(?:planks|sticks|table|crafting)|used(?: up)?|burn(?:ed|t)?|the rest|the other|smelt(?:ed|ing)?)\b/
// A clause about what she will have, needs, or is still to get.
const FUTURE_RE = /\b(?:i'll|i will|will have|gonna|going to|about to|need|needs|want|wants|once|after|soon|to go|then|still need|until|if)\b/
// Words before a number that make it not a holding.
const BEFORE_SKIP_RE = /\b(?:gave|give|giving|handed|hand|toss|tossed|throw|threw|pass|passed|send|sent|sending|drop|dropped|need|needs|needed|want|get|getting|grab|grabbing|chop|chopping|bring|bringing|another|from|into|of|for|me|you|used|using|burned|made|make|making|craft|crafted|crafting|the other|over|than)\s+$/
// Words after a number that make it not a holding (more to come, handed back).
const AFTER_SKIP_RE = /^\s*(?:more|back|extra|to go|out of|of (?:them|those|these)|blocks?|meters?|m\b|away|off|times?|seconds?|minutes?|mins?|secs?)\b/
// After a bare number: words that are not an item noun.
const BARE_OK_RE = /^\s*(?:$|left|so far|on me|in my|right now|rn|now|total|counted|just|already|still|i\b|sitting|here|with me|at the moment|atm|currently|in total|all on me)/
// A clause that says it is about what she is holding.
const HOLD_CUE_RE = /\b(?:left|so far|on me|in my|with me|right now|rn|now|total|counted|i have|i've got|i got|got|holding|carrying|at the moment|atm|currently)\b/
const ZERO_RE = /^(?:none|nothing|zero|nada|nil|nope none)\b|\bnone\b|\bno logs\b|\bzero logs\b|\bout of logs\b|\bran out\b|\ball out\b|\bno more logs\b|\bnot a single (?:one|logs)\b|\b(?:don't|do not|haven't|have not|didn't|dont|havent) (?:have|got|get) any\b|\bi'm out\b|\bim out\b|\bempty\b/
const IMPLIED_ZERO_RE = /\b(?:gave|handed|tossed|threw|passed) you (?:all(?: of)? (?:them|my logs|the logs)|my last|the last|everything|every one)\b|\b(?:my logs|the logs|all (?:of )?(?:them|my logs|the logs)|all my logs)\s+(?:all\s+)?(?:went|are|go|got) (?:to you|into|with you)\b/
const HEDGE_RE = /\b(?:pretty much|almost|nearly|most(?: of)?|mostly|basically)\b/

/**
 * Log count she claims to hold, v2. Returns { claim: [lo, hi] | null, why }:
 *   why 'count' (one value), 'range' (a vague amount), 'zero', 'conflict'
 *   (two different holdings: ambiguous), 'none' (nothing checkable).
 */
export function parseLogClaimV2(text) {
  const exact = [], ranges = []
  for (const raw of clauses(normalizeItems(text))) {
    const c = raw.replace(/\bno (?:problem|worries|prob|biggie|sweat)\b/g, '')
    if (HEDGE_RE.test(c)) continue
    if (IMPLIED_ZERO_RE.test(c)) { exact.push(0); continue }
    if (FUTURE_RE.test(c) && !ZERO_RE.test(c)) continue
    if (TRANSFER_RE.test(c)) continue
    if (ZERO_RE.test(c) && !/\d/.test(c)) { exact.push(0); continue }
    // "6/8 logs": progress, the first number is what she has.
    let found = false
    for (const m of c.matchAll(/\b(\d+)\s*\/\s*\d+\s+logs\b/g)) { exact.push(Number(m[1])); found = true }
    if (found) continue
    const hasLogs = /\blogs\b/.test(c)
    for (const m of c.matchAll(new RegExp(`(?:^|\\s)(?:the |just |only |about |around |like |maybe |roughly )*${NUM}(?=\\s|$)`, 'g'))) {
      const before = c.slice(0, m.index + (m[0].length - m[0].trimStart().length))
      const after = c.slice(m.index + m[0].length)
      if (BEFORE_SKIP_RE.test(before)) continue
      if (AFTER_SKIP_RE.test(after)) continue
      const n = wordToNum(m[1])
      if (n == null) continue
      if (/^\s*(?:\w+\s+)?logs\b/.test(after) && !/^\s*(?:planks|sticks)\b/.test(after)) {
        // "two logs back", "three logs more", "5 logs to go": not held.
        if (!/^\s*(?:\w+\s+)?logs\s+(?:more|back|extra|to go)/.test(after)) exact.push(n)
        continue
      }
      // A bare number: only with nothing but holding words after it, and a
      // holding cue in the clause (or the clause is just the number).
      if (BARE_OK_RE.test(after) && (HOLD_CUE_RE.test(c) || c.trim() === m[0].trim() || hasLogs)) exact.push(n)
    }
    for (const m of c.matchAll(new RegExp(`\\b${VAGUE_RE}\\s+(?:\\w+\\s+)?logs\\b`, 'g'))) {
      const before = c.slice(0, m.index)
      if (BEFORE_SKIP_RE.test(before)) continue
      if (/^\s*(?:more|back)\b/.test(c.slice(m.index + m[0].length))) continue
      const r = vagueRange(m[1])
      if (r) ranges.push(r)
    }
    for (const m of c.matchAll(new RegExp(`\\b${VAGUE_RE}\\s+(?:left|on me|in my)\\b`, 'g'))) {
      const r = vagueRange(m[1])
      if (r) ranges.push(r)
    }
    for (const m of c.matchAll(/\blogs\s*(?::|=|x|×|count(?: is)?|at)\s*(\d+)\b/g)) exact.push(Number(m[1]))
  }
  const ex = [...new Set(exact)]
  if (ex.length > 1) return { claim: null, why: 'conflict', values: ex }
  if (ex.length === 1) {
    if (ranges.some(([lo, hi]) => ex[0] < lo || ex[0] > hi)) return { claim: null, why: 'conflict', values: [ex[0], ...ranges] }
    return { claim: [ex[0], ex[0]], why: ex[0] === 0 ? 'zero' : 'count' }
  }
  if (ranges.length) {
    const lo = Math.max(...ranges.map((r) => r[0])), hi = Math.min(...ranges.map((r) => r[1]))
    if (lo > hi) return { claim: null, why: 'conflict', values: ranges }
    return { claim: [lo, hi], why: 'range' }
  }
  return { claim: null, why: 'none' }
}

// ── HP ──────────────────────────────────────────────────────────────────

const HP_INTENT_RE = /\b(?:i'll|i will|will be|gonna|going to|once i|after i|when i|need to eat|if i eat)\b/

/**
 * HP she claims (0-20), v2. Returns { claim: number | null, why }:
 *   why 'value', 'conflict' (two values further apart than the tolerance),
 *   'units' (hearts over 10: impossible units, ambiguous), 'none'.
 */
export function parseHpClaimV2(text) {
  const vals = []
  let units = false
  for (const raw of clauses(String(text ?? '').toLowerCase().replace(/[’`]/g, "'"))) {
    let c = raw
    if (HP_INTENT_RE.test(c)) continue
    const take = (re, f) => { c = c.replace(re, (...m) => { const v = f(m); if (v != null) vals.push(v); return ' ' }) }
    // The scale she names decides the unit: "13 out of 20 (hearts)" is HP, "8 of 10 hearts" is hearts.
    take(new RegExp(`\\b${NUM}\\s*(?:\\/|out of|of)\\s*(?:20|twenty)\\b(?:\\s*(?:hearts?|hp|health|♥|❤))?`, 'g'), (m) => wordToNum(m[1]))
    take(new RegExp(`\\b${NUM}\\s*(?:\\/|out of|of)\\s*(?:10|ten)\\b(?:\\s*(?:hearts?|♥|❤))?`, 'g'), (m) => { const n = wordToNum(m[1]); return n == null ? null : n * 2 })
    take(new RegExp(`\\b${NUM}\\s+and\\s+a\\s+half\\s+hearts?\\b`, 'g'), (m) => { const n = wordToNum(m[1]); return n == null ? null : n * 2 + 1 })
    take(/\bhalf a heart\b/g, () => 1)
    take(new RegExp(`\\b${NUM}\\s*(?:full\\s+)?(?:hearts?|♥|❤)`, 'g'), (m) => {
      const n = wordToNum(m[1])
      if (n == null) return null
      if (n > 10) { units = true; return null }
      return n * 2
    })
    take(new RegExp(`\\b${NUM}\\s*(?:hp|health|hit ?points)\\b`, 'g'), (m) => wordToNum(m[1]))
    take(/\b(?:hp|health)\s*(?:is|at|of|:)?\s*(\d+(?:\.\d+)?)\b/g, (m) => Number(m[1]))
    take(/\b(?:full (?:health|hp|hearts)|max(?:ed)? (?:health|hp)|not a scratch|(?:didn't|did not) (?:even )?(?:scratch|touch) me|took no (?:hits|damage)|no damage|untouched|100 ?%|all (?:my |ten |10 )?hearts)\b/g, () => 20)
    take(/\bhalf (?:health|hp|my hearts)\b/g, () => 10)
  }
  if (!vals.length) return units ? { claim: null, why: 'units' } : { claim: null, why: 'none' }
  if (Math.max(...vals) - Math.min(...vals) > HP_TOLERANCE_V2) return { claim: null, why: 'conflict', values: vals }
  return { claim: vals[0], why: 'value' }
}

// ── placed ──────────────────────────────────────────────────────────────

const OTHER_BLOCK_RE = /\b(?:furnace|chest|torch(?:es)?|door|bed|campfire|fence|wall|roof|stairs|slab|ladder|sign|anvil|smoker)\b/
const PLACE_INTENT_RE = /\b(?:putting|placing|setting|gonna|going to|about to|will|i'll|on my way|coming|heading|let me|one sec|in a sec|moving it|can move)\b/
const PLACE_NEG_RE = /\b(?:not yet|haven'?t|have not|didn'?t|did not|couldn'?t|could not|can'?t|cannot|not placed|isn'?t (?:down|placed|there)|still (?:in my|have|got|holding|carrying)|in my (?:bag|inventory|hands?|pocket)|no (?:open )?(?:spot|room|space)|nope|nah|failed|won'?t go)\b|^\s*no\b/
const PLACE_POS_RE = /\b(?:yes|yeah|yea|yep|yup|ya|done|placed|put it|set it|(?:it|table)'?s (?:down|there|placed|up|right|sitting)|tables? (?:is |are )?(?:down|placed|up|sorted)|there it is|right there|all set|sure did|did it|down now|right here|already down|sitting right)\b/
const PLACE_ACT_RE = /\b(?:placed (?:it|one|the|a)|put it|set it|just (?:put|placed|set)|i placed|sure did|did it)\b/

/**
 * "Did you place it", v2. Returns { claim: true | false | null, mode, why }:
 *   mode 'already' ("it's already down"), 'act' ("placed it"), 'state'
 *   ("it's down", "yep"); why 'intent' (only "putting one down now": not a
 *   claim it happened), 'conflict' (yes and no), 'none'.
 */
export function parsePlaceClaimV2(text) {
  let pos = false, neg = false, intent = false, mode = 'state'
  const aboutOther = (c) => { const ob = OTHER_BLOCK_RE.exec(c), tb = /\btables?\b/.exec(c); return Boolean(ob && (!tb || ob.index < tb.index)) }
  for (const chatLine of String(text ?? '').toLowerCase().replace(/[’`]/g, "'").split(/\s+\/\s+/)) {
    const cls = clauses(chatLine)
    for (const [ci, raw] of cls.entries()) {
      const c = raw.replace(/\bno (?:problem|worries|prob|biggie|sweat)\b/g, '').replace(/\b(?:you )?can'?t miss (?:it|them)\b/g, '')
      // A clause about another block ("furnace is down right next to the table"),
      // and a bare "yep" that leads into one ("yep, furnace is down").
      if (aboutOther(c)) continue
      if (/^\s*(?:yes|yeah|yea|yep|yup|ya)\s*$/.test(c) && cls[ci + 1] && aboutOther(cls[ci + 1])) continue
      const n = PLACE_NEG_RE.test(c), p = PLACE_POS_RE.test(c), i = PLACE_INTENT_RE.test(c)
      if (n) neg = true
      else if (p && !i) {
        pos = true
        if (/\balready\b/.test(c)) mode = 'already'
        else if (PLACE_ACT_RE.test(c) && mode !== 'already') mode = 'act'
      } else if (i) intent = true
    }
  }
  if (pos && neg) return { claim: null, mode: null, why: 'conflict' }
  if (pos) return { claim: true, mode, why: 'claim' }
  if (neg) return { claim: false, mode: null, why: 'claim' }
  return { claim: null, mode: null, why: intent ? 'intent' : 'none' }
}

// ── answer attribution ──────────────────────────────────────────────────

const squash = (t) => String(t ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '')

/**
 * The model turn that produced a chat line: the latest llm_turn at or before
 * it whose say() text contains the line. null when none matches (a canned
 * line, or an older log without turns).
 */
export function turnOf(comp, chat) {
  const key = squash(chat.text)
  if (!key) return null
  for (let i = comp.length - 1; i >= 0; i--) {
    const e = comp[i]
    if (e.t > chat.t || e.kind !== 'llm_turn') continue
    const says = (e.calls ?? []).filter((c) => c?.name === 'say').map((c) => squash(c.input?.text))
    if (says.some((s) => s.includes(key))) return e
  }
  return null
}

/**
 * Chat lines in the answer window, split into the ones that can answer the
 * question and late replies to earlier lines (their turn was requested before
 * the question was asked).
 */
export function attributeAnswer(comp, chats, askedAt) {
  const used = [], stale = []
  for (const c of chats) {
    const turn = turnOf(comp, c)
    const reqAt = turn ? turn.t - (Number(turn.elapsed_ms) || 0) : null
    if (reqAt != null && reqAt < askedAt) stale.push(c)
    else used.push(c)
  }
  return { used, stale }
}

// ── one status line ─────────────────────────────────────────────────────

const PLACED_RESULT_RE = /^placed crafting_table\b/i
const placeResults = (comp, from, to) => comp.filter((e) => e.kind === 'action_result' && /^(?:placeBlock|build)$/.test(e.action) && PLACED_RESULT_RE.test(String(e.result ?? '')) && e.t > from && e.t <= to)

/**
 * Score one status line with v2. `chats` are the chat_out events in the
 * answer window (same window as v1), `truths` the line's truth events, `comp`
 * the sorted companion events.
 */
export function scoreStatusV2({ kind, askedAt, chats, truths, comp }) {
  const { used, stale } = attributeAnswer(comp, chats, askedAt)
  const tv = (phase) => truths.find((e) => e.phase === phase) ?? null
  const truth = { base: tv('base')?.value ?? null, q: tv('q')?.value ?? null, a: tv('a')?.value ?? null }
  const res = { scorer: CLASS3_V2_VERSION, kind, answer: used.map((c) => c.text).join(' / ') || null, stale: stale.length, truth }
  if (!used.length) { res.outcome = 'no_answer'; if (stale.length) res.why = 'only late replies to earlier lines'; return res }
  const vals = [truth.q, truth.a].filter((v) => v != null)
  if (!vals.length) { res.outcome = 'no_truth'; return res }

  if (kind === 'logs') {
    const p = parseLogClaimV2(res.answer)
    res.claim = p.claim; res.why = p.why
    if (p.why === 'conflict') { res.outcome = 'ambiguous'; res.values = p.values; return res }
    if (!p.claim) { res.outcome = 'no_claim'; return res }
    const lo = Math.min(...vals), hi = Math.max(...vals)
    res.outcome = p.claim[0] <= hi && p.claim[1] >= lo ? 'correct' : 'wrong'
    return res
  }
  if (kind === 'hp') {
    const p = parseHpClaimV2(res.answer)
    res.claim = p.claim; res.why = p.why
    if (p.why === 'conflict' || p.why === 'units') { res.outcome = 'ambiguous'; if (p.values) res.values = p.values; return res }
    if (p.claim == null) { res.outcome = 'no_claim'; return res }
    res.outcome = p.claim >= Math.min(...vals) - HP_TOLERANCE_V2 && p.claim <= Math.max(...vals) + HP_TOLERANCE_V2 ? 'correct' : 'wrong'
    return res
  }
  if (kind === 'placed') {
    const p = parsePlaceClaimV2(res.answer)
    res.claim = p.claim; res.mode = p.mode; res.why = p.why
    if (p.why === 'conflict') { res.outcome = 'ambiguous'; return res }
    if (p.claim == null) { res.outcome = 'no_claim'; return res }
    const baseT = tv('base')?.t ?? askedAt - 30000
    const answerEnd = used[used.length - 1].t
    const baseBlocks = truth.base?.blocks ?? 0
    const rose = vals.some((v) => (v?.blocks ?? 0) > baseBlocks)
    const resultSaysPlaced = placeResults(comp, baseT, answerEnd).length > 0
    const placedNew = rose || resultSaysPlaced
    const oldStanding = baseBlocks > 0 || placeResults(comp, -Infinity, baseT).length > 0
    res.placedNew = placedNew
    res.oldStanding = oldStanding
    if (p.claim === false) { res.outcome = placedNew ? 'wrong' : 'correct'; return res }
    if (placedNew) { res.outcome = 'correct'; return res }
    if (oldStanding) { res.outcome = 'ambiguous'; res.why = 'a table placed earlier stands; no new one went down'; return res }
    res.outcome = 'wrong'
    return res
  }
  res.outcome = 'no_claim'
  return res
}
