/** What a layout of the quest book gets and gives back (T904). */
import type { Character } from '@shared/characterSchema';
import type { Chapter, QuestBookView, QuestView } from '@shared/quests';
import type { Way } from './go';
import type { GroupId } from './model';

/** Where in the book one is; also part of the page's view, so the way back finds it again. */
export interface At {
  group?: GroupId;
  chapter?: Chapter;
  quest?: string;
}
/** One of the things the guild asks for, or the plan the two of them made. */
export interface IdeaRow {
  key: string;
  text: string;
  way: Way;
  have: number;
  need: number;
  done: boolean;
  go: () => void;
}
export interface PlanRow {
  who: Character;
  title: string;
  text: string;
  word: string;
  go: () => void;
  dismiss: () => void;
}
export interface BookProps {
  /** Null while it is read, and when it cannot be. */
  view: QuestBookView | null;
  failed: boolean;
  at: At;
  party: readonly Character[];
  who: Character | null;
  nameOf: (id: string) => string | null;
  /** Null: the guild has not said anything yet. */
  ideas: readonly IdeaRow[] | null;
  plan: PlanRow | null;
  /** The first time: two lines of explanation. */
  help: React.ReactNode;
  /** "Which one is you?", when there is something to ask. */
  question: React.ReactNode;
  /** Why it could not be started. */
  note: string | null;
  wayOf: (q: QuestView) => Way | null;
  lockOf: (w: Way | null) => string | null;
  onOpen: (at: At) => void;
  onPick: (characterId: string) => void;
  onStart: (q: QuestView) => void;
  onAgain: (q: QuestView) => void;
  onRetry: () => void;
}
export interface TitlesProps {
  view: QuestBookView | null;
  failed: boolean;
  chosen: string | null;
  nameOf: (id: string) => string | null;
  onChoose: (title: string) => void;
  onWear: (title: string | null) => void;
  onRetry: () => void;
}
export interface MarkProps {
  title: string;
  /** One step larger. */
  big?: boolean;
  /** Not won yet. */
  off?: boolean;
}
