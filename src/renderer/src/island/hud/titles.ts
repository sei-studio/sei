/** The title a player wears (T904), by its id. Its look is quests/mark.ts. */
import { TITLE_NAMES } from '@shared/quests/words';

/** Null: none, or one this version does not know. */
export const titleName = (id: string | null | undefined): string | null => (id && Object.hasOwn(TITLE_NAMES, id) ? TITLE_NAMES[id] : null);
