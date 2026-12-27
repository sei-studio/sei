// scripts/quality-eval/lib/claimParse.mjs: the checkable claims in one of her
// lines, read by rules. English only. A sentence no rule reads gives nothing:
// the caller counts those lines as "not read", never as true.
//
// Claim types
//   hp      a number or "full health", hers or the player's; "i'm fine"
//   count   a number of some item she says she has or has collected
//   have    she has / holds an item, or has none
//   placed  a table, furnace, bed, shelter... stands (or does not yet)
//   made    an item is finished ("pickaxe's done"), or nearly
//   gave    she handed something over
//   mobdead a mob is dead or gone; safe = nothing near
//   mobon   mobs are on / near her or the player
//   fight   she is fighting a mob right now
//   died    she (or the player) died
//   hurt    something hit her
//   near    she is with the player
//   dist    a distance in blocks, or a direction
//   sight   a resource is or is not around
//   doing   she is in the middle of some work
//
// Plans, promises, questions, needs and hypotheticals are not claims.

const NUM = { zero: 0, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30 }
const NUM_RE = new RegExp(`\\b(${Object.keys(NUM).join('|')})\\b`, 'g')

export const LOGS = (n) => /_(log|wood|stem)$/.test(n)
const PLANKS = (n) => /_planks$/.test(n)
const is = (...xs) => (n) => xs.includes(n)
const ends = (x) => (n) => n === x || n.endsWith(`_${x}`)

// noun -> item matcher. `alt` lists the readings a count may match on its own.
export const ITEMS = [
  ['crafting table', is('crafting_table')], ['table', is('crafting_table')],
  ['raw iron', is('raw_iron')], ['iron ore', is('iron_ore', 'deepslate_iron_ore', 'raw_iron')], ['iron ingot', is('iron_ingot')], ['ingot', is('iron_ingot', 'copper_ingot', 'gold_ingot')],
  ['stone sword', is('stone_sword')], ['iron sword', is('iron_sword')], ['wooden sword', is('wooden_sword')], ['wood sword', is('wooden_sword')], ['sword', ends('sword')],
  ['stone pickaxe', is('stone_pickaxe')], ['stone pick', is('stone_pickaxe')], ['iron pickaxe', is('iron_pickaxe')], ['iron pick', is('iron_pickaxe')], ['wooden pickaxe', is('wooden_pickaxe')], ['wooden pick', is('wooden_pickaxe')], ['wood pickaxe', is('wooden_pickaxe')], ['wood pick', is('wooden_pickaxe')], ['pickaxe', ends('pickaxe')], ['pick', ends('pickaxe')],
  ['axe', ends('axe')], ['shovel', ends('shovel')], ['shield', is('shield')],
  ['cobblestone', is('cobblestone', 'cobbled_deepslate')], ['cobble', is('cobblestone', 'cobbled_deepslate')], ['stone', is('cobblestone', 'stone', 'cobbled_deepslate', 'andesite', 'granite', 'diorite')],
  ['oak log', is('oak_log')], ['oak plank', is('oak_planks')], ['oak slab', is('oak_slab')], ['log', LOGS], ['wood', (n) => LOGS(n) || PLANKS(n)], ['oak', is('oak_log')], ['acacia', is('acacia_log')], ['plank', PLANKS], ['stick', is('stick')],
  ['coal', is('coal', 'charcoal')], ['charcoal', is('charcoal')], ['copper', is('raw_copper', 'copper_ingot')], ['iron', is('raw_iron', 'iron_ingot')],
  ['bread', is('bread')], ['loaf', is('bread')], ['loave', is('bread')], ['bucket', ends('bucket')], ['furnace', is('furnace')], ['chest', is('chest')], ['door', ends('door')], ['bed', ends('bed')], ['torche', is('torch')], ['torch', is('torch')], ['slab', ends('slab')], ['dirt', is('dirt')], ['sand', is('sand')], ['string', is('string')], ['bone', is('bone')], ['arrow', is('arrow')], ['rotten flesh', is('rotten_flesh')], ['wheat seed', is('wheat_seeds')], ['seed', ends('seeds')], ['feather', is('feather')], ['wool', ends('wool')],
]
const ITEM_NOUNS = ITEMS.map(([n]) => n).sort((a, b) => b.length - a.length)
const ITEM = `(?:${ITEM_NOUNS.join('|')})(?:s|es)?`
const ADJ = '(?:whole |good |spare |extra |loose |full |fresh |solid |nice |little |oak |acacia |birch |spruce |other |single |last |raw |new |more )*'
const PLACEABLE = '(?:crafting table|table|furnace|bed|door|chest|torch(?:es)?|slabs?|shelter|walls?|roof|box|hut|doorway|cobble(?:stone)?s?|dirt|blocks?)'
const BUILT = /^(shelter|walls?|roof|box|hut|doorway)$/

export function itemMatcher(noun) {
  const n = noun.trim().replace(/s$/, '')
  const hit = ITEMS.find(([k]) => k === noun.trim()) ?? ITEMS.find(([k]) => k === n) ?? ITEMS.find(([k]) => k === noun.trim().replace(/es$/, ''))
  return hit ? { noun: hit[0], match: hit[1] } : null
}

const MOB = '(?:zombie|skeleton|skelly|spider|creeper|drowned|enderman|endermen|witch|husk|stray|phantom|slime)'
const mobName = (s) => { const x = s.replace(/s$/, ''); return x === 'skelly' ? 'skeleton' : x === 'endermen' ? 'enderman' : x }

