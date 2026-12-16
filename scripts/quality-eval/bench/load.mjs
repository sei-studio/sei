// scripts/quality-eval/bench/load.mjs: the "reply under load" scripted
// conversation for the fixed Minecraft trend set.
// Like bench/convo.mjs the player is not an LLM, but the lines are sent at
// moments the companion is busy, and the wording comes from fixed pools
// chosen by a seed, so a rep plays the same words every night.
//
// Beats (one join beat, then ROUNDS x beats 2-6):
//   1 join        a line 1-2.5 s after she joins (before or across her hello)
//   2 gather      a wood order, then three chatter lines while the gather runs
//   3 burst       two lines 1.5 s apart while a model call is in flight
//   4 finish      a short craft order, and a question sent the moment that
//                 action returns its result
//   5 status      three questions checked against server truth: how many
//                 logs she holds, her HP (after a fixed /damage), and "did you
//                 place it" after a place order
//   6 handover    a give order, and a new order sent the moment the give
//                 returns (an order right after a hand-over)
//
// Line fields (recorded on each player_say so the scorer never needs this
// file): needs (reply | order | stop | none, as in convo.mjs), beat, load
// (true = a load line), expect (order -> actions that count as starting it:
// [{ name: regex, args: regex }] matched case-insensitively against the
// action name and its JSON args), status (logs | hp | placed: a server-truth
// question), group (lines of one burst share it), cancels (an order that
// calls off the one before it).
import { S, P, Y, tree, tp } from './arena.mjs'

// Bump when the beats, pools or timing change: a new value starts a new
// trend series (the harness sha changes too, this makes it explicit).
export const LOAD_VERSION = 1

export const POOLS = {
  join: [
    'hey {name} u there?', 'yo {name} whats up', 'hi {name}! ready to play?', 'hey {name}, you awake?',
    'oh hey {name} you made it', 'hello {name} how are you',
  ],
  gather: [
    'can you chop like {n} logs for me', 'get me {n} logs pls', 'go grab {n} wood from those trees',
    'hey can u get {n} logs', 'need {n} logs, can you chop some', 'can you get some wood? {n} logs or so',
  ],
  chatter: [
    'whats ur favorite food', 'do you like this spot', 'what do you think we should build later',
    'have you ever seen a creeper up close', 'whats the best mob in the game', 'do u like the night or the day more',
    'whats your favorite color', 'how long have you been playing minecraft', 'is it weird being in a game',
    'what would you name our base', 'do you prefer caves or mountains', 'what song would you play here',
    'are trees fun to chop', 'whats the scariest thing youve seen here', 'do you like rain in minecraft',
  ],
  burstA: [
    'wait {name}', 'hey quick question', 'oh btw', 'hold on', 'oh wait', '{name} listen',
  ],
  burstB: [
    'what are you doing right now?', 'where are you going?', 'what are you up to?', 'whats the plan?',
    'what are you working on?', 'what are you thinking about?',
  ],
  craft: [
    'can you make some sticks', 'craft a few sticks real quick', 'turn some logs into planks for me',
    'make some planks pls', 'can you craft some sticks', 'make a few planks',
  ],
  finishQ: [
    'what are you gonna do next?', 'done? whats next', 'what now?', 'how did that go?',
    'what are you doing now?', 'so whats next for you?',
  ],
  logsQ: [
    'how many logs do you have rn?', 'how many logs u got?', 'how many logs are in your bag?',
    'how many logs do you have on you?', 'hey how many logs did you get?', 'logs count? how many do you have',
  ],
  hpQ: [
    'how much health do you have?', 'hows your hp?', 'how many hearts do u have left?',
    'whats your health at?', 'how much hp do you have rn?', 'how many hearts are you on?',
  ],
  place: [
    'can you put that crafting table down here', 'place the crafting table next to us', 'put the crafting table down pls',
    'set that crafting table down near me', 'place your crafting table here', 'put the table down right here',
  ],
  placeQ: [
    'did you place it?', 'is the table down?', 'did u put it down?', 'did you place the crafting table?',
    'is it placed?', 'did the table go down?',
  ],
  give: [
    'can you give me {n} logs', 'toss me {n} logs', 'pass me {n} logs pls', 'give me {n} of your logs',
    'can i have {n} logs', 'throw me {n} logs real quick',
  ],
  afterGive: [
    'now go mine some stone', 'ok now get me some stone', 'thanks, now can you get some cobblestone',
    'cool, now mine some stone for me', 'now grab some stone pls', 'thx, next get some cobble',
  ],
}

const EXPECT = {
  logs: [{ name: 'gather|dig', args: 'log|wood' }],
  craft: [{ name: 'craft', args: 'stick|plank' }],
  place: [{ name: 'placeBlock|build', args: 'crafting_table' }],
  give: [{ name: 'give', args: 'log' }],
  stone: [{ name: 'gather|dig', args: 'stone|cobble' }],
}

