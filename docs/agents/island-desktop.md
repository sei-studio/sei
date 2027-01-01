# The island on the desktop

"Show island on desktop" (Settings > Home view, and the screen button on the bare town): the town behind the other windows, without buttons, names or anything to press. It shows the companions' day, the time of day, the season and the idle camera. Only in builds with the island (`VITE_SEI_ISLAND=1`) and only where WorldLink's desktop host runs (macOS, Windows with the addon).

No model is asked for anything here.

## Parts

| Where | What |
|---|---|
| `src/shared/islandDesktop.ts` | What is sent to the page, the status for the window, and the rules: pictures a second, when it rests, which screen. Pure. |
| `src/main/islandDesktop/desktop.ts` | The switch, the screen, rest, and the events. `host.ts` connects it to the app, `session.ts` runs the process, `settings.ts` is `<userData>/island-desktop.json` (this computer, not an account), `tray.ts` the icon beside the clock, `words.ts` its texts and the notice in seven languages, `keeps.ts` whether Sei stays without a window, `quietStart.ts` the start after an update without the window. |
| `src/main/seilink/host/` | The process is WorldLink's host with `--seilink-page=island` and its own folder (`IslandDesktopHost`). Attach, sleep, display changes, Explorer restarts and hang checks are shared; see [`seilink-host.md`](seilink-host.md). |
| `src/renderer/island-desktop.html`, `src/renderer/src/island/desktop/` | The page: one scene over the whole screen. |

## Rules

- **The main process keeps the town.** `townOnDesk(true)` lets the day go on without the window; `forDesk()` (`town/townHost.ts`) reads the state, the saved looks and what grew. Nothing comes back from the page but counted pictures. Plants and coins only move on when the island is open in the window (`growLook`).
- A companion who was never seen in the window has no look yet, and comes to the desktop once they have one.
- **Where:** Windows, a child window behind the icons (`Progman` or `WorkerW`); macOS, a window one level under the icons. So no taskbar, Alt+Tab, Dock or Mission Control entry, no focus and no clicks, and no permission is asked for.
- **Beside WorldLink:** two hosts can be on one desktop; each marks its window (`SeiDesktopWindow`, `win.cc`), and neither counts the other as being in the way. But a companion's room fills its screen, so the island never goes to the same one: it takes another screen, and with only one it waits (`placeIsland`).
- **When it stops drawing (0 pictures):** fully covered or a full-screen program in front, locked, asleep, battery saver (all host, `coverage.ts`); a game with a companion, chess, Draw!, Four in a Row, Fleet Battle or Backseat (main, every two seconds). A game Sei does not know of in a small window, or a screen shared from another program, cannot be seen.
- **When it takes few:** 10 a second and no camera moves on battery, or after ten minutes without key and mouse. Otherwise 30. The page measures what a picture costs (`cost.ts`) and asks for so many that the graphics card works half of the time at most, a fifth on a slow one, with a calmer camera (`paceFor`). Without a graphics card that is a picture every few seconds. With animations switched off in the system the town stands still and is drawn only when something changes.
- **Closing the window** (`src/main/lastWindowClosed.ts`): on Windows Sei goes on while the island is on, with the icon beside the clock, but chats, calls, games and companions in games end as they do when Sei quits (reason `app_quit`), so nobody plays on behind a closed window. macOS leaves companions in their games, as before. One system notice, once per computer (`told` in `island-desktop.json`), says that Sei goes on and where to switch the island off.
- When the island goes for good and no window is open, Sei ends (`onIslandGone`): switched off, failed, signed out, or a profile with the classic home. Not while an account switch is under way: the next profile may have an island (`leave()` in `desktop.ts`).
- **Updates:** a downloaded one adds "Restart to update" to the icon's menu, which asks first when a game, a call or Backseat runs. On macOS closing the window with an update ready restarts into it instead of quitting, and the next start brings back the island with the window hidden.
- In sight for two minutes without one picture counts as failed (`renderer_failed`): no WebGL. A failure is not tried again until the switch is used or Sei starts anew.

## Analytics

Sent by the main process. Never a name, a screen's name or a picture.

- `island_desktop_changed {to: on | off, via: settings | town | tray, displays}`, `island_desktop_display {primary, displays, on}`.
- `island_desktop_started {layout, attach_ms, restored, moved, displays}` once it is on the desktop.
- `island_desktop_ended {reason, duration_ms, shown_ms, minutes_shown, attached, restarts, failure_class?, ...}` with the pictures a second, cpu and memory of `HealthSampler`, and the size, scale and graphics buckets. `reason`: `user_stop | app_quit | classic | account_switch | moved | room | failed`. `minutes_shown` counts only the time in sight; do not add it to playtime.
- `island_desktop_notice {state}` when the one notice about the closed window was shown.
- `island_desktop_failed {failure_class, from_host, shown}` once per class and run (`SeilinkHostFailure`).

## Checking it

- `xvfb-run -a -s '-screen 0 1920x1080x24' node scripts/island-desktop.mjs --out <folder>` runs the built app with a made-up desktop: the switch, pictures, restart, and cpu and memory from `/proc`.
- `.github/workflows/island-desktop-check.yml` runs `islandDesktop/selfTest.ts` on real Windows and macOS desktops: behind the icons, covered and back, a click through it, a killed process, and a companion's room on the same screen.
