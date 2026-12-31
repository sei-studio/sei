import { describe, it, expect } from 'vitest'
import {
  eventAddendum, worldPrimer, DST_BASELINE, DST_BASELINE_CAPS, dstBaseline, ACTION_DESCRIPTIONS, ACTION_DESCRIPTIONS_CAPS, describeAction, ALERT_HINTS,
  CAPABILITY_PARAGRAPH, CAPABILITY_PARAGRAPH_CAPS, capabilityParagraph, ACTION_RULES, ACTION_RULES_CAPS, actionRules, SESSION_END_CLAUSE,
} from './prompts.js'
import { createDefaultRegistry } from './registry.js'
import { createObservationState, createHandleRegistry } from './protocol.js'
import { EventEmitter } from 'node:events'

describe('DST prompts', () => {
  it('261212: follow, catch-up and host-ghost addenda give facts and the job, never a line, no em dash', () => {
    const texts = [
      eventAddendum('sei:attacked', { attackerKind: 'reflex', survivalKind: 'moved', player: 'Steve', caves: true, carried: 3, expected: 3 }),
      eventAddendum('sei:attacked', { attackerKind: 'reflex', survivalKind: 'moved', player: 'Steve', caves: false, carried: 1, expected: 3 }),
      eventAddendum('sei:attacked', { attackerKind: 'reflex', survivalKind: 'caughtup', player: 'Steve' }),
      eventAddendum('sei:attacked', { attackerKind: 'reflex', survivalKind: 'hostghost', player: 'Steve' }),
      eventAddendum('sei:attacked', { attackerKind: 'reflex', survivalKind: 'hostrevived', player: 'Steve' }),
    ]
    expect(texts[0]).toMatch(/followed Steve down into the caves.*Everything you carried came along.*dark/)
    expect(texts[1]).toMatch(/back up to the surface.*2 of the things you carried did not make it/)
    expect(texts[2]).toMatch(/fell far behind Steve/)
    expect(texts[3]).toMatch(/Steve just died and is a ghost.*telltale heart/)
    expect(texts[4]).toMatch(/Steve is alive again/)
    for (const t of texts) {
      expect(t).not.toMatch(/\u2014/)
      expect(t).not.toMatch(/\{\w+\}/)
    }
  })

  it('says how long a night is where she decides whether they are leaving', () => {
    expect(SESSION_END_CLAUSE).toMatch(/quit_game/)
    expect(SESSION_END_CLAUSE).toMatch(/A night here is only a few minutes long/)
  })

  it('keeps the say() contract and describes every registered verb', () => {
    expect(DST_BASELINE).toMatch(/Others cannot see your text output by default/)
    expect(DST_BASELINE).toMatch(/say\(\)/)
    expect(DST_BASELINE).toMatch(/Don't Starve Together/)
    // With a 0.3.0 helper the registry is the full set (give included).
    const link = { events: new EventEmitter(), state: createObservationState(), handles: createHandleRegistry(), body: {}, playerName: () => null, send: async () => '', hasCaps: true }
    const reg = createDefaultRegistry({ link })
    for (const name of reg.list()) expect(ACTION_DESCRIPTIONS[name], name).toBeTruthy()
    for (const name of Object.keys(ACTION_DESCRIPTIONS)) expect(reg.list(), name).toContain(name)
  })

  it('names give in the tool list only for a 0.3.0 helper', () => {
    expect(dstBaseline(false)).toBe(DST_BASELINE)
    expect(dstBaseline(true)).toBe(DST_BASELINE_CAPS)
    expect(DST_BASELINE).not.toMatch(/\bgive\b/)
    expect(DST_BASELINE_CAPS).toMatch(/drop, give\)/)
    expect(DST_BASELINE_CAPS).not.toContain('{tools}')
  })

  it('describes the habits and the planning split only for a 0.3.0 helper', () => {
    expect(capabilityParagraph(false)).toBe(CAPABILITY_PARAGRAPH)
    expect(capabilityParagraph(true)).toBe(CAPABILITY_PARAGRAPH_CAPS)
    expect(CAPABILITY_PARAGRAPH_CAPS).toMatch(/Late in dusk it makes a torch/)
    expect(CAPABILITY_PARAGRAPH_CAPS).toMatch(/What the habits cannot do is plan/)
    expect(CAPABILITY_PARAGRAPH_CAPS).toMatch(/your_habits/)
    expect(CAPABILITY_PARAGRAPH_CAPS).toMatch(/heads_up/)
    expect(actionRules(false)).toBe(ACTION_RULES)
    expect(actionRules(true)).toBe(ACTION_RULES_CAPS)
    expect(ACTION_RULES_CAPS).toMatch(/give\(item\)/)
  })

  it('states the real recipes, and that chopping needs an axe on either helper', () => {
    const all = [worldPrimer(''), ACTION_RULES, ACTION_RULES_CAPS, CAPABILITY_PARAGRAPH_CAPS, ...Object.values(ACTION_DESCRIPTIONS_CAPS)].join('\n')
    expect(all).not.toMatch(/3 logs/)
    expect(all).toMatch(/3 grass \+ 2 logs/)
    // An older helper does not equip tools for the model.
    expect(describeAction('chop')).toMatch(/Equip an axe first; chopping bare-handed does nothing/)
    expect(describeAction('chop', false)).toBe(ACTION_DESCRIPTIONS.chop)
    // 0.3.0 equips the axe itself, still needs one, and keeps the torch in the dark.
    expect(describeAction('chop', true)).toMatch(/needs an axe in your inventory, which your body equips for you; without one the chop fails/)
    expect(describeAction('chop', true)).toMatch(/keeps the torch in hand/)
    expect(describeAction('give', true)).toMatch(/by exact name/)
    // 261212 review: the ghost note only for a helper that can revive (0.3.4+).
    expect(describeAction('give', true)).not.toMatch(/telltale heart/)
    expect(describeAction('give', true, true)).toMatch(/ghost can only take a telltale heart/)
    expect(describeAction('chop', true, true)).not.toMatch(/telltale/)
    expect(describeAction('goTo', true)).toBe(ACTION_DESCRIPTIONS.goTo)
    // T814: following is on from the start, so waiting is the unfollow call.
    expect(describeAction('unfollow', true, true, true, true)).toMatch(/goes with them on its own until you call this.*wait or stay.*Call follow to go with them again/)
  })

  it('words alert hints as information, not orders', () => {
    for (const [k, v] of Object.entries(ALERT_HINTS)) {
      expect(v, k).not.toMatch(/\b(now|Tell the player|Say one short line|Talk it over)\b/)
      expect(v, k).not.toMatch(/^(Get|Cool|Pick|Food comes first)/)
    }
  })

  it('keeps the model-facing prose free of em dashes', () => {
    const all = [DST_BASELINE_CAPS, CAPABILITY_PARAGRAPH_CAPS, ACTION_RULES_CAPS, ...Object.values(ACTION_DESCRIPTIONS),
      eventAddendum('sei:idle', { reason: 'alert', alert: 'dusk_no_light', text: 'x' }, { hasCaps: true }),
      eventAddendum('sei:attacked', { attackerKind: 'defend', attackerLabel: 'spider' }, { hasCaps: true })].join('\n')
    expect(all).not.toContain('\u2014')
  })

  it('a hit by the darkness names Charlie, says running does not help, and counts the torch', () => {
    const caps = { hasCaps: true }
    const hit = { attackerKind: 'mob', attackerLabel: 'the darkness', darkness: true, healthPct: 0.33 }
    const partial = eventAddendum('sei:attacked', { ...hit, torchNeed: { grass: 0, twigs: 1, haveGrass: 2, haveTwigs: 1 } }, caps)
    expect(partial).toMatch(/^Interrupted: the darkness hit you \(33% health left\)\. That is Charlie/)
    expect(partial).toMatch(/running from it does not help/)
    expect(partial).toMatch(/you carry 2 grass and 1 twigs, so get 1 twig now/)
    expect(partial).toMatch(/Your body makes and lights the torch the moment you have them/)
    expect(partial).not.toMatch(/flee\(\)/)
    expect(partial).not.toContain('\u2014')
    expect(eventAddendum('sei:attacked', { ...hit, torchNeed: { grass: 2, twigs: 2, haveGrass: 0, haveTwigs: 0 } }, caps)).toMatch(/so get 2 grass and 2 twigs now/)
    expect(eventAddendum('sei:attacked', { ...hit, torchNeed: { grass: 0, twigs: 0, haveGrass: 3, haveTwigs: 2 } }, caps)).toMatch(/your body is making it now/)
    expect(eventAddendum('sei:attacked', { ...hit, torchNeed: { grass: 1, twigs: 0, haveGrass: 1, haveTwigs: 2 } })).toMatch(/Then craft\(torch\) and equip it/)
    // A monster still gets the monster text.
    expect(eventAddendum('sei:attacked', { attackerKind: 'mob', attackerLabel: 'hound', healthPct: 0.5 }, caps)).toMatch(/call flee\(\)/)
  })

  it('0.3.0 event prose: defend, alerts as wakes and as idle nudges, a hopeless dark, habit-aware idle', () => {
    const caps = { hasCaps: true }
    expect(eventAddendum('sei:attacked', { attackerKind: 'defend', attackerLabel: 'spider', player: 'Steve' }, caps)).toMatch(/spider went for Steve, and your body is fighting it/)
    expect(eventAddendum('sei:attacked', { attackerKind: 'reflex', survivalKind: 'alert', alert: 'starving', alertText: 'you are starving (hunger 9%) and carry nothing you can eat' }, caps))
      .toMatch(/^Heads up: you are starving .*Berries and carrots are the quickest food/)
    expect(eventAddendum('sei:attacked', { attackerKind: 'reflex', survivalKind: 'dark', phase: 'night' }, caps)).toMatch(/nothing to make light with/)
    expect(eventAddendum('sei:attacked', { attackerKind: 'reflex', survivalKind: 'dark', phase: 'night' })).toMatch(/AUTOMATICALLY walking toward/)
    const nudge = eventAddendum('sei:idle', { quietMs: 5000, reason: 'alert', alert: 'player_hungry_2001', text: 'Steve is hungry (20%)' }, caps)
    expect(nudge).toMatch(/Your body handles light, fuel, eating and healing/)
    expect(nudge).toMatch(/Heads up: Steve is hungry \(20%\)\. give\(\) can hand them food you carry/)
    expect(eventAddendum('sei:idle', { quietMs: 5000, reason: 'alert', alert: 'season_autumn_19', text: 'winter starts in 2 days' }, caps)).toMatch(/Winter calls for a warm hat/)
    expect(eventAddendum('sei:idle', { quietMs: 5000, reason: 'phase_change', phase: 'dusk', day: 2 }, caps)).toMatch(/makes a torch late in dusk/)
    expect(eventAddendum('sei:idle', { quietMs: 5000 })).not.toMatch(/Your body handles/)
  })

  it('appends the chosen survivor to the primer', () => {
    expect(worldPrimer('')).toMatch(/darkness kills/i)
    expect(worldPrimer('You are playing as Wigfrid.')).toMatch(/\n\nYou are playing as Wigfrid\.$/)
    expect(CAPABILITY_PARAGRAPH).toMatch(/Reflexes run in your body/)
    expect(CAPABILITY_PARAGRAPH_CAPS).toMatch(/survival habits that run without you/)
    expect(ACTION_RULES).toMatch(/gather\(item, count\)/)
  })

  it('is the only source of event prose: idle, loop end, hits, reflexes, dark, death, unknown', () => {
    expect(eventAddendum('sei:idle', { quietMs: 45_000 })).toMatch(/quiet for about 45s/)
    expect(eventAddendum('sei:idle', { quietMs: 120_000, reason: 'phase_change', phase: 'dusk', day: 4 })).toMatch(/changed to dusk \(day 4\).*fire ready/)
    expect(eventAddendum('sei:loop_end', {})).toMatch(/LOOP END/)
    expect(eventAddendum('sei:attacked', { attackerLabel: 'spider', attackerKind: 'mob', healthPct: 0.7 })).toMatch(/spider hit you \(70% health left\)/)
    expect(eventAddendum('sei:attacked', { attackerLabel: 'Steve', attackerKind: 'player' })).toMatch(/never attack players/)
    expect(eventAddendum('sei:attacked', { attackerLabel: 'hound', attackerKind: 'reflex', survivalKind: 'critical_retreat' })).toMatch(/AUTOMATICALLY backing away/)
    expect(eventAddendum('sei:attacked', { attackerKind: 'reflex', survivalKind: 'dark', phase: 'night' })).toMatch(/it is night/)
    expect(eventAddendum('sei:attacked', { attackerKind: 'reflex', survivalKind: 'ate', item: 'berries' })).toMatch(/ate berries/)
    expect(eventAddendum('sei:death', { pos: { x: 3.4, z: -9.6 }, lastAttack: { label: 'spider' } })).toMatch(/last thing that hit you was spider.*around 3,-10/)
    expect(eventAddendum('sei:enterdark', { phase: 'dusk' })).toMatch(/darkness \(dusk\)/)
    expect(eventAddendum('sei:something_else', {})).toBe('')
  })
})

