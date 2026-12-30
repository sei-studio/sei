# Island home (T845)

A second home view: a small town behind the app, with every screen as a panel on top. Off for players. It only exists in a build made with `VITE_SEI_ISLAND=1` (`VITE_SEI_ISLAND=1 npm run dev`); then Settings has a "Home view" group. `UserConfig.home_view` (`classic` default) and `island_rail` hold the choice.

## Routing

- `useUiStore.view` is still the only router. Nothing that calls `navigate()` knows about panels.
- `App.tsx` builds the screen element once. Classic puts it in `<main>`; the island hands it to `island/IslandRoot` (lazy), which draws it in a panel over the town. `navigate({ kind: 'home' })` closes the panel. Home's World tab is a panel too.
- `island/panelRules.ts` is pure: how a panel sits (`window`, `side`, `bare`), the one Back place, Escape, and when the scene pauses. The page layouts are not picked yet; change them there and in `Island.module.css` (`.panel[data-layout]`).
- No transform, filter, contain or z-index on `.panel`: screens draw `position: fixed` dialogs inside themselves.
- Escape runs last (`island/escape.ts`): a dialog, menu or popover that uses the key wins, then the focused field lets go, then Back, then close. A panel with something typed and not saved stays open, and so does `add-character` always, as in Classic. What counts: a field whose text differs from what it held when it got the focus. `data-unsaved="true"` marks a screen that holds something without a field (chat attachments), `data-saves-itself="true"` a field that saves on its own, `data-save-bar` the bar of the editors on a companion's page (their fields are judged by it alone), `data-room-editor` a full-screen editor with its own Escape. New code that closes on Escape has to call `preventDefault()`, or the page behind it closes too.
- Focus goes back to what opened a panel or a box (`island/keys.ts`; controls carry a `data-key`). Menus and "who?" lists take the focus and the arrow keys.
- On an account switch `lib/scopeReset.ts` closes every panel when the island is on. Classic behaves as before.
- The guided tours run on the classic home, because they point at its buttons.

## The scene

- `island/sceneFactory.ts` is the one line that picks the scene; it lives in `island/scene` (`index.ts` is the whole interface). The pictures and meshes (4.4 MB) are only in builds with the flag: without it `scripts/lib/noIsland.mjs` answers the island import with nothing, and stops the build if a file of the scene got in anyway.
- What stands where: `scene/island.json`, `scene/models.json`, `scene/assets/models/*.bin`. `assets/land.built.bin` is the land as a finished mesh plus the list of what fades from which side (by place in `ITEMS`), so new land or a new order in `island.json` needs a new one from the art side. `scene/layout.ts` maps buildings to models and holds the doors, seats and lamps. To swap one building's picture, replace its `.bin` and its line in `models.json`, then run `scene/walkmap.test.ts` (every way between two buildings) and `scene/hit.test.ts` (clicks from all eight sides).
- `Person.at` is where a figure stands when it first appears; when it changes, the figure walks there, or is simply there when the scene is paused. The player's never changes.
- `screenPos(target, 'over' | 'foot')` is where the bubble and the field hang; `follow.ts` moves them right after each picture (`on("drawn")`).
- It is paused while a panel covers it, the window is hidden or minimized (`window:shown-changed`; `visibilityState` stays `visible` because background throttling is off), and while a game or a screen share runs. In that last case the still picture is in sight, so clicks on buildings and people keep working and only walking and turning rest. A resting canvas can still lose its picture (a new window size empties it, a restored context starts empty, a figure loads late): `scene.ts` marks it `stale` and draws one picture, then rests again (`still.test.ts`). Anything new that changes or empties the canvas has to set `stale`.
- A scene that cannot start, a chunk that cannot load, a crash in the town, or a WebGL context lost again within five minutes of the restart sets `useIslandStore.failed`: classic until the next launch, or until Island is picked again. An open panel stays mounted with what is typed in it (`TownBoundary` and `gone` in `PanelHost.tsx`); Classic comes when it is closed.

## Buildings and people

