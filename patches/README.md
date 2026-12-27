# Dependency patches (patch-package)

`scripts/postinstall.mjs` runs `patch-package --error-on-fail` on every `npm install` / `npm ci`,
so local dev, CI, the packaged app and the Minecraft game pack all get these edits. If a dep is
bumped and a patch stops applying, the install fails on purpose.

## Minecraft 26.2 and 26.3 (added 2026-09-26)

No npm release of the Minecraft stack supports 26.2 or 26.3 yet. These patches backport the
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

Once minecraft-data, minecraft-protocol, mineflayer, prismarine-chunk and prismarine-physics
publish versions listing 26.2 and 26.3, bump them in `packs/minecraft/package.json`, delete the
matching `*.patch` files here (except the palette-width hunk above), run `npm install`, and re-run the smoke script against a 26.2 and
a 26.3 server. `patch-package` can be dropped from devDependencies when this folder is empty.

### Related: wizard profile cap

The bot joins 26.2 / 26.3, but the setup wizard still builds its Fabric + CustomSkinLoader profile
for 26.1 (`WIZARD_MAX_MC` in `src/shared/mcSetup.ts`): no CustomSkinLoader build lists 26.3 yet,
and 26.2 only has the 15.x line. Raise the cap separately, after testing a CSL build in game.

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