describe('DST death turn after a respawn (261104)', () => {
  const base = { pos: { x: 3.4, z: -9.6 }, lastAttack: { label: 'Spider' } }
  it('respawned: names the cause, the player and the drop spot, asks for say() + remember()', () => {
    const t = eventAddendum('sei:death', { ...base, detail: { outcome: 'respawned', cause: 'Charlie in the darkness', respawns: 1, respawnsLeft: 2, player: 'Steve' } })
    expect(t).toMatch(/killed by Charlie in the darkness; the last thing that hit you was Spider/)
    expect(t).toMatch(/fresh body next to Steve/)
    expect(t).toMatch(/around 3,-10/)
    expect(t).toMatch(/say\(\)/)
    expect(t).toMatch(/remember\(\)/)
    expect(t).not.toMatch(/once more|last comeback/)
    expect(t).not.toMatch(/\u2014/)
    expect(t).not.toMatch(/\{\w+\}/)
  })

  it('respawned: warns when one comeback or none is left', () => {
    const one = eventAddendum('sei:death', { ...base, detail: { outcome: 'respawned', cause: 'starvation', respawns: 2, respawnsLeft: 1, player: 'Steve' } })
    expect(one).toMatch(/once more this session/)
    const none = eventAddendum('sei:death', { ...base, detail: { outcome: 'respawned', cause: 'starvation', respawns: 3, respawnsLeft: 0, player: 'Steve' } })
    expect(none).toMatch(/last comeback this session/)
  })

  it('final: says why she is not coming back, cap or bad spot', () => {
    const cap = eventAddendum('sei:death', { ...base, detail: { outcome: 'final', reason: 'cap', cause: 'freezing', respawns: 3, respawnsLeft: 0, player: 'Steve' } })
    expect(cap).toMatch(/not coming back this session: you already came back 3 times, which is the limit/)
    expect(cap).toMatch(/goodbye to Steve/)
    const bad = eventAddendum('sei:death', { ...base, detail: { outcome: 'final', reason: 'bad_spot', cause: null, respawns: 2, player: null } })
    expect(bad).toMatch(/twice in a row, so this spot is too dangerous/)
    expect(bad).toMatch(/the last thing that hit you was Spider/)
    expect(bad).toMatch(/goodbye to the player/)
    for (const t of [cap, bad]) {
      expect(t).not.toMatch(/\u2014/)
      expect(t).not.toMatch(/\{\w+\}/)
    }
  })
})