- The player's own house asks: Your look or Settings.
- The arrow keys walk the player on the bare town (`useArrowKeys.ts`), towards that side of the screen however the town is turned. They do nothing while a field, a menu or a dialog has the focus.
- A click on a building opens its place at once (`openBuilding` in `townActions.ts`); a click on the ground walks there. Nobody has to walk anywhere to use something.
- Portal, campfire and tower ask who when there is more than one companion. Guild shows the plan the companions wrote down (`home:next-step`, the same as Home), else one sentence. Workshop and empty houses say what they are. These small boxes are in `TownBoxes.tsx`.
- From some sides something bigger hides a building. The Menu has the guild, the workshop, screen share and new companions; the corner buttons have chat, call and play; the faces lead to each companion's page.
- `people.ts`: Sui lives in the house drawn as hers, the others move into the free ones in the order they joined. Without a free house a companion stands by the guild. Sui and Lyra have their own figures; everybody else gets a drawn one, see below.

## Figures

- `figure/` draws a person from a `Look` (`figure/look.ts`: names of parts and colors), in plain code: 13 poses from four sides, 32 x 48 pixels each. `tone.ts` gives it the softer, colored outlines and the palette of the island. `figure/tone.test.ts` draws every example and compares it pixel for pixel with the pictures in `figure/testdata`; a change to the drawing code that changes a picture shows up there.
- `Person.figure` is a picture's name (`kai`, `sui`, `lyra`) or a look as JSON. The scene draws the second kind itself (`scene/load.ts`).
- One sheet takes 0.1 to 0.2 s of work, so `figure/soon.ts` draws it a few milliseconds at a time and keeps it, and the same for the small pictures in Your look. Never call `drawSheet` from the page.
- **Your look** (`look/`): `maker.ts` is pure and holds what every tab offers. The look is saved as `UserConfig.island_look` on this computer and sent nowhere. Every way out saves, and so does half a second without a change (two seconds while the name is being typed), but nothing after an account switch (`useIslandStore.scope`). The name field is `preferred_name`. A new option needs a word in all dictionaries; `look/maker.test.ts` says which are missing.
- **Companions** (`looks/`): no model is asked. In this order: the look they have in Stardew Valley (`stardew.ts`), the written character sheet and the description (`words.ts`), the portrait (`portrait.ts`: hair, skin, eyes, clothes, how long the hair is), the Minecraft skin (`skin.ts`, for clothes), and for the rest a choice that is always the same for that companion. `looks.ts` puts them together and changes the later one when two would look alike; who joined first keeps theirs. A companion comes into the town when their look is known. What a portrait cannot tell is the kind of clothes, glasses, masks and hair ornaments.
- **Who was shown stays that way.** `UserConfig.island_looks` (written by `src/main/islandLooks.ts`, per profile, this computer only) keeps each companion's look and a mark of the portrait it was made from; `looks/kept.ts` reads it and drops odd rows. Only a newcomer adapts (`looksFor`), to the others in the town and to Marv, Sui, Lyra and the player. People get other clothes, animals and robots a scarf or a bow tie. Another portrait gives a new look. Without a portrait that can be read, the look is for the time being and is not saved.
- A figure that cannot be drawn is replaced by a plain one (`PLAIN` in `figure/soon.ts`), and the drawing goes on.
- Where the art comes from: `figure/README.md` and `look/README.md`. Say so there when a drawing is added.

- Her words hang over her head. When that would hide the building next to her and there is free sky beside it, they stand beside it (`freeSpot` in `follow.ts`, roofs from `buildingRects()`); with no free sky they stay over her head.
- Companions of the account that are not on this computer have a muted face with "Stored in cloud" (`useCloudOnly.ts`), in the places the party leaves free.

## The town and the companions

The companion knows where she is on the island and can walk by herself. Only while the island is the home view and really there: the window says so with `town.shown` (`useTellIslandShown`), and it is not after the graphics failed or in a guided tour, whatever the setting says. Otherwise no prompt changes by a single byte: `chatService.town.test.ts` compares every kind of turn with `chat/testdata/turns-without-town.txt`, written from the code before there was a town. Whoever changes a prompt on purpose renews that file with `-u` and looks at the diff.

