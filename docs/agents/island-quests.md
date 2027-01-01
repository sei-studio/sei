# The quest book of the island (T904)

Quests, points and titles: what is in the book, how something is proven, what a page asks, and the pages. `src/shared/quests/` (pure), `src/main/quests/` (the service), `src/renderer/src/island/quests/` (the pages), the listeners in `src/bot/adapter/<game>/`, `window.sei.quests`. All words: `shared/quests/words.ts` and `lib/i18n/quests.ts`. Only in a build with `VITE_SEI_ISLAND=1` and only while the island is the home.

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
- `ask` is not null when the app cannot know which person in a Minecraft world is the player. Ask once, "Which one is you?", with these names and "none of these". There can be a single name (somebody else than before was alone with the companions): then "Is this you?", yes is `iAm(name)`, no is `iAm(null)`. A no is not for ever: the same question may come back in a later sitting, when that person is alone with the companions again, and `iAm(name)` takes a name they said no to also when nothing is asked (an "undo" right after the answer, for example), and `iAm(null)` takes the last yes back then. What waited for the answer counts from when it happened. The names are only on this computer: do not put them into a report.
- `onDone` with `past: true` is everything from before the book was opened the first time, or from a history that came along later with signing in, in one message. Say it once for all of them ("you did 14 of these already"), not 14 times.
- **The words** are in `src/shared/quests/words.ts` (`QUEST_NAMES`, `TITLE_NAMES`, `CHAPTER_NAMES`, `NEEDS_TEXT`), in English, by id. Change a wording there and in `lib/i18n/quests.ts` (one row a text, all six languages side by side) and nowhere else, ids never. `quests/quests.test.ts` fails when one is missing. Titles fit everyone: no form that is only for men or women where the language has another way.
- Points and levels: `window.sei.islandAccount.look()` (`points` by companion) and `levelOf` in `shared/islandAccount/levels.ts`. `islandAccount.onChanged` fires after every change of the book.
- Never say anything about a day that was missed. The book does not know about them.

## The pages

The guild on the island opens the view `{ kind: 'quests' }` (`QuestsPage.tsx`). Where one is in it (`tab`, `group`, `chapter`, `quest`, `title`) is part of the view, so the way back from a game finds it again.

- **A look is two components and a plate.** `layouts.ts` names the book and the wall of titles, `mark.ts` how a title is drawn everywhere (corner, card, moment). They take the props of `parts.ts` and nothing else. What is next, the counts and the way to a title are in `model.ts`, sentences in `texts.ts`, where a quest leads in `go.ts`, pictures in `pictures.ts`. Another look replaces the components and leaves those alone.
- **What is next** (`nextQuest`): what was opened again, then the first three steps, then the chapter of the quest that was done last.
- **The guild's ideas** are the board of `shared/grow/quests.ts`. An idea that is done is handed in when the page shows it (`ideas.ts`), so the next day has a new one. There is no page yet to make, plant or give things, so `NOW` in `main/town/grow.ts` has `hands: false` and the guild asks for none of it; `first.give` has `needs: 'no_page'` for the same reason. Take both out with that page.
- **Which player is you** is asked in the book and in its Minecraft chapter (`WhoAreYou.tsx`), nowhere else.
- **The moment** (`news.ts`, `QuestMoment.tsx`): what was finished is kept in the settings (`island_seen.quests`) until the player is on the bare town, and told there once, before a new level. Never over a page, a call or a game. More than two at once, and everything from before the book, are one sentence.
- **In her chat** (`chatRows.ts`) a finished quest is a quiet line between the messages. It comes from the book each time and is written nowhere: no transcript has it and no companion is told. Only on the island, and only what was done since the book is there.
- A level is never a title (product call 261231).
- The pictures in `quests/art` are put together from pieces of the island and of our games. No image model was asked for them.

## How it works