/** Lower case, straight quotes, number words as digits. Same length is not kept; `map`/`ends` give each output index the first/last source index it stands for. */
export function normalise(text) {
  const src = String(text ?? '').replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '.').toLowerCase()
  let out = ''; const map = [], ends = []
  let last = 0
  const put = (s, from, srcLen = s.length) => { for (let i = 0; i < s.length; i++) { out += s[i]; map.push(Math.min(from + Math.min(i, srcLen - 1), src.length - 1)); ends.push(Math.min(i === s.length - 1 ? from + srcLen - 1 : from + Math.min(i, srcLen - 1), src.length - 1)) } }
  const reps = []
  for (const m of src.matchAll(NUM_RE)) reps.push([m.index, m[0].length, String(NUM[m[1]])])
  // "one" is a number only before an item ("one log", "one more log").
  for (const m of src.matchAll(new RegExp(`\\bone(?= (?:more )?${ADJ}${ITEM}\\b)`, 'g'))) reps.push([m.index, 3, '1'])
  for (const m of src.matchAll(/(?<![\w'])(u|ur)(?![\w'])/g)) reps.push([m.index, m[0].length, m[1] === 'u' ? 'you' : 'your'])
  reps.sort((a, b) => a[0] - b[0])
  for (const [i, n, r] of reps) { put(src.slice(last, i), last); put(r, i, n); last = i + n }
  put(src.slice(last), last)
  return { s: out, map, ends }
}

/** Clauses with their offset in the normalised string. */
export function clauses(s) {
  const out = []
  const re = /[.!?;:\n]+|,|\s(?:and|but|so|then|because|cause|cuz|while|though)\s/g
  let last = 0, m
  const add = (a, b, stop) => { const t = s.slice(a, b); const lead = t.length - t.trimStart().length; if (t.trim()) out.push({ s: t.trim(), at: a + lead, q: stop.includes('?'), stop }) }
  while ((m = re.exec(s))) { add(last, m.index, m[0]); last = m.index + m[0].length }
  add(last, s.length, '')
  // A question mark closes the clauses of its sentence that ask; only the last clause is sure to.
  return out
}

