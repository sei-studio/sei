/**
 * The titles a player can wear (T904). Which ones there are is not decided yet: put their names here (as English strings, translated like
 * every other text), and the corner and the card show the one that is worn. Without a name there is no line.
 */
const NAMES: Readonly<Record<string, string>> = {};

export const titleName = (id: string | null | undefined): string | null => (id ? (NAMES[id] ?? null) : null);