- **The book is the only store.** Finished quests, points, titles and what is worn are in the island's book (`island-account.md`), written with its rules: nothing in there is a number one adds to, so counting again, a crash and a second computer never count twice. `Saved.quests` (`local.ts`) lies in the same file, is not sent to the account, and holds how far the transcripts were read, the names in Minecraft, the hours of the clock and what goes over several games.
- **`solve` (`engine.ts`)** takes facts and gives the book after them. The same facts may come as often as they like.
- **Two ways in** (`main/quests/quests.ts`). `look` reads the rows of the transcripts (calls, play sessions, typed lines), always the last two days again, because each companion's row is written for itself. `deed` is what a running game tells; it is in no transcript, so it is written down at once.
- **Once.** The first proof finishes a quest, and everybody who was there gets the points. A row that is written later and spans that moment adds its companion (`also`). Afterwards nothing counts until it is opened again; then only what began after that, and points only for who has none for it yet.
- **What counts at all** (long enough, spoken in, a game played to an end) is `judge` in `shared/grow`, the same rule the island grows by. The guild's three ideas of the day are still `shared/grow/quests.ts` and give no points; the book only counts how many were done (`counts.ideas`).
- **Several parts** (five people, ten games) are kept as marks in `book.counts`: `with:<who>`, `game:<who>:<game>`, `met:<a>:<b>`, each with the minute it was last. No window titles: a game has an id of our own list (`backseat/watchedGame.ts`) or it does not count.
- **A day** is the player's calendar day where the computer was then (`zones`), so a trip or a clock that is put right does not make two days out of one evening. A point a minute together, at most 20 a day with each; two things at once are one minute; ten of a day's points at most are for typed lines.

## What proves what

| | From | Where |
|---|---|---|
| Calls, talk, first line | rows of the transcript | `main/quests/rows.ts` |
| Together in a world, a party, Backseat | the times of the sessions, side by side | `atOnce` in `engine.ts` |
| Chess | the moves that are kept with a finished game | `chessDone` |
| Four in a Row | `event.four` in its row: every disc in order, read by playing them again | `fourDone` in `boards.ts` |
| Fleet Battle | `event.fleet` in its row: every shot of both sides, hit or not, and which ship it sank | `fleetDone` in `boards.ts` |
| Draw! | `event.draw` in its row: turn by turn, guessed or not | `draw/drawService.ts` |
| Backseat games | `event.watched` in its row; before T904 only what was started from a tile | `watchedInRow` |
| Minecraft | the game's message, by its code; near the companion a diamond picked up, an iron pickaxe held, wings worn | `observers/advancements.js`, `observers/deeds.js` |
| Don't Starve Together | what the helper sends: season, day, days left of the season, fire, machine and pot near the player, their ghost | `dontstarve/deeds.js` |
| Stardew Valley | only the calendar: a season that ended | `stardew/runtime.js` |
| The island | the party, the homes, the player's figure | `counting()` |

**A new deed**: post `{ type: 'deed', game, deed, ... }` from the adapter, map it to the quest in `main/quests/quests.ts`, take `needs` off the quest in `defs.ts`. Titles that could not be won follow by themselves.

**Minecraft, who is who** (`whoIs` in `local.ts`). A companion never counts, also when the bot was not told about the other one yet. The only person in the world is the player, unless somebody else was the first one seen alone here: then it is asked. With more: the name they said, else the one who was the only person there before, else `ask`. Somebody the player said no to is a stranger, except when they are the only person there: then it is asked once more, at most once while the companions are in the same world (`worldBegan` in `quests.ts`), because a wrong "no" would else keep the player out for good. A stranger's deed is never counted, and the name typed into Sei is not taken for a name in Minecraft. Creative and spectator mode do not count.

**The companion is told nothing of it.** The quest book has its own listener for the game's message (`observers/deeds.js`). Her chat handling (`behaviors/chat.js`) is not touched: to her an advancement is what it was before the quest book, almost always nothing. A line for it would be new prompt text for everybody, with and without the island.

**Chess, and what a companion decides.** Giving up and agreeing to a draw are the companion's choice, and a player can talk it into them, so neither proves anything. A game it gave up is a win only when the board says so (`main/quests/chessWon.ts`): the player is at least a rook ahead, and after every move the companion could make still at least a minor piece, with no mate against the player. It also needs the ten moves that a game without a winner needs. Else it is a finished game without a winner. `chess.nobody` needs a draw by the rules (stalemate, repetition, fifty moves, too few pieces), never an agreed one.

