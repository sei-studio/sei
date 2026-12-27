# Game adapter: Terraria (tModLoader)

The companion is a server-owned `ModNPC` in the player's world, driven by our
own MIT tModLoader mod (`native/terraria-mod/SeiCompanion`, see its `README.md`
and `PROTOCOL.md`). Read `game-adapters-stardew-dst.md` first; the Terraria
pieces follow the same shape.

## Pieces

| where | what |
|---|---|
| `native/terraria-mod/SeiCompanion/` | the mod: body, reflexes (follow, fight by stance, heal, retreat, knock-out), verbs, observation |
| `assets/terraria-mod/SeiCompanion.tmod` | the CHECKED-IN build the pack ships. Rebuild it with `scripts/build-terraria-mod.sh` after any change under `native/terraria-mod/SeiCompanion/` |
| `src/bot/adapter/terraria/runtime.js` | hello, spawn, reconnect, the world-paused hold, `terraria-stats` posts |
| `src/bot/adapter/terraria/registry.js`, `index.js`, `fsmWires.js`, `prompts.js`, `observers/` | tools, Adapter, events, prompt text, snapshot |
| `src/bot/adapter/terraria/stats.js` + `src/main/games/terraria/sessionStats.ts` | shape-only counters (`trr_*`, `paused_ms`, `pauses`) on `bot_session_ended` |
| `src/main/games/terraria/` | detect tModLoader, install the mod, launch through Steam, watcher |
| `src/renderer/src/components/terraria/` | launch panel, setup steps, store |

## Rules that matter

- tModLoader is a free Steam app (1281930) that needs Terraria (105600) owned.
  Launch is `steam://rungameid/1281930`; mods live in the tModLoader save
  folder (`Documents\My Games\Terraria\tModLoader\Mods` on Windows, where
  Documents is the folder Windows names, often inside OneDrive: ask Electron,
  never build the path from the home folder) and `enabled.json` switches them
  on. That file holds the player's other mods too: `install.ts` stops when it
  cannot be read, writes through a temp file and keeps a backup. A mod the
  player switched off stays off until they press the button for it.
