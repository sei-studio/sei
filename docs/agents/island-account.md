# The island and the account (T845)

What an account remembers of its island (quests, titles, points, keepsakes, the look, the player's card, how it has grown) and the inbox. A library without pages: `src/main/islandAccount/` (files, sync, inbox), `src/shared/islandAccount/` (the book, letters and the joining, pure), `window.sei.islandAccount`. Only in a build with `VITE_SEI_ISLAND=1` and only while the island is the home; everything answers null otherwise, and the classic home reads, writes and sends nothing.

## How it works

- **The book** (`book.ts`) is one object in `<profile>/island/account.json`. Two computers may both have gone on offline, so `mergeBooks` has to give the same in any order and however often: a new field is a union, a highest number, an earliest time, or a `Choice` (the last one holds). Never a number that is added to. Points are written down as what they were for (the day, the quest) and counted from that, so nothing counts twice and no total drops. `book.test.ts` checks this with random books; give its `step` every new action.
- **A new field raises `BOOK_VERSION`.** An app that reads a newer book leaves it alone, here and in the account, and shows `sync: 'newer'`. Teach `readBook` the older version at the same time.
- **The game says what happened** (`gameActionSchema`: finish, title, talk, today, past, here, count, keep, since), from the main process: `islandAccount()?.act(...)` from `islandAccount/current.ts`. The window may only reset, wear, choose and take (`playerActionSchema`).
- **Growth** (`growth.ts`) has coins that are spent and cannot be added up. The farther island goes on with what the other has more of. It is read and written through `growJoin` in `town/grow.ts`, in turn with everything else that touches the file. What only concerns this computer (`today`, `seen`, `lines`, `late`) is not saved to the account.
- **The card**: name, figure and picture stay in the settings (`preferred_name`, `island_look`, `profile_picture`). A change there goes into the book with the next look at the account, and a later choice of another computer goes into the settings; then the push says `card: true` and the window has to read its config again. A page that keeps an old copy of the config and saves it writes the old name back.
- **When**: `sync()` when the island is shown and every hour; after a failure again in 1, 5 and 15 minutes; the book a minute after a change, then every 10 minutes at most. Signing out sends what is left, for 3 seconds at most. After quitting, the rest goes up with the next start.
- **Whose**: every step takes the active profile, reads the file, changes it and writes it; nothing stays in memory. What comes back counts only when the same profile is still active, and a session is only used for the folder of its own account. Keep to `withBook` and `inTurn`.
- **Signed out** it is all in the local profile. `bringLocal` takes it into the account with the import the player agrees to (`profile/localImport.ts`), then removes it there. Never from one account to another.
- **A new computer**: `sync` is `waiting` until the account was asked once. A page should wait a moment before it shows an empty island.

## The inbox

Letters come only from the team. They are plain text: draw them as text, never as HTML, and make no link out of an address. `picture` and `gift` are names; leave out one the app does not know. A letter to one player may be answered (`canAnswer`); an answer goes to the team and waits here without a connection. There is no way for players to write to each other, and there must not be one.

## Tests

`npx vitest run src/shared/islandAccount src/main/islandAccount`. `cloud.postgrest.test.ts` is skipped unless `ISLAND_REST_URL` and `ISLAND_JWT_SECRET` name a throwaway PostgREST (behind `/rest/v1`) with the tables and one letter to everybody and one to its first player.