describe('DST tool descriptions for a 0.3.5 helper', () => {
  it('describes the crock pot, collecting and the sleep that holds only when the helper does them', async () => {
    const { describeAction, ACTION_DESCRIPTIONS_STATIONS } = await import('./prompts.js')
    expect(describeAction('cook', true, true, true)).toContain('crock pot')
    expect(describeAction('cook', true, true, false)).not.toContain('crock pot')
    expect(describeAction('pick', true, true, true)).toContain('ready')
    expect(describeAction('sleep', true, true, true)).toContain('until your next action')
    expect(describeAction('give', true, true, true)).toContain('telltale heart')
    for (const text of Object.values(ACTION_DESCRIPTIONS_STATIONS)) expect(text).not.toMatch(/[—–]/)
  })
})

describe('T767: what dropped, fight facts, and the 0.3.8 flee/follow wording', () => {
  const base = { pos: { x: 90.2, z: 278.4 } }
  const plain = (t) => {
    expect(t).not.toMatch(/[—–]/)
    expect(t).not.toMatch(/\{\w+\}/)
  }
  it('a body that carried nothing is told nothing was left behind, with no fetch suggestion', () => {
    const t = eventAddendum('sei:death', { ...base, detail: { outcome: 'respawned', cause: 'Hound', respawnsLeft: 2, player: 'Mika', dropped: [] } })
    expect(t).toMatch(/You had nothing on you when you died, so nothing was left behind\./)
    expect(t).not.toMatch(/dropped where you fell|90,278|go get them/)
    plain(t)
  })
  it('a body that carried things gets the list, the spot and how far it is', () => {
    const t = eventAddendum('sei:death', { ...base, detail: { outcome: 'respawned', cause: 'Hound', player: 'Mika', dropped: [{ item: 'log', qty: 4 }, { item: 'axe', qty: 1 }], dropDist: 37 } })
    expect(t).toMatch(/What you had on you dropped where you fell, around 90,278, about 37m from where you are now: log x4, axe\./)
    expect(t).toMatch(/you can go get them/)
    plain(t)
  })
  it('an unknown load (no observation) keeps the old hedge, and final deaths use the same facts', () => {
    const t = eventAddendum('sei:death', { ...base, detail: { outcome: 'respawned', player: 'Mika' } })
    expect(t).toMatch(/Whatever you carried dropped where you fell, around 90,278\./)
    const fin = eventAddendum('sei:death', { ...base, detail: { outcome: 'final', reason: 'cap', respawns: 3, player: 'Mika', dropped: [] } })
    expect(fin).toMatch(/nothing was left behind/)
    plain(fin)
    plain(eventAddendum('sei:death', { ...base, detail: { dropped: [{ item: 'torch', qty: 1 }] } }))
  })
  it('T814: a 0.3.9 hit says what her body does, and nothing of a stand with three on her', () => {
    const hit = (onHer) => eventAddendum('sei:attacked', { attackerLabel: 'hound', attackerKind: 'mob', healthPct: 0.6, faster: true, onHer }, { hasCaps: true, keepUp: true, stand: true })
    expect(hit(1)).toMatch(/your body hits back on its own, or runs to the player when there are too many of them/)
    expect(hit(1)).not.toMatch(/reflexes are already hitting back/)
    expect(hit(2)).toMatch(/Standing your ground or getting to the player is what ends it/)
    expect(hit(3)).toMatch(/Getting to the player is what ends it/)
    expect(hit(3)).not.toMatch(/standing your ground/i)
    const low = eventAddendum('sei:attacked', { attackerLabel: 'hound', attackerKind: 'reflex', survivalKind: 'critical_retreat', retreatTo: 'Mika', faster: true }, { hasCaps: true, keepUp: true, stand: true })
    expect(low).not.toMatch(/standing your ground/i)
    plain(hit(3))
  })

  it('a 0.3.8 hit carries the facts: faster threat, no weapon, axe makings', () => {
    const t = eventAddendum('sei:attacked', { attackerLabel: 'hound', attackerKind: 'mob', healthPct: 0.6, faster: true, weapon: { armed: false, axeMakings: true } }, { hasCaps: true, keepUp: true })
    expect(t).toMatch(/The hound runs as fast as you or faster, so running away does not shake it/)
    expect(t).toMatch(/craft\(axe\) makes an axe right away/)
    expect(t).toMatch(/call flee\(\) \(your body runs to the player when they are close\)/)
    expect(t).not.toMatch(/goTo the player/)
    plain(t)
    const bare = eventAddendum('sei:attacked', { attackerLabel: 'spider', attackerKind: 'mob', healthPct: 0.9, weapon: { armed: false, axeMakings: false } }, { hasCaps: true, keepUp: true })
    expect(bare).not.toMatch(/no weapon|fists|runs as fast/)
    const armed = eventAddendum('sei:attacked', { attackerLabel: 'spider', attackerKind: 'mob', healthPct: 0.9, weapon: { armed: true, axeMakings: false } }, { hasCaps: true, keepUp: true })
    expect(armed).not.toMatch(/weapon|axe/)
  })
  it('an older helper keeps the old hit and retreat text', () => {
    const t = eventAddendum('sei:attacked', { attackerLabel: 'hound', attackerKind: 'mob', healthPct: 0.6, faster: true }, { hasCaps: true })
    expect(t).toMatch(/call flee\(\) and goTo the player or a fire/)
    const r = eventAddendum('sei:attacked', { attackerLabel: 'hound', attackerKind: 'reflex', survivalKind: 'critical_retreat', retreatTo: 'Mika' }, { hasCaps: true })
    expect(r).toMatch(/backing away/)
  })
  it('a 0.3.8 retreat to the player says so and does not ask for a goTo', () => {
    const t = eventAddendum('sei:attacked', { attackerLabel: 'hound', attackerKind: 'reflex', survivalKind: 'critical_retreat', retreatTo: 'Mika', faster: true, weapon: { armed: false, axeMakings: false } }, { hasCaps: true, keepUp: true })
    expect(t).toMatch(/AUTOMATICALLY running to Mika/)
    expect(t).toMatch(/a goTo now pulls against it/)
    expect(t).toMatch(/runs as fast as you or faster/)
    plain(t)
    // No player to run to: the old backing-away text.
    const away = eventAddendum('sei:attacked', { attackerLabel: 'hound', attackerKind: 'reflex', survivalKind: 'critical_retreat' }, { hasCaps: true, keepUp: true })
    expect(away).toMatch(/backing away/)
  })
  it('T814: low on health beside the player with a hound on her, the text says the body stands and fights', () => {
    const t = eventAddendum('sei:attacked', { attackerLabel: 'hound', attackerKind: 'reflex', survivalKind: 'critical_retreat', retreatTo: 'Mika', faster: true, stand: true, weapon: { armed: false, axeMakings: true } }, { hasCaps: true, keepUp: true })
    expect(t).toMatch(/your body stays beside Mika and AUTOMATICALLY fights it there/)
    expect(t).toMatch(/craft\(axe\)/)
    expect(t).not.toMatch(/Do NOT fight|running to/)
    expect(t.match(/as fast as you/g)).toHaveLength(1)
    plain(t)
  })
  it('describes follow and flee by what a 0.3.8 body does', async () => {
    const { ACTION_DESCRIPTIONS_KEEPUP } = await import('./prompts.js')
    expect(describeAction('follow', true, true, true, true)).toMatch(/your body stops and goes with them/)
    expect(describeAction('follow', true, true, true, false)).toMatch(/Persists through other actions/)
    expect(describeAction('flee', true, true, true, true)).toMatch(/runs to the player you follow/)
    expect(describeAction('flee', true, true, true, true)).not.toMatch(/stays and fights/)
    // 0.3.9: beside the player, with only one or two on her, it is a stand.
    expect(describeAction('flee', true, true, true, true, true)).toMatch(/only one or two monsters on you, your body stays and fights the fast one there/)
    plain(describeAction('flee', true, true, true, true, true))
    expect(describeAction('cook', true, true, true, true)).toContain('crock pot')
    for (const text of Object.values(ACTION_DESCRIPTIONS_KEEPUP)) plain(text)
  })
})