- `src/shared/town.ts` is pure and shared: the places (the twelve buildings, bridge, jetty, big tree), `resolveTown` (what she wrote to a place or a person, null when unsure), `idlePlan` (where somebody is who was asked for nothing: 5 to 15 minutes at a time, home at night, the same answer for the same clock), and every word a model reads: `townText`, `townStamp`, `townAround`, `townTool`.
- `src/main/town/townState.ts` is the only truth, also pure with the time passed in. Who wins: a game or a screen share, then what the player asked, then her own action, then the idle plan. An order holds 20 minutes, a place she came to by a call or an order 5 minutes more. `town.ts` is the service around it, `townStore.ts` the file `town/town.json` in the profile. It never goes into `character.metadata`, which syncs and is shared with other players.
- The scene obeys. `useTown.ts` tells the main process what is seen and where the player stands, gets a snapshot, and reports each walk that ended with its number, so an old arrival never counts for a new order. Reports about the view are counted, and an older one that waited for the disk is dropped. While nobody sees the town a walk is over at once.
- Her place is what her figure reports, never what it is about to be. "Come with me" leaves it open (`follow` with `walking`: "on the way to Mika") until she has reached the player, and `stay` on the way stops the figure where it is. "Go to Pip" while Pip is walking or on open ground makes her walk up to Pip (`to`), not to Pip's house. `townWalk.test.ts` runs the state and the walking figures together.
- "Earlier you visited Pip" comes from the idle plan, so it counts only for the time both really had their own day: `free` in `townState.ts` is when the last game, order or call ended. News of a walk that led nowhere goes with the next order or arrival, and after five minutes.
- `partyCards.ts` keeps who is in the party and reads a character file again only when it changed.
- The prompt: the fixed text ends the persona block (cached), the stamp is in front of the clock behind the last cache breakpoint and is never stored, the tool is the last of the list. The fixed text says that the island is where the two meet, not where she lives: a captain still has her ship. On most turns there is no stamp. There is one for a walk somebody wanted ("and not there yet", on every turn until it ends), once for where that walk brought her or that the player's figure is beside her, and once for one thing that just happened. `TownState.stampFor` decides, `talked` remembers what a saved turn said. Where everybody is she gets from `look` (four by name, then how many more; the player's own place there is "Mika's figure"). With all of it in every message she talked about the island all evening, made up what the others were doing and took the figure's place for the player's real one. Nothing of it on WorldLink lines, in games, at a board, or with a shared screen.
- `town` does `go`, `follow`, `stay`, `sit`, `gesture`, `look`. After `look` she gets another round, as after a walk that failed. The result says what is true now ("You are walking to the bridge."), never what is hoped. A failed call gets another round so she can say so; in a greeting, an answer to another companion or a line in the silence that is one more call, only for these two, and her first line is not spoken. In a turn nobody asked for, a call cannot undo what the player asked. There are no words for building or decorating until that works: a tool or a text that names it makes her claim it.
- Orders of the player from the menu on a companion (`TownOrders.tsx`) cause no model call. Pictures over the heads (`TownIcons.tsx`) cause none either.
- A new place needs: a line in `TOWN_SPOTS` or `TOWN_BUILDINGS`, its spot in `scene/layout.ts`, a word in all dictionaries.
- `scripts/town-probe.ts` asks a model seventeen scenes with and without the town (`--stand-in` is free).

## Analytics

`world_browsed` when World opens from the town, as in Classic. `home_view_changed {to}`, `island_fallback {reason: scene_failed | load_failed | crashed | context_lost}`.

`town_action {action, via: tool | menu, by: player | self, surface: chat | call | town, outcome, ok, place}` for every call and menu order (`by` only for calls; a call that made no sense has the action `invalid`); `outcome` is a code of `townState.ts`. `town_action_ended {action, by, outcome, seconds}` when an order is over, with the reason. `town_error {op: load | save | turn, error_class}`. What was asked for and names are never sent; `place` is a kind of place in our own words, never whose house it is.

## Checking it

- `scripts/island-shots.mjs` drives the built app headless with a stand-in model: real mouse clicks on what is drawn, quick chat on a turned island, Back and Escape, account switch, counted frames while hidden, covered or in a game, memory, a party over the houses, what is left after the app was killed (`--only restart`), the smallest window, fallback without WebGL, and screenshots. `--only <part>` runs one part.
- `scripts/island-shots.mjs --only crowd --cast people.json` puts real characters with their portraits into the town.
- `island/panelHost.test.tsx` mounts the panel host, the town with a stand-in scene, the corner buttons and the call/game tile on `lib/miniDom.testutil.ts`, a small DOM (the repo has no jsdom). It has no layout: sizes and overlaps need the script above.
- `scripts/island-clip.mjs` films the app frame by frame on a clock of its own, for machines without a graphics card. `--film look` films Your look.
- `island/scene/dev` is the scene alone in a browser.