**Four in a Row and Fleet Battle** (`boards.ts`). The services write the moves into the row when a game ends, from the board in the main process; the winner is not written, it is worked out from the moves, and moves that do not end where the row says are no game (`bad_row`). A row from before this has no moves: it can be read as ever and proves nothing, not even time together.
- Only the player can give up. That is never an end and never a win. After ten moves (discs, or turns in Fleet Battle) it was time together, as in chess. In Four in a Row it is a loss (for `four.revenge`) only when the board was lost: the companion has its four with the next disc, whatever the player does.
- A game that was left, or cut off when the app was closed, is nothing: it proves nothing and does not stand between two wins either. So a player who leaves a bad round keeps the one they won before.
- `four.revenge` is with the same companion, within a quarter of an hour. `four.twice` is two rounds won one after the other, with anybody and however many days apart (`Local.four`); a round that was lost, drawn or given up in between ends it.
- `four.stop_three`: the companion would have had four with its next disc, the player put theirs there without winning by it, and won later. `star.five`: the line that won has five or more.
- `fleet.three_hits` may go over two turns. `fleet.smallest_first` is the destroyer, the only ship with two places. `fleet.last_boats`: each side had one ship left at the same moment. `star.unhit`: won, and no ship of the player's was hit at all. The single deeds also count in a battle that was given up after ten turns.
- For the island they are kinds of their own (`four`, `fleet` in `shared/grow`): they bring marble and glass, can be suggested as new, and no part of a house comes with them yet.

**Together.** What a companion does with the player there counts too: the machine, the pot and the fire in Don't Starve Together are seen standing near the player, not who made them. Such a quest is worded as done together, never as "you did" (`words.ts`). In Minecraft the game's message and a thing in the player's hand say that the player has it, not how they came by it: the companion may have led them there, or handed them the iron or the pickaxe. So those are worded as done together too. What a companion gets does not count, and neither does a diamond that was thrown to the player, unless the game itself announces it.

**A winter in Don't Starve Together** (`wildDay` in `local.ts`). `dst.winter` needs somebody there when it comes. `dst.whole_winter` may miss three days in all (`MOST_MISSED`), the first and the last included, and ends with a death that the app saw. She tells every day she sees, with the season and how long it still is, so one day in the autumn is enough to know when the winter began. What is not known counts as missed. The world is the one of the master shard (`worldSession`): the forest and the caves each have an id, and `link.session` is only the one she came to.

**When it cannot be written down now** (an account is being opened, the disk is full) a deed waits in memory with its own time, at most 50 and in their order, and is tried again with every look. It belongs to the profile it happened in and goes to no other, except with the island of the local profile when the player signs in. Signing in also takes the question that waits, the names and the winters along (`joinLocal`), and transcripts that came from the local profile are read from the beginning again (`questsImported`).

## Numbers

`quest_completed` (quest, chapter, proof, points, companions), `quests_past_counted` (quests, titles), `title_earned`, `title_worn` (title_id), `quest_reset`, `quest_player_named` (answer), `quest_proof_ignored` (game, reason: `companion`, `stranger`, `creative`, `unknown_player`, or why a transcript could not be read; `bad_row`: a row in it was broken and left out), `quest_book_error` (op: `count`, `save`, or `lost` for a deed that was given up; error_class), each once in a run. Never a name or a text. Ids are sent with an underscore (`minecraft_diamond`): with a dot `analyticsText.ts` takes them for the address of a server. The pages add `island_part` with `part: 'quests'`.

## Known limits

- A session counts when it ends. If the app is killed in the middle of one, it has no row, and only its deeds are kept.
- What happens in a game while the classic home is shown is not kept, except what is in the transcripts.
- Minecraft says an advancement once for each player and world. An old world stays silent about what was done there before.
- A world with commands can fake a message.
- Two companions whose sessions do not overlap by the times in their rows were not together, even by seconds: rows are written up to some seconds late.
- A deed that waits in memory is lost when the app is closed before it could be written down.
- `dst.whole_winter`: a player who died and came back while nobody was there, on one of the days that may be missing or on one day before she comes, is not seen. A player who is found dead in the spring may have died after the winter; it still does not count. A winter that was there before the app ever saw the world cannot be a whole one.
- After a "not me", what that person does in the same sitting is not kept, also when the "no" was wrong.
- A clock that was far ahead: the drawings go on counting when it is right again, but a quest that was finished or opened again meanwhile has that later date, and cannot be proven again before it.
- Two drawings that were begun signed out and in the account are not added up when signing in: the larger number stays.
- Two computers that were both offline and both finished the same quest: the companions of both get its points.
- Four in a Row and Fleet Battle played before their rows had the moves cannot be proven.
- Another player's companion looks like a person. The question may then have its name in it.

## Tests

`npx vitest run src/shared/quests src/main/quests src/main/islandAccount/account.test.ts src/main/profile/localImport.test.ts src/bot/adapter/minecraft/observers/advancements.test.js src/bot/adapter/dontstarve/deeds.test.js`. Against a real server: `scripts/quest-deeds-live.vitest.ts` (needs a server jar; see its head).
