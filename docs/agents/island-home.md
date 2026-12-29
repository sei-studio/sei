# Island home (T845)

A second home view: a small town behind the app, with every screen as a panel on top. Off for players. It only exists in a build made with `VITE_SEI_ISLAND=1` (`VITE_SEI_ISLAND=1 npm run dev`); then Settings has a "Home view" group. `UserConfig.home_view` (`classic` default) and `island_rail` hold the choice.

## Routing

- `useUiStore.view` is still the only router. Nothing that calls `navigate()` knows about panels.
- `App.tsx` builds the screen element once. Classic puts it in `<main>`; the island hands it to `island/IslandRoot` (lazy), which draws it in a panel over the town. `navigate({ kind: 'home' })` closes the panel. Home's World tab is a panel too.
- `island/panelRules.ts` is pure: how a panel sits (`window`, `side`, `bare`), the one Back place, Escape, and when the scene pauses. The page layouts are not picked yet; change them there and in `Island.module.css` (`.panel[data-layout]`).
- No transform, filter, contain or z-index on `.panel`: screens draw `position: fixed` dialogs inside themselves.
- Escape runs last: a dialog or popover that closes on it wins, then typed text is protected, then Back, then close.
- On an account switch `lib/scopeReset.ts` closes every panel when the island is on. Classic behaves as before.
- The guided tours run on the classic home, because they point at its buttons.

## The scene

- `island/sceneFactory.ts` is the one line that picks the scene. `island/fakeScene` is the stand-in (rectangles, same interface); the real one goes in `island/scene`.
- `Person.at` is where a figure stands when it first appears; when it changes, the figure walks there. The player's never changes.
- It is paused while a panel covers it, the window is hidden or minimized (`window:shown-changed`; `visibilityState` stays `visible` because background throttling is off), and while a game or a screen share runs.
- A scene that cannot start, a chunk that cannot load, a crash in the town, or a WebGL context lost twice sets `useIslandStore.failed`: classic until the next launch, or until Island is picked again.

## Analytics

`home_view_changed {to}`, `island_fallback {reason: scene_failed | load_failed | crashed | context_lost}`.

## Checking it

`scripts/island-shots.mjs` drives the built app headless with a stand-in model: buildings, quick chat, Back and Escape, account switch, hidden window, fallback without WebGL, and screenshots.
