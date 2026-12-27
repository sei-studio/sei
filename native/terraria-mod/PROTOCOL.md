# Sei companion mod protocol (Terraria)

Protocol version 1. The same transport as the Stardew Valley mod.

## Transport

- The mod listens on `localhost` (and `127.0.0.1` off Windows) on the first
  free port of `port .. port+4` (default 27460). The port and a random token
  live in `<tModLoader save folder>/SeiCompanion/link.json`, written by the
  Sei app before the game starts:
  `{"port": 27460, "token": "<hex>"}`.
- `GET /hello` needs no token and answers
  `{mod, version, protocol, game:"terraria", terraria, tml, port, role, world, pid}`.
  `role` is `single`, `server` (a dedicated server or a hosted world) or
  `client` (the game joined someone else's server; the companion cannot
  spawn there). `world` is `{loaded, name, uniqueId, worldId, hardmode, players, companions}`.
- `GET /ws?token=<token>` upgrades to a WebSocket (401 on a bad token).
  Frames are JSON objects, one per line (NDJSON), each with `t` (type) and,
  for requests, `id`.

## Requests (bot to mod)

Every request is answered by `{t:"result", id, ok, detail, ...}`.

| `t` | fields | notes |
|---|---|---|
| `ping` | | answered at once |
| `spawn` | `name`, `appearance?`, `owner?`, `characterId?` | result carries `{name, npc, x, y, hp, maxHp, role}`; on failure `error` is `NO_WORLD`, `NOT_HOST`, `NAME_TAKEN` or `NO_SLOT` |
| `despawn` | | her bag and what she wears are kept in the world file, under `characterId` when she has one (a rename keeps them) and under her name otherwise. The first time a character is in a world she gets a new player's copper shortsword, pickaxe and axe, each only if she has nothing of that kind. Once per character and world, remembered in the world file: tools the player takes stay taken, and the verbs say which one she lacks |
| `observe` | | result carries `obs` (below) |
| `say` | `text` | a chat line as `<Name> text` |
| `pause` | `paused` | freezes the body (reflexes too) |
| `cancel` | `target` | the `id` of a running `cmd` |
| `cmd` | `name`, `args` | a verb; the result comes when it finishes |

`appearance` is optional: `{hair, skinVariant, hairColor, skinColor, eyeColor,
shirtColor, underShirtColor, pantsColor, shoeColor}` with colours as `#rrggbb`.

A disconnected session keeps the body for 10 seconds, so a quick reconnect
spawning the same name adopts it.

## Verbs (`cmd`)

Coordinates are tiles, `y` grows downward, and a position is her feet.
`#N` handles are NPC slots from the observation's `hostiles`.

| name | args | |
|---|---|---|
| `follow` | `player?` | standing order, until `unfollow` |
| `unfollow` | | stay where she is |
| `come` | `player?` | walk to the player |
| `goTo` | `x, y` or `target` | walk there. A tile nobody can stand on (in the air, inside ground) means its column: `ok` when she gets within 10 rows, and the detail says so. A failure says what is in the way |
| `stance` | `mode`: `aggressive`, `defensive`, `passive` | who she fights on her own |
| `attack` | `target` | fight one enemy until it dies or leaves |
| `give` | `item`, `count?`, `player?` | walk over and drop it at their feet. `gave` only for what the player picked up within 1.5 s; the rest is named as lying on the ground. When she cannot get to them she keeps it |
| `take` | `item?`, `count?`, `theirs?`, `from?` | pick up items on the ground within 20 tiles. What a player threw down or what lies within 3 tiles of a chest is left unless `theirs` is true; hearts and mana stars are always left for the player. `from` takes over the bag of a companion listed in `leftBehind` |
| `mine` | `x, y, width?, height?` or `block`, `count?`; `theirs?` | an area (up to 40 tiles) or the nearest exposed blocks of a kind (`ore` = any ore). See Built things |
| `place` | `item`, `x, y`, `width?`, `height?`, `theirs?` | blocks, walls, furniture, stations. It replaces nothing and keeps the two tiles in front of a door clear unless `theirs` is true |
| `chop` | `x?, y?`, `count?`, `theirs?` | fell trees, collect the wood. Trees a player planted are left unless `theirs` is true |
| `use` | `item` | drink a potion or use a consumable |
| `equip` | `item` | a weapon or a piece of armour |
| `craft` | `item`, `count?` | walks to the station it needs; `count` is how many items |

