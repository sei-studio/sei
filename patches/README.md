# Dependency patches (patch-package)

`scripts/postinstall.mjs` runs `patch-package --error-on-fail` on every `npm install` / `npm ci`,
so local dev, CI, the packaged app and the Minecraft game pack all get these edits. If a dep is
bumped and a patch stops applying, the install fails on purpose.

When a patch file changed since your last install, `npm install` fails too (the old patch is still in
`node_modules`): run `npm ci`.

## Minecraft 26.2 and 26.3 (added 2026-09-26)

No npm release of the Minecraft stack supports 26.2 or 26.3 yet (still true on 2026-12-30). These patches backport the
upstream work onto the versions pinned in `package-lock.json`:

| Patch | 26.2 source | 26.3 source |
|---|---|---|
| `minecraft-data+3.114.0` | PrismarineJS/minecraft-data #1298 (merged into branch `pc_26_2` @ 68ea7b59, not released). Only the `pc/26.2` data, `pc/1.20.3/windows.json`, and the `dataPaths.json` / `versions.json` entries; `proto` points at `pc/26.2` instead of `pc/latest`. | minecraft-data #1300 / #1301 (DallasCarraher `pc-26.3-support` @ 924e26d, unmerged): `pc/26.3` data, protocolVersions entry (777), features `clientTickEndPacket` and `playerActionHasChangeDestroyDirection` (both `26.3`+ only). `data.js` regenerated with `bin/generate_data.js`. |
| `minecraft-protocol+1.68.0` | `supportedVersions` += `26.2` (node-minecraft-protocol #1496) | nmp #1538 (`entityDelta` type), `supportedVersions` += `26.3` |
| `mineflayer+4.38.0` | `testedVersions` += `26.2` (mineflayer #4121) | #4125 (teleport_confirm echoes position), #4128 (tick_end every client tick, gated on `clientTickEndPacket`), #4144 (stepped entity movement), #4146 (shifted player-action ids). All gated on a feature flag or packet shape, so older versions keep their old code path. |
| `prismarine-chunk+1.41.0` | `26.2` chunk implementation (prismarine-chunk #333) | #334 (26.3 light masks), `26.3` chunk implementation |
| `prismarine-physics+1.11.1` | `26.2` in `proportionalLiquidGravity` / `climbUsingJump` (prismarine-physics #143) | same for `26.3` |

Live-verified against vanilla 26.1, 26.2, 26.3 and 1.21.1 servers with
`scripts/mc-version-smoke.mjs` (spawn, chat, pathfinding, dig, inventory, craft, place, follow).

## Minecraft 26.4 and 26.4.1 (added 2026-12-30, T859)

26.4 is protocol 778, 26.4.1 is 779; the only wire difference between the two is the serverbound
`set_game_rule` packet, which the bot never sends. Upstream support exists only as open pull
requests, so the pinned versions stay and the patches grow. Every hunk is gated on a feature flag,
a protocol number or the 26.4 data, so older versions keep their code path (exceptions below).

| Patch | 26.4 source and content |
|---|---|
| `minecraft-data+3.114.0` | minecraft-data #1359 (VolmitSoftware `multiplexor-26.4` @ 1f1267c8, unmerged): `pc/26.4`, and `pc/26.4.1/{protocol,version}.json` (the rest of 26.4.1 reads `pc/26.4`). Checked against the reports of the official server jars' data generator: every block state, item, entity, biome, effect, enchantment, particle, sound and menu id matches. Left out: the items' `components` field (nothing reads it; it is most of the file), registries.json, vanillaRecipes.json. Tables nothing reads (block and entity loot, commands, tints, instruments, map icons) point at older versions. New features: `swingUsesPunchPacket` (26.3+), `usesLoginOptions` (26.4+). |
| `minecraft-protocol+1.68.0` | nmp #1561 (@ fe86af72): the X25519 + HKDF key exchange that replaces RSA (`src/transforms/sessionKeys.js`), login options (`src/client/loginOptions.js`: the server says when encryption and compression start), the `entityDeltaV2` and `nullableVarInt` types. |
| `mineflayer+4.38.0` | mineflayer #4263 (@ f4612260): `add_entity_motion`, entity velocity already in blocks per tick, the arm swing. |
| `prismarine-chunk+1.41.0` | prismarine-chunk #353 (@ 07829874): one biome per block instead of per 4x4x4. |
| `prismarine-physics+1.11.1` | prismarine-physics #174: the 26.4 lists, brittle ice is slippery. |
| `prismarine-windows+2.10.0` | prismarine-windows #143: the jukebox menu, which moves the number of every menu after it (furnace, crafting table, anvil...). |

Two differences from nmp #1561, both needed for Sei. Keep them when moving to a release:

- **No account.** Upstream throws when the server asks for authentication and the client has no
  account. An "Open to LAN" world asks every joiner and then lets the ones who did not
  authenticate in with an offline profile, so the bot answers anyway, as before 26.4.
- **Electron.** Upstream calls `crypto.createCipheriv('aes-128-cfb8')`. Electron's crypto
  (BoringSSL) does not have that cipher; ours goes through `src/transforms/encryption.js`, which
  falls back to aes-js.

Three corrections that also change 26.3 (checked in the class files of both server jars):

- `entity_look` is entityId, onGround, yaw, pitch since 26.3. The 26.3 data had the ground flag
  last, so another player turning in place was read with the wrong angles.
- The `animation` packet lost the arm swing (now `swing_animation`) and is numbered anew since
  26.3: 0 is waking up, which was 2. She never noticed that she had left the bed, so
  `bot.isSleeping` stayed true for the rest of the session.
- `arm_animation` is gone since 26.3: the arm swing is the empty `punch` packet. The old packet's
  number belongs to a spectator action, so her arm did not move for other players. Using or placing
  a block no longer sends a swing of its own on 26.3+; the server plays that one.

One more in `mineflayer+4.38.0` that is not about 26.4 and changes 1.17.1 and up: clicks no longer
carry the state number of another window (`inventory.js`, `stateIdWindow`). Right after a crafting
table closed, the table's number could be one ahead of the inventory's. The server then answered
only the first of the two clicks that equip a tool, and the hand looked empty on our side, so she
dug stone at hand speed and gave up. Seen on 26.3 and 26.4; test: `windowStateId.test.js`.

Covered by `src/bot/adapter/minecraft/mc264.test.js` and `connect.versions.test.js`.

### Sei-only hunk: direct palette width (261203)

`prismarine-chunk+1.41.0` also decodes direct (global) block and biome palettes with the bit width
the server sent instead of one computed from minecraft-data, and allows up to 31 bits. A Fabric
world the bot joins through registry sync (`src/bot/adapter/minecraft/fabricRegistrySync.js`) has
more block states than vanilla: 1.21.11 with Biomes O' Plenty sends 16-bit sections where vanilla
uses 15. This hunk is not upstream; keep it (or upstream it) when the version patches below are
dropped. Covered by `fabricRegistrySync.test.js` ("chunk palette width").

### Known data gap: 26.3 materials (261111)

The 26.3 entry reuses `pc/26.2/materials.json`, which is keyed by 26.2 numeric item ids; 26.3
renumbered items, so the table is wrong on 26.3. The bot corrects it at runtime
(`src/bot/adapter/minecraft/registryFixes.js`, which also raises copper tool speeds from 1 to 5).
Drop that remap once a released minecraft-data ships a real `pc/26.3/materials.json`.

## Summon speed: non-play protocol compile (added 2026-11-24)

`minecraft-protocol+1.68.0` also patches `src/transforms/serializer.js` (not upstream). nmp compiles
a protodef serializer and deserializer per connection state, and each one used to include the
protocol's whole global `types` section, i.e. all of play's item and component types. The four small
states (handshaking, status, login, configuration) therefore cost about as much as play, and all of
them sit on the summon path: the status ping, `createBot` (handshaking), and the login and
configuration phases before the play `login` packet. `reachableTypes` keeps only the JSON types
reachable from `packet` (plus every `ctx.<name>` a context type calls, and all natives) for those
four states; play is compiled in full as before. The generated code of each kept type is unchanged:
`src/bot/adapter/minecraft/protocolCompile.test.js` compiles every non-play state of every
`supportedVersions` entry both ways and requires identical per-type code. When moving back to
releases, keep this hunk (or upstream it) even after the 26.x hunks go.

## Summon speed: lazy requires (added 2026-12-14)

Two more Sei-only hunks keep code an offline LAN join never runs out of the bot's runtime import
(pack_loader_ready -> runtime_loaded), the largest boot step on Windows, where each file a cold
boot opens is read and scanned once:

- `minecraft-protocol+1.68.0`: `src/createClient.js` requires the mojang and microsoft auth flows
  only when that `auth` is picked (prismarine-auth, msal, jsonwebtoken, yggdrasil); `src/client/encrypt.js`
  builds its yggdrasil session-server client only when an online-mode server asks for a join;
  `src/index.js` exports `createServer` as a wrapper that requires `./createServer` (node-rsa, the
  server login stack) on first call. About 200 of the 465 CJS files the runtime import read.
- `prismarine-chunk+1.41.0`: `src/index.js` maps each version to its implementation's path and
  requires it on first use, instead of requiring every pc and bedrock implementation up front
  (about 30 files, read during the join).

Each lazy require is synchronous at the point the eager one used to be read from, so what runs and
in which order is unchanged; only when the file is read moves. `src/bot/adapter/minecraft/summonModuleGraph.test.js`
fails if an offline client loads any of those stacks again, and checks the lazy paths still load.
Keep these hunks (or upstream them) when moving back to releases.

### Moving back to releases

Once minecraft-data, minecraft-protocol, mineflayer, prismarine-chunk, prismarine-physics and
prismarine-windows publish versions listing 26.2 to 26.4.1, bump them in `packs/minecraft/package.json`, delete the
matching `*.patch` files here (except the palette-width hunk and the two login differences above),
run `npm install`, and re-run the smoke script against a server of each. `patch-package` can be dropped from devDependencies when this folder is empty.

### Related: wizard profile cap

The bot joins 26.2 to 26.4.1, but the setup wizard still builds its Fabric + CustomSkinLoader profile
for 26.1 (`WIZARD_MAX_MC` in `src/shared/mcSetup.ts`): for 26.2 and up CustomSkinLoader
only has the 15.x Universal line (15.2 of 2026-12-18 lists 26.4.1), which nobody has tried in game
here; its first builds crashed 1.21.x at launch. Raise the cap separately, after testing a CSL build in game.

## Climbing on her own blocks (added 2026-12-27, T840)

A walk that has to go up without a step jumps and puts a block under itself (the pathfinder's
`getMoveUp`). On a real server that cost more than 5 s a block. Two Sei-only causes and patches:

- `mineflayer-pathfinder+2.4.5`, `index.js`: the block went out when her feet were above the
  BOTTOM of the cell it goes in (`placingBlock.y + 1 < y`). The server refuses a block in a cell
  she is standing in, so nearly every one was refused. It now waits until her feet are above the
  TOP of the new block, in this tick's position and in the last one sent (the server has only that
  one), with the block already in hand and her head down. Also: only in the column she stands in;
  a step she cannot reach with a jump is planned again; a finished place no longer touches the
  one after it (a path reset used to leave both running); a node with work to do no longer makes
  the walk skip the node before it.
- Same file and `lib/goto.js`, planning that takes several ticks (a platform or an overhang over her
  head, 40 ms of planning a tick): `goto` took an unfinished plan with an empty path for the end of
  the walk, and the trail put its goal back every second and so threw the plan away
  (`bot.pathfinder.isPlanning` now tells it to wait). She walks on an unfinished plan but places and
  breaks nothing for it in its first 3 s. Her own placed block no longer starts the plan over (one
  plan per tower, not one per block); any other change on the way still does. After 2.5 s the
  planner asks the movements for a quicker way (`planQuickly`, see `workSparingly` in `pathfind.js`).
- The crouch at an edge is released once she walks on, also when the block it was for was dropped by
  a path reset and refused later.
- `mineflayer+4.38.0`, `lib/plugins/place_block.js`: vanilla answers every place with the state
  of the cell, accepted or not. `placeBlock` ignored an "unchanged" answer and waited out its 5 s.
  It now rejects 100 ms after one (1.5 times her ping when that is more), with
  `err.placeRefused = true`, unless the change still comes.
- `mineflayer-pathfinder+2.4.5`: a cell the server refused three times is left out of plans for a
  minute (`bot.pathfinder.isPlaceRefused`), so a protected area does not get a place every second.
  `lib/movements.js` also asks `exclusionPlace` about the cell a bridge block goes in, not the one
  above it.

Covered by `src/bot/adapter/minecraft/behaviors/climbPlace.t840.test.js`, which runs the real
plugins. A worktree whose `node_modules` was installed before this patch fails it: run `npm ci`
or `npx patch-package` there.

## Enchantments on items (added 2027-01-02, T915)

`prismarine-item+1.18.0`, the `enchants` getter. On Minecraft 1.20.5+ it returned the raw component,
`{ enchantments: [{ id, level }] }`, where every reader expects `[{ name, lvl }]` as on older versions:
`bot.digTime` and prismarine-block threw with an enchanted tool in hand, and our armor check threw in a
timer, which ended the bot process half a second after every join while an enchanted armor piece was in
her bag. The getter now returns the old shape. The names come from minecraft-data's vanilla ids; on a
world whose mods or data packs add enchantments the server numbers them differently, so a name can be
wrong there.

Covered by `src/bot/adapter/minecraft/behaviors/enchantedGear.t915.test.js`, which uses the real
packages: like the climbing test it fails in a worktree whose `node_modules` is older than this patch.
