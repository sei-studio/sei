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

- A click on a building opens its place at once (`openBuilding` in `townActions.ts`); a click on the ground walks there. Nobody has to walk anywhere to use something.
- Portal, campfire and tower ask who when there is more than one companion. Guild shows the plan the companions wrote down (`home:next-step`, the same as Home), else one sentence. Workshop and empty houses say what they are. These small boxes are in `TownBoxes.tsx`.
- From some sides something bigger hides a building. The Menu has the guild, the workshop, screen share and new companions; the corner buttons have chat, call and play; the faces lead to each companion's page.
- `people.ts`: Sui lives in the house drawn as hers, the others move into the free ones in the order they joined. Without a free house a companion stands by the guild. Sui and Lyra have their own figures; everybody else gets one of the townspeople, always the same one, not picked by looks.

- Her words hang over her head. When that would hide the building next to her and there is free sky beside it, they stand beside it (`freeSpot` in `follow.ts`, roofs from `buildingRects()`); with no free sky they stay over her head.
- Companions of the account that are not on this computer have a muted face with "Stored in cloud" (`useCloudOnly.ts`), in the places the party leaves free.

## Analytics

`world_browsed` when World opens from the town, as in Classic. `home_view_changed {to}`, `island_fallback {reason: scene_failed | load_failed | crashed | context_lost}`.

## Checking it

- `scripts/island-shots.mjs` drives the built app headless with a stand-in model: real mouse clicks on what is drawn, quick chat on a turned island, Back and Escape, account switch, counted frames while hidden, covered or in a game, memory, a party over the houses, the smallest window, fallback without WebGL, and screenshots. `--only <part>` runs one part.
- `island/panelHost.test.tsx` mounts the panel host, the town with a stand-in scene, the corner buttons and the call/game tile on `lib/miniDom.testutil.ts`, a small DOM (the repo has no jsdom). It has no layout: sizes and overlaps need the script above.
- `scripts/island-clip.mjs` films a short tour in the same app, frame by frame on a clock of its own, for machines without a graphics card.
- `island/scene/dev` is the scene alone in a browser.