### Built things

`mine` passes over blocks that look built and says how many it left and why,
unless `theirs` is true. A block looks built when a player was seen placing it
(remembered in the world file), it is a door or a crafted block (planks,
bricks, glass), furniture or a torch rests on it, a house wall is within 2
tiles, or it is within 2 tiles of a closed room (up to 750 tiles) that has
furniture (a chest alone does not count, many caves have one) or a door. What was built before the mod was added has only the last
four to go by: a bare dirt box without walls, door or furniture is not
recognised.

### Results

`detail` says what happened, not what was asked. A job that is stopped, runs
out of time or is cancelled adds what it had done: `superseded by goTo; before
that I mined 3 blocks (got Dirt Block x3)`.

Walking never digs. She does not walk through or jump over lava, nor down more
than 25 tiles (what a player survives), and she picks nothing up through a wall.

The reflexes run without a verb: she fights by her stance (standing where her
weapon reaches the enemy and it does not touch her; on "defensive" she does not
go after one behind a wall, and after 4 s she lets one be that she cannot get
to; what is on her she fights however far the player is; no hit through a wall,
as for a player), drinks a healing
potion below 40% health (60 s cooldown) and backs away from a close enemy
below 25% when she has none. Her health comes back by itself at the rate of a
player with the same maximum: slowly, from 5 s after the last hit, faster the
longer nothing hits her and twice as fast standing still.

## Events (mod to bot)

| `t` | fields |
|---|---|
| `welcome` | `protocol`, `session`, `hello` |
| `spawned` / `despawned` | identity / `reason` |
| `obs` | `obs`, pushed once a second |
| `progress` | `id` (the `cmd`), `text` |
| `chat` | `from`, `text`, `kind` (`player` / `companion`), `dist?` |
| `damaged` | `by`, `amount`, `hp`, `maxHp` (at most every 1.5 s) |
| `survival` | `kind`: `healed` (`item`), `retreating`, `low_health` (`potions`, `cooldown`; once when she falls below 30%, again only after she was back at half); `hp`, `maxHp` |
| `death` | `by`, `respawnSeconds` (she is knocked out, then revives by the player) |
| `respawned` | `x`, `y` |
| `world_paused` | `paused`: the single-player world stopped or runs again (window not in front, settings menu, autopause). Requests are still answered meanwhile; no `obs` is pushed and no verb moves |
| `event` | `kind`, `text`, plus `boss` / `player` / `hp` by kind |

`event` kinds: `blood_moon`, `eclipse`, `pumpkin_moon`, `frost_moon`,
`slime_rain` (each with an `_end`), `invasion`, `invasion_end`, `dawn`,
`dusk`, `boss_spawn`, `boss_defeated`, `boss_left`, `player_joined`,
`player_left`, `player_died`, `player_low`.

## Observation

```
self      {name, x, y, hp, maxHp, defense, knockedOut, stance, following, job,
           weapon, armor[], potionCooldown, paused}
worldPaused  true|false                              (the single-player world is stopped)
bag       ["Wood x12", ...]
time      "4:30 PM"     day  true|false
events    ["blood moon", "rain", ...]
world     {name, hardmode, bossesDown[]}
place     {layer, depthFt, biomes[]}
players   [{name, x, y, hp, maxHp, dist, dead, holding}]
hostiles  [{id, name, x, y, hp, maxHp, dist, boss}]   (8 nearest, bosses always)
items     [{name, stack, dist, theirs?}]            (on the ground, 20 tiles; theirs = why it is the player's)
leftBehind [{name, items[], more}]                   (bags of companions who are not here; absent when none)
trees     [{x, y, dist}]   ores [{name, x, y, dist}]   stations ["Work Bench", "water"]
```