describe('T767: the moved turn says what light she has in the caves', () => {
  const moved = (light) => eventAddendum('sei:attacked', { attackerKind: 'reflex', survivalKind: 'moved', player: 'Mika', caves: true, light })
  it('no light and short of a torch: says what is short and to stay by the player', () => {
    const t = moved({ hasLight: false, torchMakings: false, needGrass: 2, needTwigs: 1 })
    expect(t).toMatch(/you are short 2 grass and 1 twig\)/)
    expect(t).toMatch(/Tell Mika you have no light, and ask whether they have one; if they do, stay right beside them\./)
    expect(t).not.toMatch(/while they have a light/)
    expect(t).not.toMatch(/[—–]|\{\w+\}/)
  })
  it('T814: with no light in the caves, the turn says the way out; with one it does not', () => {
    const UP = /plenty of grass and twigs for torches up on the surface, and the way out is the stairs back up\. While you follow (Mika|the player), your body goes up with them when they take the stairs\. So if neither of you has a light, suggest going back up together/
    const none = { hasLight: false, torchMakings: false, needGrass: 2, needTwigs: 1 }
    const lit = { hasLight: true, torchMakings: false, needGrass: 2, needTwigs: 2 }
    const makings = { hasLight: false, torchMakings: true, needGrass: 0, needTwigs: 0 }
    expect(moved(none)).toMatch(UP)
    for (const l of [lit, makings, null]) expect(moved(l)).not.toMatch(/stairs|surface/)
    // Charlie's hit: only in the caves, and only while short of a torch.
    const hit = (caves, grass) => eventAddendum('sei:attacked', { attackerKind: 'mob', attackerLabel: 'the darkness', darkness: true, healthPct: 0.5, caves, torchNeed: { grass, twigs: 0, haveGrass: 2 - grass, haveTwigs: 2 } }, { hasCaps: true, keepUp: true })
    expect(hit(true, 2)).toMatch(UP)
    expect(hit(true, 0)).not.toMatch(/surface/)
    expect(hit(false, 2)).not.toMatch(/surface/)
    // Back in a fresh body down there.
    const back = (detail) => eventAddendum('sei:death', { detail: { outcome: 'respawned', player: 'Mika', dropped: [], ...detail } })
    expect(back({ caves: true, light: none })).toMatch(UP)
    expect(back({ caves: true, light: lit })).not.toMatch(/surface/)
    expect(back({})).not.toMatch(/surface|caves/)
    for (const t of [moved(none), hit(true, 2), back({ caves: true, light: none })]) expect(t).not.toMatch(/[—–]|\{\w+\}|  /)
  })
  it('a light, or the makings, or no observation', () => {
    expect(moved({ hasLight: true, torchMakings: false, needGrass: 2, needTwigs: 2 })).toMatch(/You carry a light/)
    expect(moved({ hasLight: false, torchMakings: true, needGrass: 0, needTwigs: 0 })).toMatch(/makes and lights one/)
    expect(moved(null)).toMatch(/stay close to a light/)
    expect(eventAddendum('sei:attacked', { attackerKind: 'reflex', survivalKind: 'moved', player: 'Mika', caves: false })).not.toMatch(/dark/)
  })
})