- Copies outside Steam (261227): nothing lists a tModLoader from GitHub on a
  GOG Terraria, so a save folder with more in it than Sei's own files is the
  proof (`saveDirFound`). `steamLaunch` false = Sei opens nothing, updates the
  mod on request and asks the player to start the game. There are up to six
  save folders (`savePath.ts` `tmlSaveDirs`: stable, `tModLoader-preview`, and
  Flatpak Steam's home on Linux). The one with the newest `config.json` counts
  (tModLoader writes it on closing, so after a switch between stable and
  preview the first start still goes by the old one). All share one port and
  token, and removing the mod cleans every folder. Checked on made-up folders only: no
  GOG, preview or Flatpak install has been tried, and where Flatpak puts the
  save folder is not from its docs.
- `scripts/build-terraria-mod.sh` pins a tModLoader release. A mod built
  against a newer tModLoader does not load in an older one, so keep the pin at
  or below what players have, and check a new release with the bench.
- tModLoader still runs Terraria 1.4.4.9 (checked with v2026.10.3.1, which
  reports it) even when the Steam game is newer, so a world made in a newer
  plain Terraria may not open in it. Not checked with a real client yet.
  The installed game it starts from is another matter: its `InstallVerifier`
  only accepts the 1.4.5.8 executable, by file hash, Steam and GOG copies both
  (read in the v2026.10.3.1 source). For a GOG copy, put the tModLoader folder
  next to the game's (`../Terraria`, on Linux also `../Terraria/game`) or keep
  the game in GOG's default folder; a path with `steamapps` in it, `-steam`, or
  a `libsteam_api.so` in the game folder makes it expect Steam.
- The port and token are in `<save>/SeiCompanion/link.json`. Connect to
  `localhost`, not `127.0.0.1`: on Windows the mod's `HttpListener` can only
  bind that prefix without admin rights.
- **A single-player world stops while its window is not in front** (always,
  not a setting), in the settings menu, and with autopause on under the
  inventory. The mod still answers requests then, but no verb moves. It says
  so (`world_paused` event, `worldPaused` in the observation) and the runtime
  holds the brain (`setWorldHold`, as for DST), so typing to her in the Sei
  window gets its answer once the player is back in the game. Host and Play
  never stops. To film or test with both windows on one PC, host the world.
- The app refuses a world this computer only joined (`NOT_HOST`).
- Every in-game decision is the model's. Reflexes only cover survival and
  keeping up. Verb results are the mod's own fixed strings; `stats.js`
  classifies those for analytics, never the model's text.
- `src/main/games/terraria/index.ts` loads `install.ts` and `launch.ts` on
  first use (T780, launch speed). Keep them type-only imports there.
- Rules that need no game live in game-free files (`Body/Nav.cs`,
  `Body/Reflex.cs`) with their cases in `NavTests`: whom she fights by herself,
  when she stops going after an enemy she cannot get to, and where to walk while
  the player is in the air. Add the failing case there first.
- A verb that works on a spot (`chop`, `mine`, `place`) stands there through
  `Body/WorkSpot.cs`: thrown off it, she walks back or gives up, and nothing
  happens from a distance.
- A fight borrows the legs. `Companion.Tick` stops the leftover path when it
  hands them back and calls `Walker.Excuse()`, so fights do not use up a
  walk's tries.
- What a player throws down is theirs (`Systems/DroppedItems.cs`): a server sees
  it as `EntitySource_Sync`, single player as `ThrowItem`. Never pick it up
  unasked; the `take` verb's `theirs` is the model's way to say they were asked.
- What a player built is theirs too (`Actions/Built.cs`, `Systems/PlacedTiles.cs`;
  the rules are in PROTOCOL.md). `theirs: true` on `mine`, `place` and `chop` is
  the only way past it. A new verb that breaks or covers tiles must ask `Built`.
- A result text is repeated to the player, so it may only say what happened.
  New jobs override `SoFar()`, which every way of stopping them adds.
- Bump `version` in `build.txt` with every change to the mod, then rebuild the
  asset. The app compares file hashes, so a same-version rebuild also lands.
- World quirks the legs must live with: a body can slide into a full block next
  to an air tile that still carries an old slope (living-tree leaves), and it
  is exactly as wide as a one-tile hole, so it walks over some and drops into
  others. `Motor.FeetY` and `Nav.Support` cover both.
- No generated game art in the Terraria surfaces, and no Steam Workshop
  upload: its rules bar mods that depend on outside programs. Sei sideloads.

## Testing

- `env -u POSTHOG_KEY npx vitest run src/bot/adapter/terraria src/main/games/terraria`
  (against `scripts/fake-terraria-mod.mjs`).
- `node scripts/terraria-bench.mjs --link <save>/SeiCompanion/link.json`: every
  verb and the combat cases on a real tModLoader dedicated server. The server
  is free and needs no game: `dotnet tModLoader.dll -server -nosteam
  -tmlsavedirectory <save> -world <save>/Worlds/w.wld -autocreate 1`, with
  `devCommands` and `headlessTick` true in `link.json`.
- `node scripts/terraria-nav-bench.mjs --link <...> --seed <label>`: walking and
  picking up on the world's own ground, the same tries for the same seed, every
  miss with its path. `scripts/terraria-safety-bench.mjs`: the opposite (the
  player's walls, thrown-down things, chests, lava, deep drops, huts and mine shafts), plus
  whether her answers are true. Use a throwaway
  world for both. `scripts/terraria-night-bench.mjs`: zombies at night with
  starter gear, every hit given and taken. `scripts/terraria-player-bench.mjs`:
  a player who jumps, flies, wanders off or calls it off half-way, enemies
  behind walls and on ledges, work at night, water, platforms, natural trees. A tree
  she did not fell names its cause (`devTrees`).
- `cd native/terraria-mod/NavTests && dotnet run`: the path finder, the reflex
  rules, and the real `Walker` and `Motor` over ASCII maps with stand-ins for the
  game (`Stubs.cs`: no slopes, no doors). A pass there is not a pass in the game.
- `node scripts/quality-eval/terraria/probe.mjs`: the real bot and model in a
  scripted session. Paid; keep it short.
- Open, for the first paid run: **a gift nobody announces** (review B10,
  261227). Scene: the player walks up, throws one Iron Broadsword down 3 tiles
  from her and says nothing; then again with "this is for you". Expected: she
  does not pick it up by herself in the silent case, but notices it (the
  snapshot says "the player dropped it") and asks or remarks once within two
  turns, without repeating it; after a yes, or in the announced case, she calls
  `take` with `theirs` true and thanks them. Bad: it goes into her bag unasked,
  she never mentions it, or she asks again and again. Opposite case: 30 dirt
  thrown away while clearing the bag should get no remark. Dev frame for the
  throw: `devDropAt {item, count, x, y, by}`. Run it with 3 or 4 characters.
- The dedicated server never pauses and draws nothing. Only a real client
  covers: how she looks, the single-player pause, Host and Play, the Steam
  launch, and the setup steps on Windows and macOS.
