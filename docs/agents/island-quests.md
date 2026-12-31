# The quest book of the island (T904)

Quests, points and titles without the pages: what is in the book, how something is proven, and what a page asks. `src/shared/quests/` (pure), `src/main/quests/` (the service), the listeners in `src/bot/adapter/<game>/`, `window.sei.quests`. Only in a build with `VITE_SEI_ISLAND=1` and only while the island is the home.

The two rules above everything: **the app proves a quest, never a companion** (no model is asked, and none can say that something was done), and **nothing is locked behind it**. Points and titles are for looks.

## For the pages

```ts
const book = await window.sei.quests.look();         // QuestBookView | null (the island is not the home, or not now)
await window.sei.quests.reset('minecraft.diamond');  // { code, view } | null
await window.sei.quests.wear('minecraft.bronze');    // null takes it off
await window.sei.quests.iAm('Kai');                  // answers book.ask; null: none of these
const off = window.sei.quests.onDone((d) => ...);    // { quests: [{ id, who }], titles, past }
```

- `look()` counts what is new first. The first time it reads all transcripts, so it can take a moment; show the page before it is there.
- `quests[].state`: `open`, `done`, or `needs` (nothing in this version can prove it; `needs` says why, `NEEDS_TEXT` has the words). Never draw a `needs` quest as something one can do: leave it out, or show it as not here yet.
- `again: true` is a quest that was finished and opened again. `canReset` says whether to offer it (not for the days together). `who`: companions who got points for it. `progress` only where a quest has several parts.
- `titles[]`: `won`, `open` or `needs`, with `progress`. `worn` is the one that is worn.
- `ask` is not null when two or more people were in a Minecraft world and the app cannot know which one is the player. Ask once, "Which one is you?", with these names and "none of these". What waited for the answer counts from when it happened. The names are only on this computer: do not put them into a report.
- `onDone` with `past: true` is everything from before the book was opened the first time, in one message. Say it once for all of them ("you did 14 of these already"), not 14 times.
- **The words** are in `src/shared/quests/words.ts` (`QUEST_NAMES`, `TITLE_NAMES`, `CHAPTER_NAMES`, `NEEDS_TEXT`), in English, by id. The wording of the titles is not final: change it there and nowhere else, ids never. They are not in the dictionaries yet: whoever draws them puts them through `t()` and adds the six translations.
- Points and levels: `window.sei.islandAccount.look()` (`points` by companion) and `levelOf` in `shared/islandAccount/levels.ts`. `islandAccount.onChanged` fires after every change of the book.
- Never say anything about a day that was missed. The book does not know about them.

## How it works

- **The book is the only store.** Finished quests, points, titles and what is worn are in the island's book (`island-account.md`), written with its rules: nothing in there is a number one adds to, so counting again, a crash and a second computer never count twice. `Saved.quests` (`local.ts`) lies in the same file, is not sent to the account, and holds how far the transcripts were read, the names in Minecraft, the hours of the clock and what goes over several games.
- **`solve` (`engine.ts`)** takes facts and gives the book after them. The same facts may come as often as they like.
- **Two ways in** (`main/quests/quests.ts`). `look` reads the rows of the transcripts (calls, play sessions, typed lines), always the last two days again, because each companion's row is written for itself. `deed` is what a running game tells; it is in no transcript, so it is written down at once.
- **Once.** The first proof finishes a quest, and everybody who was there gets the points. A row that is written later and spans that moment adds its companion (`also`). Afterwards nothing counts until it is opened again; then only what began after that, and points only for who has none for it yet.
- **What counts at all** (long enough, spoken in, a game played to an end) is `judge` in `shared/grow`, the same rule the island grows by. The guild's three ideas of the day are still `shared/grow/quests.ts`; the book only counts how many were done (`counts.ideas`).
- **Several parts** (five people, ten games) are kept as marks in `book.counts`: `with:<who>`, `game:<who>:<game>`, `met:<a>:<b>`, each with the minute it was last. No window titles: a game has an id of our own list (`backseat/watchedGame.ts`) or it does not count.
- **A day** is the player's calendar day where the computer was then (`zones`), so a trip or a clock that is put right does not make two days out of one evening. A point a minute together, at most 20 a day with each; two things at once are one minute; ten of a day's points at most are for typed lines.

## What proves what

| | From | Where |
|---|---|---|
| Calls, talk, first line | rows of the transcript | `main/quests/rows.ts` |
| Together in a world, a party, Backseat | the times of the sessions, side by side | `atOnce` in `engine.ts` |
| Chess | the moves that are kept with a finished game | `chessDone` |
| Draw! | `event.draw` in its row: turn by turn, guessed or not | `draw/drawService.ts` |
| Backseat games | `event.watched` in its row; before T904 only what was started from a tile | `watchedInRow` |
| Minecraft | the game's message, by its code; near the companion a diamond picked up, an iron pickaxe held, wings worn | `observers/advancements.js`, `observers/deeds.js` |
| Don't Starve Together | what the helper sends: season, day, fire, machine and pot near the player, their ghost | `dontstarve/deeds.js` |
| Stardew Valley | only the calendar: a season that ended | `stardew/runtime.js` |
| The island | the party, the homes, the player's figure | `counting()` |

**A new deed**: post `{ type: 'deed', game, deed, ... }` from the adapter, map it to the quest in `main/quests/quests.ts`, take `needs` off the quest in `defs.ts`. Titles that could not be won follow by themselves.

**Minecraft, who is who** (`whoIs` in `local.ts`). A companion never counts, also when the bot was not told about the other one yet. The only person in the world is the player. With more: the name they said, else the one who was the only person there before, else `ask`. A stranger's deed is never counted, and the name typed into Sei is not taken for a name in Minecraft. Creative and spectator mode do not count.

**The companion hears it too** (`behaviors/chat.js`): "Kai just got the advancement "Diamonds!"", as an event of the game in her transcript. It never starts a turn, as the wrong "ran a command" line before it never did; at most three of one player in ten seconds.

## Numbers

`quest_completed` (quest, chapter, proof, points, companions), `quests_past_counted` (quests, titles), `title_earned`, `title_worn`, `quest_reset`, `quest_player_named` (answer), `quest_proof_ignored` (game, reason: `companion`, `stranger`, `creative`, `unknown_player`, or why a transcript could not be read), each reason once in a run. Never a name or a text.

## Known limits

- A session counts when it ends. If the app is killed in the middle of one, it has no row, and only its deeds are kept.
- What happens in a game while the classic home is shown is not kept, except what is in the transcripts.
- Minecraft says an advancement once for each player and world. An old world stays silent about what was done there before.
- A world with commands can fake a message.
- Two companions whose sessions do not overlap by the times in their rows were not together, even by seconds: rows are written up to some seconds late.
- Two computers that were both offline and both finished the same quest: the companions of both get its points.
- Another player's companion looks like a person. The question may then have its name in it.

## Tests

`npx vitest run src/shared/quests src/main/quests src/bot/adapter/minecraft/observers/advancements.test.js src/bot/adapter/dontstarve/deeds.test.js`. Against a real server: `scripts/quest-deeds-live.vitest.ts` (needs a server jar; see its head).
