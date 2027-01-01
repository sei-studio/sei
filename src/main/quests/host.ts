/** Connects the quest book (quests.ts) to the running app. Loaded only by a build that has the island (index.ts, VITE_SEI_ISLAND=1). */
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { legacyMcUsernameFromName, mcUsernameFromName } from '../../bot/names.js';
import { IpcChannel } from '../../shared/ipc';
import { loadConfig } from '../configStore';
import { islandAccount } from '../islandAccount/current';
import { loadAnalytics } from '../lazyAnalytics';
import { getActiveScope, paths, profileRootFor } from '../paths';
import { onScopeSwitchStart, whenScopeSettled } from '../profile/scopeBarrier';
import { growJoin } from '../town/grow';
import { rowsSince } from '../town/growRows';
import { setQuests } from './current';
import { Quests, type QuestPerson } from './quests';

export function wireQuests(deps: { people(): Promise<QuestPerson[]>; send(channel: string, payload: unknown): void }): void {
  const q = new Quests({
    account: islandAccount,
    begun: () => stat(path.join(profileRootFor(getActiveScope()), 'island', 'account.json')).then(() => true, () => false),
    people: deps.people,
    mcNames: (name) => [mcUsernameFromName(name), legacyMcUsernameFromName(name)],
    hasLook: async () => !!(await loadConfig()).island_look,
    growth: async () => (await growJoin(() => null))?.growth ?? null,
    memoryDir: (id) => paths.memoryDir(id),
    rows: (id, from) => rowsSince(path.join(paths.memoryDir(id), 'chat.jsonl'), from),
    done: (d) => deps.send(IpcChannel.quests.done, d),
    report: (event, props) =>
      void loadAnalytics()
        .then((a) => a.capture(event, props))
        .catch(() => {}),
    now: Date.now,
    tz: () => -new Date().getTimezoneOffset(),
  });
  onScopeSwitchStart(() => void whenScopeSettled().then(() => q.switched()));
  setQuests(q);
}