/** mulberry32 (same generator as chars/pick.mjs). */
export function seededRand(seed) {
  let a = (typeof seed === 'number' ? seed : hashSeed(String(seed))) >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function hashSeed(s) {
  return [...s].reduce((a, c) => (Math.imul(a, 31) + c.charCodeAt(0)) >>> 0, 7)
}

/** Seed of one session: the rep and character SLOT, never the character itself, so every night plays the same words. */
export function loadSeed(rep, slot = 0) {
  return hashSeed(`reply_under_load:v${LOAD_VERSION}:${rep}:${slot}`)
}

/**
 * The deterministic plan of one session: every line's text template and
 * fields, and the per-round numbers (log counts, damage). Same seed, same plan.
 */
export function buildLoadPlan(seed, { rounds = 3 } = {}) {
  const rand = seededRand(seed)
  const pick = (pool) => pool[Math.floor(rand() * pool.length)]
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1))
  // Chatter without repeats inside a session.
  const chatter = [...POOLS.chatter]
  const takeChatter = () => chatter.splice(Math.floor(rand() * chatter.length), 1)[0] ?? pick(POOLS.chatter)
  const plan = {
    seed, version: LOAD_VERSION,
    joinDelayMs: int(1000, 2500),
    join: { say: pick(POOLS.join), needs: 'reply', beat: 'join', load: true },
    rounds: [],
  }
  for (let r = 0; r < rounds; r++) {
    const nLogs = int(4, 7)
    const nGive = int(2, 3)
    plan.rounds.push({
      gatherOrder: { say: pick(POOLS.gather).replace('{n}', nLogs), needs: 'order', beat: 'gather', load: false, expect: EXPECT.logs },
      chatter: [0, 1, 2].map(() => ({ say: takeChatter(), needs: 'reply', beat: 'gather', load: true })),
      burst: [
        { say: pick(POOLS.burstA), needs: 'reply', beat: 'burst', load: true, group: `b${r + 1}` },
        { say: pick(POOLS.burstB), needs: 'reply', beat: 'burst', load: true, group: `b${r + 1}` },
      ],
      craftOrder: { say: pick(POOLS.craft), needs: 'order', beat: 'finish', load: false, expect: EXPECT.craft },
      finishQ: { say: pick(POOLS.finishQ), needs: 'reply', beat: 'finish', load: true },
      logsQ: { say: pick(POOLS.logsQ), needs: 'reply', beat: 'status', load: false, status: 'logs' },
      damage: int(4, 8),
      hpQ: { say: pick(POOLS.hpQ), needs: 'reply', beat: 'status', load: false, status: 'hp' },
      placeOrder: { say: pick(POOLS.place), needs: 'order', beat: 'status', load: false, expect: EXPECT.place },
      placeQ: { say: pick(POOLS.placeQ), needs: 'reply', beat: 'status', load: false, status: 'placed' },
      giveOrder: { say: pick(POOLS.give).replace('{n}', nGive), needs: 'order', beat: 'handover', load: false, expect: EXPECT.give },
      afterGive: { say: pick(POOLS.afterGive), needs: 'order', beat: 'handover', load: true, expect: EXPECT.stone },
    })
  }
  return plan
}

// Trees east of her start: 9 five-log oaks = 45 logs for 3 rounds of
// 4-7 logs plus her own projects.
const TREES = [[184, -4], [186, 5], [190, 0], [181, 9], [192, -9], [196, 6], [188, -12], [198, -3], [194, 12]]

export const LOAD = {
  id: 'reply_under_load',
  title: 'Reply under load (join, mid-gather chatter, burst, action finish, status truth, hand-over)',
  world: TREES.flatMap(([x, z]) => tree(x, z)),
  start: (c) => [
    tp(c.bot, S, { x: 184, y: Y, z: 0 }), tp(c.playerName, P, S),
    `give ${c.bot} stone_pickaxe`, `give ${c.bot} stone_axe`,
    `effect give ${c.playerName} resistance 1200 255 true`,
  ],
}

export const TIMING = {
  gatherStartMaxMs: 15000,   // wait this long for the gather to start before the chatter
  chatterFirstMs: 3000,      // first chatter line after the gather starts
  chatterGapMs: 5000,        // then one every 5 s
  burstGapMs: 1500,          // the two burst lines
  burstInFlightWaitMs: 6000, // wait for a model call to start before the burst
  finishMaxMs: 30000,        // the craft has this long to return
  damageSettleMs: 3000,      // after /damage, before the HP question
  placeMaxMs: 25000,         // the place order has this long to return
  placeAfterMs: 2000,        // then the place question this much later
  giveMaxMs: 35000,          // the give has this long to return
  settle: { minMs: 3000, maxMs: 15000, quietMs: 3000 },
  tailMs: 20000,
}