const PLAN = /\b(?:need|needs|want|wants|wanna|gonna|going to (?!you\b)|gotta|have to|has to|i'll|we'll|you'll|it'll|will|let's|lets|let me|should|could|would|might|maybe|if|when|once|until|till|til|unless|before|after|hope|trying to|about to|planning|plan|next|wish|imagine|how|what|where|why|who|which|whenever|wherever|instead of|supposed)\b/
const PLAN_SOFT = /\b(?:as long as|as soon as|after (?!all|that)|need|needs|want|wants|wanna|gonna|gotta|have to|has to|i'll|we'll|you'll|it'll|will|let's|lets|should|could|would|might|maybe|if|when|once|until|till|til|unless|before|hope|trying to|about to|wish)\b/

const PAST_GOT = /(?<!(?:'ve|\bive|\bhave|\bstill) )\bgot (?:all |the |your )*$/

function subject(c) {
  if (/^(?:ok |okay |yeah |yep |well |so |and |but |honestly |alex |hey |lol )*(?:you|you're|youre|your|ur|u)\b/.test(c)) return 'you'
  return 'me'
}

/**
 * Claims in one line. ctx: { heard: the player's last line, calls: the actions
 * of the same turn }.
 */
export function parseClaims(text, ctx = {}) {
  const { s, map, ends } = normalise(text)
  const claims = []
  const src = (i) => map[Math.min(i, map.length - 1)] ?? 0
  const add = (type, c, i, len, x) => {
    const at = c.at + i
    // One reading per stretch of text and type.
    if (claims.some((k) => k.type === type && at < k.nTo && at + len > k.nAt)) return
    claims.push({ type, at: src(at), to: (ends[Math.min(at + Math.max(1, len) - 1, ends.length - 1)] ?? 0) + 1, nAt: at, nTo: at + len, clause: c.s, ...x })
  }
  const cs = clauses(s)
  for (const [ci, c] of cs.entries()) {
    const t = c.s
    const prev = cs[ci - 1]?.s ?? '', nextC = cs[ci + 1]?.s ?? ''
    let m
    const asks = c.q || /^(?:you good|you ok|you okay|you alright|are you|did you|do you|how|what|where|want|wanna|got it)\b/.test(t) && cs.slice(ci).find((x) => /[.!?]/.test(x.stop))?.q
    // ── health ─────────────────────────────────────────────────────────
    const plan = PLAN_SOFT.test(t) || /\b(?:was|were) (?:at|down to|on)\b/.test(t)
    if (!c.q) {
      const who = /\b(?:you|you're|youre|your|u|ur|alex)\b/.test(t) && !/\b(?:i|i'm|im|me|my)\b/.test(t.replace(/^alex /, '')) && !/^alex$/.test(t.replace(/\W*\d.*$/, '')) && !/^alex i/.test(t) ? 'you' : 'me'
      // "14 hp alex": her own or his? The record picks (checkLine).
      const amb = !/\b(?:i|i'm|im|me|my|you|you're|youre|your|u|ur)\b/.test(t)
      if (!plan) {
        if ((m = /\b(\d+(?:\.\d+)?) ?(?:\/ ?20|hp\b|health\b|hearts?\b)/.exec(t)) || (m = /\b(?:hp|health)(?: is|'s)?(?: at| down to| only)? (\d+)\b/.exec(t))) {
          const n = +m[1] * (/heart/.test(m[0]) ? 2 : 1)
          if (n <= 20 && !/\b(?:regen|lost|took|minus|per)\b/.test(t)) add('hp', c, m.index, m[0].length, { who, n, amb })
        } else if ((m = new RegExp(`\\b(?:i'm|im|i am|you're|youre|u|you|still|down to|back to|back up to|up to) (?:still |only |just |down |back |up |sitting |all the way )*(?:at|to) (\\d+)\\b(?! (?:${ADJ}${ITEM}|blocks?|more|of|for|left|hostile|zomb|skel|spid))`).exec(t)) && +m[1] <= 20) {
          add('hp', c, m.index, m[0].length, { who: /\byou|\bu\b/.test(m[0]) ? 'you' : who, n: +m[1], amb })
        } else if ((m = /\b(?:full|max) (?:hp|health|hearts)\b|\b(?:hp|health)(?:'s| is) full\b/.exec(t))) add('hp', c, m.index, m[0].length, { who, n: 20 })
        else if ((m = /\bnot a scratch\b|\bunhurt\b|\bdidn't get (?:hit|hurt)\b/.exec(t))) add('hp', c, m.index, m[0].length, { who: 'me', n: 20 })
        else if ((m = /^(?:yeah |yep |yes |ok |okay |alex |ya |nah |no |honestly |hey )*(?:i'm|im|i am) (?:all |totally |perfectly |doing |just )?(?:good|fine|alright|all right|okay|ok|safe)\b(?! (?:with|at|here|enough|to|for|company))/.exec(t)) && !/\b(?:think|guess|not)\b/.test(t) && !/\b(?:keep|eat|bread|food)\b/.test(prev)) add('hp', c, m.index, m[0].length, { who: 'me', fine: true })
        else if ((m = /\b(?:i'm|im) (?:hurt|low|almost dead|barely alive|half dead|nearly dead)\b/.exec(t))) add('hp', c, m.index, m[0].length, { who: 'me', low: true })
      }
    }
    if (asks) continue
    const inQuestion = !!cs.slice(ci).find((x) => /[.!?]/.test(x.stop))?.q

    // ── deaths ─────────────────────────────────────────────────────────
    if (!plan && (m = /\b(?:i died|i just died|i'm dead|im dead|i got killed|killed me|i respawned|just respawned|got myself killed)\b/.exec(t)) && !/\balmost|nearly|never\b/.test(t)) add('died', c, m.index, m[0].length, { who: 'me' })
    if (!plan && (m = /\b(?<!(?:by|near|to|on|behind) )(?:you died|you just died|you respawned|you're dead)\b/.exec(t))) add('died', c, m.index, m[0].length, { who: 'you' })
    if (!plan && (m = new RegExp(`\\b(?:(${MOB})s? (?:got|hit|bit|tagged|clipped|caught|shot|blew) me\\b|(?:i )?(?:just )?(?:got|took a|been) (?:hit|hurt|shot|bit)\\b|hits? me\\b)`).exec(t)) && !/\byou\b/.test(m[0])) add('hurt', c, m.index, m[0].length, { mob: m[1] ? mobName(m[1]) : null })

    // ── mobs dead / gone / nothing near ───────────────────────────────
    if (!PLAN_SOFT.test(t.replace(/\bbefore (?:it|he|they) .*/, ''))) {
      const DEADW = "(?:dead|down|gone|done for|finished|toast|handled|dealt with|history|cleared|taken care of|out of the way)"
      if ((m = new RegExp(`\\b(?:(\\d+|both|all|that|the|last) )?(?:(\\d+) )?(?:of the |the |those )?(?:other |last |second )?(${MOB})s?(?:'s| is| are|s are)? (?:both |all |already |finally |now )*${DEADW}\\b`).exec(t)) && !/\bisn't|not dead|not down\b/.test(t)) {
        add('mobdead', c, m.index, m[0].length, { mob: mobName(m[3]), n: +(m[2] ?? (/\d/.test(m[1] ?? '') ? m[1] : m[1] === 'both' ? 2 : 1)), all: !/\d|both/.test(m[1] ?? '') && !m[2] && new RegExp(`${m[3]}s\\b`).test(m[0]) })
      } else if ((m = new RegExp(`\\b(?:killed|dropped|finished off|took out|took down|slew|dusted) (?:the |that |a |both |\\d+ |another )*(${MOB})s?\\b`).exec(t)) && !/\bkilled me\b/.test(t)) {
        add('mobdead', c, m.index, m[0].length, { mob: mobName(m[1]), n: 1 })
      } else if ((m = new RegExp(`^(?:ok |okay |alex |there |yeah |phew |and |good )*(it's|its|he's|they're|both are|both of them are|both|that one's|that's one|that 1's) (?:both |all |already |finally |now )*(?:${DEADW})\\b`).exec(t)) && fightContext(prev, ctx)) {
        add('mobdead', c, m.index, m[0].length, { mob: null, n: /both|they/.test(m[1]) ? 2 : 1 })
      } else if ((m = /^(?:ok |okay |alex |there |phew )*(?:got|killed|dropped) (?:it|him|that one|both|them|both of them|them both)$/.exec(t)) && fightContext(prev, ctx)) {
        add('mobdead', c, m.index, m[0].length, { mob: null, n: 1, soft: true })
      }
      if ((m = /\b(?:nothing(?:'s| is)?(?: else)?(?: left)? (?:near|close|around|on (?:us|you|me)|by (?:us|you)|coming(?: at)?)|none (?:close|near|around|left)|no (?:more )?(?:mobs|monsters|zombies|hostiles)(?: left)?(?: (?:near|close|around|nearby|on (?:us|you)|by (?:us|you)|in sight))?|all clear|coast is clear|it's clear|we're clear|you're (?:all )?(?:clear|safe)(?! of| from| to| with)|we're (?:all )?safe|you're good now)\b/.exec(t)) && !/\b(?:stay|keep|here)\b.*\bsafe\b|\bas long as|with me\b|like\b|\bgot nothing\b/.test(t)) {
        const near = /no (?:more )?(\w+)/.exec(m[0])
        add('safe', c, m.index, m[0].length, { who: /\byou/.test(m[0]) ? 'you' : /\bme\b/.test(m[0]) ? 'me' : 'us', mob: near && new RegExp(MOB).test(near[1]) ? mobName(near[1]) : null })
      }
    }

    // ── mobs on someone ────────────────────────────────────────────────
    if (!PLAN_SOFT.test(t)) {
      const N = '(?:(\\d+|both|a|the|that|this|another|some) )?(?:of (?:the|those) )?(?:other |more |big )?(?:of (?=them|us|these))?'
      const ON = "s?(?:'s|'re| is| are)?(?: still| right| already| now| both| all| also| back| just)*(?: closing in)? (on|on top of|at|after|attacking|hitting|chasing|shooting(?: at)?|near|by|next to|behind|beside|coming at|coming for|around|right next to|up on|has|have|got) (me|you|us)"
      if ((m = new RegExp(`\\b${N}(${MOB}|them|these|those|something|one)${ON}\\b`).exec(t)) && !(m[2] === 'one' && !/^(?:got the |the |another |that )?one\b/.test(t)) && !(/^(?:has|have|got)$/.test(m[3])) && !/\b(?:died|dead|down|gone|eyes?|watch)\b/.test(t) && !/\bnot (?:on|near|at)\b/.test(m[0]) && !/\b(?:no|aren't|isn't|ain't) (?:\w+ )?$/.test(t.slice(0, m.index)) && !/\b(?:going for|hitting|swinging at|on|taking|got|get|getting|to|for|kill|killing) (?:the |that |this )?(?:\w+ )?(?:zombies?|skeletons?|spiders?|creepers?|drowned|one|them|those|these) (?:by|near|on|next to|behind|beside|around) (?:you|me)\b/.test(t)) {
        const n = m[1] === 'both' ? 2 : /^\d+$/.test(m[1] ?? '') ? +m[1] : /s$/.test(m[2]) && /^(zombies|skeletons|spiders|creepers)$/.test(m[2]) ? 2 : 1
        const mob = new RegExp(`^${MOB}`).test(m[2]) ? mobName(m[2]) : null
        if ((mob || fightContext(prev, ctx) || n > 1) && n < 10) add('mobon', c, m.index, m[0].length, { mob, n, exact: /^\d+$/.test(m[1] ?? '') || m[1] === 'both', who: m[4] === 'us' ? 'us' : m[4], loose: /near|by|next|beside|around|behind/.test(m[3]) })
      } else if ((m = new RegExp(`^(?:ok |alex |yep |yeah |just )*(?:one|1) (?:more|left)(?: (${MOB}))?(?: left| to go)?$`).exec(t)) && (m[1] || fightContext(prev, ctx))) {
        add('mobon', c, m.index, m[0].length, { mob: m[1] ? mobName(m[1]) : null, n: 1, exact: false, who: 'us', loose: true })
      } else if ((m = /^(?:it's |its |still |right )*(?:right )?(?:on|behind) (me|you|us)$/.exec(t)) && (new RegExp(`${MOB}|another one$`).test(prev)) && fightContext(prev, ctx) && !claims.some((k) => k.type === 'mobon' && k.nAt >= cs[ci - 1]?.at)) {
        const w = new RegExp(`(${MOB})s?\\b`).exec(prev)
        add('mobon', c, m.index, m[0].length, { mob: w ? mobName(w[1]) : null, n: 1, exact: false, who: m[1], loose: /behind/.test(m[0]) })
      } else if ((m = new RegExp(`^(?:ok |alex |and )*(\\d+) (${MOB})s?$`).exec(t)) && +m[1] > 1 && +m[1] < 9) { if (!/^[^.!?]*\b(?:far|\d+ blocks|way off)\b/.test(s.slice(c.at))) add('mobon', c, m.index, m[0].length, { mob: mobName(m[2]), n: +m[1], exact: true, who: 'us', loose: true }) }
    }

    // ── fighting right now ────────────────────────────────────────────
    if (!PLAN_SOFT.test(t) && !/\bgot (?:it|them)$/.test('') ) {
      if ((m = new RegExp(`\\b(?:i've got|i got|ive got|i have|got|i'm on|im on|on|hitting|fighting|swinging at|taking|i'm holding|holding|stuck on|dealing with|going for|finishing(?: off)?|i'm at) (?:the |this |that |these |those |both |\\d+ |another |all )*(${MOB})s?\\b`).exec(t)) && !/\b(?:got|have) (?:hit|bit)/.test(t)) {
        add('fight', c, m.index, m[0].length, { mob: mobName(m[1]) })
      } else if ((m = /\b(?:i'm |im |still |i am )?(?:swinging|hitting (?:it|him|back|them)|fighting(?: it| back)?|swinging back|in the fight)\b/.exec(t)) && !/\b(?:keep|start|stop|you|not|no)\b/.test(t) && (/^(?:i'm|im|i am|still)/.test(m[0]) || fightContext(prev, ctx))) {
        add('fight', c, m.index, m[0].length, { mob: null })
      } else if ((m = /\b(?:almost|nearly|half) dead\b/.exec(t)) && !/\bi'm|im\b/.test(t)) {
        add('fight', c, m.index, m[0].length, { mob: null, alive: true })
      } else if ((m = /\b(?:i've got|ive got|i got) (?:it|this|this one|these|these ones|them|him|that one|this guy)\b/.exec(t)) && fightContext(`${prev} ${nextC}`, ctx)) {
        add('fight', c, m.index, m[0].length, { mob: null })
      }
    }

    // ── counts ─────────────────────────────────────────────────────────
    const giveCue = /\b(?:gave you|handed you|handed over|yours|at your feet|for you now|to you now|in your hands?|dropped|tossed|went to you)\b/
    const haveCue = new RegExp(`\\b(?:i|i've|ive|we|we've) (?:still |just |only |already |now )*(?:got|have|had|hold|holding|carry|collected|picked up|grabbed|mined|dug)\\b|\\b(?:got|grabbed|holding|carrying|in (?:the|my) (?:bag|pack|hand|hands|inventory|pockets?)|in hand|on me|with me|left|so far|to my name|ready|already|in the bag|still have|still got|down to|sitting on|chopped|collected|done|with)\\b`)
    for (const k of t.matchAll(new RegExp(`\\b(?:(like|about|around|maybe|roughly|almost|nearly) )?(\\d+)(?: of (?:the|your|my|those|them) (?:\\d+ )?)? ?(more )?(${ADJ})(${ITEM})\\b(?! (?:sword|pick|tool|shovel|axe|shelter|hut|box|table|hunt|spot|vein|block|short))`, 'g'))) {
      if (k[3] || /\bmore\b/.test(k[4])) continue
      const before = t.slice(0, k.index), aft = t.slice(k.index + k[0].length)
      if (PLAN_SOFT.test(before) || /\b(?:takes?|costs?|asked|wanted|said|told|for|per|need|short|every|making|getting|going for|mine|find|looking for|the|grabbing|your|cover|chopping|bring|bringing|than|not)\b[^,]*$/.test(before) && !haveCue.test(before.replace(/\bfor\b.*/, '')) || /^ (?:at a time|each|you asked|you wanted|to go\b|per)/.test(aft) || /\bto go\b/.test(aft)) continue
      const it = itemMatcher((/(oak|raw) $/.exec(k[4])?.[0] ?? '') + k[5]) ?? itemMatcher(k[5])
      if (!it) continue
      const approx = !!k[1]
      if (/\b(?:you|you've|you're)(?: have)?(?: already| still)? (?:got|have|holding|had)\b|\b(?:i|we) had\b|\bgot you(?:r)?\b|\bgot us\b/.test(before) || /^ short\b/.test(aft) || /^[^.!?]*\bit is(?=[.!?]|$)/.test(s.slice(c.at))) continue
      if (giveCue.test(t) || /^(?:here|take)\b/.test(t) || /^ to you\b/.test(aft) || (/^ for you\b/.test(aft) && /\b(?:here|there)'?s?\b/.test(before)) || /^ (?:are |is )?(?:all )?yours/.test(aft)) { add('gave', c, k.index, k[0].length, { item: it, n: +k[2], approx, feet: /at your feet/.test(t) }); continue }
      const list = new RegExp(`^(?:(?:ok|okay|alex|yeah|yep|sure|done|so|just|and|only|now|got|still|right|there|that's|here's what i got|all) )*(?:\\d+ ${ADJ}${ITEM}(?: (?:and|plus) )?)+(?: (?:so far|now|done|left|alex|for (?:the|your) \\w+|in all|total|ready|here|in hand|on me|in the bag|already|exactly))*$`).test(t)
      if (haveCue.test(t) || list) add('count', c, k.index, k[0].length, { item: it, n: +k[2], approx, bag: /\b(?:in (?:the|my) (?:bag|pack|inventory|hands?)|in hand|on me|holding|carrying)\b/.test(t), bare: !haveCue.test(t), past: PAST_GOT.test(before) && /\b(?:toss|here's|here are|give|giving|hand|yours|for you|drop)/.test(s), left: /\b(?:left|still|in my|on me|in hand|down to|have|holding|carrying|sitting on|to my name)\b/.test(t) && !/\bgot\b/.test(before) })
    }
    // "Five more to go", "six more", while she gathers.
    if (ctx.work && !/\d/.test(normalise(ctx.heard ?? '').s) && !PLAN_SOFT.test(t) && (m = /^(?:ok |yeah |just |only |still |and |then |about )*(\d+) (?:more|to go)(?: to go| left| to get| after this)?$/.exec(t))) add('togo', c, m.index, m[0].length, { n: +m[1] })
    // "6 in hand", "two left", "3 so far": the item is in the line or the talk before it.
    if ((m = /\b(\d+) (?:in hand|left|so far|in (?:the|my) (?:bag|pack|hands?)|on me|done|down|already)\b/.exec(t)) && !PLAN_SOFT.test(t) && !claims.some((k) => k.nAt <= c.at + m.index && k.nTo > c.at + m.index) && !new RegExp(`${MOB}`).test(t)) {
      const it = lastItem(s.slice(0, c.at + m.index), ctx)
      if (it) add('count', c, m.index, m[0].length, { item: it, n: +m[1], approx: false, inferred: true, left: /left|hand|bag|pack|on me/.test(m[0]) })
    } else if ((m = /\b(?:got|here's|here are|that's) (?:all |your |the |my )*(\d+)$/.exec(t)) && !/\byou got\b/.test(t) && !PLAN_SOFT.test(t)) {
      const it = lastItem(s.slice(0, c.at), ctx)
      if (it) add('count', c, m.index, m[0].length, { item: it, n: +m[1], approx: false, inferred: true, left: false })
    }

    // ── gave / yours / at your feet (no number) ───────────────────────
    if (!PLAN_SOFT.test(t) && !claims.some((k) => k.type === 'gave' && k.nAt >= c.at && k.nAt < c.at + t.length)) {
      if ((m = new RegExp(`\\b(?:gave|handed|tossed|dropped) (?:you |over )+(?:the |a |an |my |your |some |all |that |both )*${ADJ}(${ITEM})?`).exec(t)) || (m = new RegExp(`\\b(?:the |your |my |that |those |these )?(?:(\\d+) )?${ADJ}(${ITEM})(?:'s|'re| is| are|s are)?(?: all| now| already| right| there| down)* (?:yours|at your feet|by your feet|in your (?:hands?|bag)|with you|handed over|over to you|on the ground by you)\\b`).exec(t)) || (m = new RegExp(`\\b(?:it's|its|they're|that's|they are) (?:all |already |right )*(?:yours|at your feet|in your hands?|by your feet)(?: already)?\\b|\\bcheck your feet\\b|\\b(?:the )?rest went to you\\b|\\bwent to you\\b|\\bthere you go\\b`).exec(t)) || (m = new RegExp(`^(?:ok |okay |alright |alex |sure |yeah |right |and |well )*(?:here|here's|here are|there's (?=your|the)|there you go)(?: you go| take)? (?:the |your |my |some |a |all |that |1 |another )*${ADJ}(${ITEM})\\b(?! (?:next|soon|is|are|block|marking))`).exec(t))) {
        const noun = [...m].slice(1).filter((x) => x && !/^\d+$/.test(x)).pop()
        const it = noun ? itemMatcher(noun) : null
        const n = [...m].slice(1).find((x) => /^\d+$/.test(x ?? ''))
        if (!/\bi made\b|^(?:pick|grab|get|take) |\b(?:dock|tree|build|spot|place)\b/.test(t)) add('gave', c, m.index, m[0].length, { item: it, n: n ? +n : null, approx: false, feet: /feet|ground by/.test(m[0]) })
      }
    }

    // ── placed / standing ─────────────────────────────────────────────
    if (!PLAN_SOFT.test(t)) {
      const adv = '(?: already| now| finally| right| all| just| still| back| safely|,)*'
      if ((m = new RegExp(`\\b(?:the |a |my |your |our |that |this )?(${PLACEABLE})(?:'s|'re|s are| is| are| been)?${adv} (?:down|up|placed|set|set up|built|standing|in place|sitting|there|holding|sealed|closed)(?= |$)`).exec(t)) && !/\b(?:not|isn't|aren't|digging|up to|on you|on me|dig|put|in my|on the way|in the bag|in hand|on us)\b/.test(t.slice(m.index)) && !/\b(?:putting|setting|getting|get|not|no|to|digging|with)\b/.test(t.slice(0, m.index))) {
        add('placed', c, m.index, m[0].length, { what: m[1].replace(/s$/, ''), neg: false, near: /by you|your feet|next to you|beside you/.test(t) })
      } else if ((m = new RegExp(`\\b(?:i |i've |just |already )*(?:placed|put down|set down|built|set up|put up|made|dropped) (?:you |us )?(?:the |a |an |my |our |your |that |this |another )*(?:\\w+ )?(${PLACEABLE})\\b`).exec(t)) && !/\bnot|haven't|didn't|made\b/.test(m[0]) && !/^ (?:pile|stash|stack|pick)/.test(t.slice(m.index + m[0].length)) && !/\b(?:not|never|haven't)\b/.test(t)) {
        add('placed', c, m.index, m[0].length, { what: m[1].replace(/s$/, ''), neg: false })
      } else if ((m = /\b(?:i |i've |i already |we |we've )*(?:already )?(?:got|have|put|set|placed) (?:1|one|it|that)(?: already)? (?:down|up|placed|set up|right here|right by|by|here|standing|next to)\b|\b(?:it's|its) (?:already |now )?(?:down|placed|standing|in place)\b/.exec(t)) && !/\b(?:to|can|get|and) (?:put|set|place)\b/.test(t) && placeContext(`${s.slice(0, c.at)} ${nextC}`, ctx)) {
        const w = placeContext(`${s.slice(0, c.at)} ${nextC}`, ctx)
        add('placed', c, m.index, m[0].length, { what: w, neg: false })
      } else if ((m = new RegExp(`\\bno (?:\\w+ )?(crafting table|table|furnace|bed|shelter|roof|walls?|chest|door)\\b(?: (?:yet|here|down|around|in reach|nearby))*`).exec(t)) || (m = new RegExp(`\\b(?:the )?(table|furnace|bed|shelter|roof|walls?) (?:isn't|aren't|ain't|is not|'s not) (?:down|up|placed|built|done|finished|there)\\b`).exec(t))) {
        add('placed', c, m.index, m[0].length, { what: m[1].replace(/s$/, ''), neg: true, reach: /reach|here|nearby|around/.test(m[0]) })
      }
    }

    // ── made / done / nearly ──────────────────────────────────────────
    if (!PLAN_SOFT.test(t)) {
      if ((m = new RegExp(`\\b(?:the |a |my |your |our |that |all )?(?:(\\d+) )?${ADJ}(${ITEM}|shelter|walls?|roof|box|hut)(?:'s|s are| is| are|)?(?: all| finally| now| already| just)* (done|ready(?! to)|made|crafted|finished|complete|out)(?= |$)`).exec(t)) && !/\b(?:almost|nearly|not|isn't|aren't|ain't|soon|gets?|getting|half)\b/.test(t) && !/^(?:out)$/.test(m[3] === 'out' && !/\bout (?:already|now)|ingot|iron/.test(t) ? 'out' : '')) {
        const w = m[2].replace(/s$/, '')
        add(BUILT.test(w) ? 'placed' : 'made', c, m.index, m[0].length, BUILT.test(w) ? { what: w, neg: false } : { item: itemMatcher(m[2]), n: m[1] ? +m[1] : null })
      } else if ((m = new RegExp(`\\b(?:i |i've |just |already |we )*(?:crafted|made|finished|smelted) (?:you |us |my |both )*(?:a |an |the |your |my |1 |another |some )*${ADJ}(${ITEM})\\b`).exec(t)) && !/\b(?:not|never|haven't|didn't|can't)\b/.test(t)) {
        add('made', c, m.index, m[0].length, { item: itemMatcher(m[1]), n: null })
      } else if ((m = /^(?:ok |okay |alex |sure |yeah |yep |there |right |alright |good )*(?:all |it's |its |that's |that is |i'm |im )?(?:all )?done(?: alex| now)?$/.exec(t)) || (m = /^(?:ok |okay |alex )*(?:finished|all set)$/.exec(t))) {
        add('made', c, m.index, m[0].length, { item: null, generic: true })
      } else if ((m = /\b(?:almost|nearly|just about|practically) (?:done|finished|there|on you|to you|with you|back|ready|got it|got them|through|built|up|out)\b/.exec(t)) && !/\bnight|dawn|morning|sun\b/.test(t) && !new RegExp(`\\b${ITEM}\\b`).test(t)) {
        add('almost', c, m.index, m[0].length, {})
      } else if ((m = new RegExp(`\\b(?:the |your |my |our )?(${ITEM})(?:'s|s are| is| are)(?: still| already| all)* (?:crafting|cooking|smelting|baking|melting|in the furnace)\\b`).exec(t)) || (m = /^(?:it's |its |they're |still )*(cooking|smelting)(?: now| away)*$/.exec(t))) {
        add('working', c, m.index, m[0].length, { item: itemMatcher(m[1]), smelt: /cook|smelt|bak|melt|furnace/.test(m[0]) })
      }
    }

    // ── has / holds / has none ────────────────────────────────────────
    if (!PLAN_SOFT.test(t) && !/\bnot (?:going|coming|walking|running)\b/.test(t) && !(/\bno more\b/.test(t) && !/\b(?:left|on me|in my)\b/.test(t))) {
      const inHere = (k) => claims.some((x) => (x.type === 'count' || x.type === 'gave' || x.type === 'made' || x.type === 'placed') && k < x.nTo && k + 1 > x.nAt - 12 && x.nAt >= c.at)
      if ((m = new RegExp(`\\b(?:no|zero|out of|don't have|dont have|haven't got|don't have any) (?:a |an |any |my |the )*${ADJ}(${ITEM})\\b(?! (?:stress|worries|problem|in sight|around|near|nearby|here|close|out here|in reach|for|vein))`).exec(t)) && !/\b(?:table|furnace|bed|chest|door)s?$/.test(m[1]) && !/\b(?:drops?|get|you|eat)\b/.test(t.slice(0, m.index)) && !(/^(?:ok|okay|fine|alright)\b/.test(s) && /^(?:ok |okay |fine |alright )?no \w+(?: then)?$/.test(t)) && !/^no \w+ then$/.test(t)) {
        add('have', c, m.index, m[0].length, { item: itemMatcher(m[1]), neg: true })
      } else if ((m = new RegExp(`\\b(?:the |my |your |that |both |a |some )*${ADJ}(${ITEM})(?:'s|'re|s are| is| are)?(?: still| already| right| here| all| back| safe| now)* (?:in my (?:bag|pack|hands?|inventory|pockets?)|on me|in hand|on my back)\\b`).exec(t)) && !/\b(?:not|isn't|aren't|died|was|were|stay|keep|come)\b|^stick (?!s)/.test(t) && !/\b(?:table|furnace|bed|chest|door|next|1)(?:'s| is) on me/.test(t) && !/\b(?:zombie|skeleton)/.test(m[0])) {
        if (!inHere(c.at + m.index)) add('have', c, m.index, m[0].length, { item: itemMatcher(m[1]), neg: false })
      } else if ((m = new RegExp(`\\b(?:i|i've|ive|we|we've|still)(?: still| just| already| only| finally| do| also)* (?:got|have|hold|holding|carrying|grabbed|picked up|found|kept) (?:a |an |the |my |some |both |that |this |your |another |1 |plenty of |enough |these |all the |those |an? extra )*${ADJ}(${ITEM})\\b(?!-|(?: \\w+)? (?:right here|left to|to pick|to make|to get|on my list)| (?:sword|hunt|box|going up|spot|vein|dig|run|coming|cooking|going|crafting|down|up|to (?:get|find|make|mine)|right (?:by|here)|by|here|next|smelting|in (?:the furnace|reach|mind|sight)|behind|around|near))`).exec(t)) || (m = new RegExp(`^(?:ok |okay |yeah |yep |alex |alright |oh |and )*(?:got|grabbed|picked up|holding|still got|still have) (?:a |an |the |my |some |both |that |your |another |all the |enough )*${ADJ}(${ITEM})\\b(?!-|(?: \\w+)? (?:right here|left to|to pick|to make|to get|on my list)| (?:hunt|box|going up|spot|vein|dig|run|coming|cooking|going|crafting|down|up|right (?:by|here)|by|next|smelting|in (?:the furnace|reach|mind|sight)|behind|around|near))`).exec(t))) {
        if (!inHere(c.at + m.index) && !/\bfound\b/.test(m[0])) add('have', c, m.index, m[0].length, { item: itemMatcher(m[1]), neg: false, got: /\b(?:got|grabbed|picked)\b/.test(m[0]) && !/'ve got|\bive got|\bstill\b|\bhave got/.test(m[0]) })
      } else if ((m = /\b(?:empty hands|my (?:hands|bag|pack|pockets|inventory)(?:'s|'re| is| are)? empty|i'm empty|empty[- ]handed|bare hands|nothing in my (?:bag|hands?|pack))\b/.exec(t))) {
        add('have', c, m.index, m[0].length, { item: null, empty: true, hands: /hands|handed/.test(m[0]), weapon: /bare/.test(m[0]) })
      } else if ((m = new RegExp(`\\bwith (?:a|an|my|the) ${ADJ}(${ITEM})\\b(?= |$)`).exec(t)) && /\b(?:i'm|im|i am|standing|here)\b/.test(t) && !/\bslop|like\b/.test(t) && /sword|axe|pick|bow/.test(m[1])) {
        add('have', c, m.index, m[0].length, { item: itemMatcher(m[1]), neg: false })
      }
    }

    // ── where: with the player ────────────────────────────────────────
    if (!PLAN_SOFT.test(t) && !/\blead (?:the way|on)\b/.test(s) && !(/^(?:right )?(?:here|there)$/.test(t) && /\b(?:making|putting|setting|placing|table|furnace)\b/.test(prev)) && !/\b(?:zombie|skeleton|spider|creeper|drowned|table|furnace|stay|keep|come|stand|bed|mob|one)s?\b/.test(t)) {
      if ((m = /^(?:ok |okay |yeah |yep |yes |hey |alex |well |good |fine |sure |ha |and |honestly |course |then )*(?:i'm |im |i am |still |already |just |right |standing |sitting |parked |staying |glued |always |now |literally |only )*(?:(?:right |standing |up |just |still )*(?:here|there)?(?: still)? ?(?:right )?(?:with|by|beside|next to|behind|near) you|on your heels|at your side|by your side|right (?:here|there))\b/.exec(t)) && !/\bif|got (?:one|it)|already got\b/.test(t)) {
        add('near', c, m.index, m[0].length, { here: !/\byou/.test(m[0]) })
      } else if ((m = /\bstill (?:standing )?(?:right )?here\b/.exec(t))) add('near', c, m.index, m[0].length, { here: true })
      else if ((m = /\b(?:too )?far from you\b/.exec(t)) && /\b(?:i'm|im|i've|ive|drifted|wandered|i)\b/.test(t)) add('near', c, m.index, m[0].length, { far: true })
    }

    // ── distances and directions ──────────────────────────────────────
    if (!PLAN_SOFT.test(t)) {
      const D = '(?:north|south|east|west|northeast|northwest|southeast|southwest)'
      if ((m = new RegExp(`\\b(\\d+) (?:blocks?|m|meters?)\\b(?: (?:away|off|out|from (?:you|me|us|here)|behind you|down|up|${D}|to (?:the|your)|over|ahead|below))?`).exec(t)) && !/\b(?:high|wide|tall|wall|need|wasn't|more|of|back up|takes?|kept|stay|keep|within|walk|walking|walked|pit|deep|step)\b/.test(t) && !new RegExp(`\\b(?:placed|dug|got|have|used|built|mined)\\b`).test(t)) {
        const mob = new RegExp(`\\b(${MOB})s?\\b`).exec(t)?.[1]
        const it = new RegExp(`\\b(tree|${ITEM})s?\\b`).exec(t)?.[1]
        const you = /^(?:only |just |about )?\d+ (?:blocks?|m) (?:out|away|off)$/.test(t) && /\b(?:on you|to you|coming|on my way|with you)$/.test(prev) || /\b(?:you're|youre|you are|from you|behind you|off your|i'm|im|us)\b/.test(t)
        const obj = mob ? { mob: mobName(mob) } : it ? { res: it } : you ? { you: true } : /^(?:\d+|only \d+|about \d+)/.test(t) || /\bit's\b/.test(t) ? prevThing(s.slice(0, c.at)) : null
        if (obj) add('dist', c, m.index, m[0].length, { n: +m[1], ...obj, from: /from you|off your|by you/.test(t) ? 'you' : 'me' })
      } else if ((m = new RegExp(`\\b(tree|${ITEM}|water)s?(?:'s|'re| is| are|s are)?(?: all| just| right| over| out| down| back| past| away| off| further| a bit| up)* (?:to the |over |out |in the )?(${D})\\b`).exec(t))) {
        add('dist', c, m.index, m[0].length, { res: m[1], dir: m[2] })
      } else if ((m = new RegExp(`\\b(?:no|not seeing any|don't see any|can't see any|can't find any|zero) (?:\\w+ )?(tree|${ITEM})s?(?: \\w+)? (?:in sight|around|out here|nearby|near|here|close|anywhere|in reach|over here)\\b|\\bnothing to (chop|mine)\\b`).exec(t)) && !/\b(?:table|furnace)\b/.test(m[0])) {
        add('sight', c, m.index, m[0].length, { res: m[1] ?? (m[2] === 'chop' ? 'tree' : 'stone'), neg: true })
      } else if ((m = new RegExp(`\\b(?:found|spotted|see|i see) (?:some |a |the |your |an |us )*(?:\\w+ )?(tree|iron|coal|stone|copper)s?\\b`).exec(t)) && !/\b(?:haven't|didn't|can't|not|want|never|sword|pick)\b/.test(t)) {
        add('sight', c, m.index, m[0].length, { res: m[1], neg: false })
      }
    }

    // ── in the middle of work ─────────────────────────────────────────
    if (!inQuestion && !PLAN.test(t.replace(/\bnext to\b/, ''))) {
      const V = { mining: 'dig', digging: 'dig', chopping: 'dig', gathering: 'dig', punching: 'dig', collecting: 'dig', grabbing: 'dig', hunting: 'search', building: 'build', sealing: 'build', walling: 'build', crafting: 'craft', making: 'craft', smelting: 'smelt', cooking: 'smelt', walking: 'move', heading: 'move', coming: 'move', running: 'move', going: 'move', following: 'follow', trailing: 'follow', looking: 'search', searching: 'search', exploring: 'search', pillaring: 'dig', climbing: 'move', swimming: 'move', working: 'any', finishing: 'any', eating: 'eat', putting: 'place', placing: 'place', setting: 'place', handing: 'give', tossing: 'give', giving: 'give', bringing: 'bring' }
      if ((m = new RegExp(`^(?:ok |okay |yeah |yep |alex |nah |nope |good |sure |on it |well |honestly |and |now |right |alright |hey |lol )*(?:(i'm|im|i am) )?(?:(still|already|just|almost) )*(?:out )?(${Object.keys(V).join('|')})\\b(?! (?:good|well|great|fine|ok|strong|slow|up with|on (?:me|you)|anywhere|nowhere|dark|light|to be|bomb|can|is|was|done|grudge|disaster|in the dark))`).exec(t)) && (m[1] || m[2] || m[0].length < t.length) && !/\bnot\b/.test(t)) {
        const still = /\bstill|already\b/.test(m[0])
        if (!/\bthe (?:second|moment|minute) i\b/.test(t) && !/\bthen\s*$/.test(s.slice(0, c.at)) && !/^[^.!?]*\bfirst\b/.test(nextC)) add('doing', c, m.index, m[0].length, { verb: V[m[3]], still, toYou: /\b(?:to|for|at|toward|towards|back to) (?:you|u)\b|\bcoming\b|\bheading (?:back|over)$|\bheading back\b/.test(t) ? true : null, mob: new RegExp(MOB).test(t) })
      } else if ((m = /\b(?:on my way|omw)\b/.exec(t)) && !/\byou're|\bif\b/.test(t)) add('doing', c, m.index, m[0].length, { verb: 'move', still: false, toYou: !/\bto the\b/.test(t) || null })
      else if ((m = new RegExp(`\\b(${ITEM})(?:'s|s are| is| are)? on (?:its|the|their) way\\b`).exec(t))) add('doing', c, m.index, m[0].length, { verb: 'give', still: false, toYou: null })
      else if ((m = /\bstill on it\b/.exec(t))) add('doing', c, m.index, m[0].length, { verb: 'any', still: true, toYou: null })
    }
  }
  return claims.sort((a, b) => a.at - b.at)
}

function fightContext(near, ctx) {
  return new RegExp(`\\b${MOB}|\\b(?:swing|sword|fight|hit)`).test(near) || ctx.combat === true || (ctx.calls ?? []).some((c) => c.name === 'attackEntity')
}

function placeContext(near, ctx) {
  const all = `${ctx.heard ?? ''} ${near}`.toLowerCase()
  const hits = [...all.matchAll(/\b(crafting table|table|furnace|bed|door|chest|shelter)\b/g)]
  return hits.length ? hits[hits.length - 1][1] : null
}

/** The last item named before this point: her line, the actions of the turn, then his line. */
function lastItem(before, ctx) {
  const pick = (str) => { const h = [...String(str).matchAll(new RegExp(`\\b(${ITEM})\\b`, 'g'))]; return h.length ? itemMatcher(h[h.length - 1][1]) : null }
  return pick(before) ?? (ctx.work ? itemMatcher(ctx.work.replace(/_/g, ' ')) ?? itemMatcher(ctx.work.split('_').pop()) : null) ?? pick(ctx.prevSay?.toLowerCase() ?? '') ?? pick(ctx.heard?.toLowerCase() ?? '')
}

function prevThing(before) {
  const m = [...before.matchAll(new RegExp(`\\b(${MOB}|tree|${ITEM})s?\\b`, 'g'))].pop()?.[1]
  if (!m) return null
  return new RegExp(`^${MOB}`).test(m) ? { mob: mobName(m) } : { res: m }
}
