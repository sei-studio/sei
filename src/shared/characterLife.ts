/**
 * T806b (261226): the facts of a generated companion's own life, for the
 * prompt. The card (persona.expanded) keeps little of the biography the
 * character sheet holds, so "what do you do for a living?" got an invented
 * answer. The sheet travels with the character in metadata.soulcaster_sheet;
 * this reads the job and the backstory back out of it at run time, which also
 * covers companions whose card was written long ago.
 *
 * null when the sheet cannot be trusted to match the companion as it is now:
 *   - the player rewrote the prompt by hand (metadata.prompt_mode 'advanced');
 *   - the player renamed the companion, or changed the Backstory line of the
 *     persona source (it is a clipped or whole copy of the sheet's).
 * Whether the viewer may use it at all is the caller's call: the sheet of a
 * companion someone else shared is not moderated text (chatService).
 */
export interface CharacterLife {
  occupation: string;
  backstory: string;
}

/** Bounds a runaway sheet; 2,001 / 382 characters are the longest seen. */
const BACKSTORY_MAX = 2400;
const OCCUPATION_MAX = 400;

const squash = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
/** Spacing-blind: older sources doubled the space between sentences. */
const bare = (s: string): string => s.replace(/\s+/g, '');

export function characterLife(c: {
  name: string;
  persona: { source?: string | null };
  metadata?: unknown;
}): CharacterLife | null {
  const meta = (c.metadata ?? {}) as Record<string, unknown>;
  const sheet = meta.soulcaster_sheet as Record<string, unknown> | null | undefined;
  if (!sheet || typeof sheet !== 'object' || meta.prompt_mode === 'advanced') return null;

  const occupation = squash(sheet.occupation);
  const backstory = squash(sheet.backstory);
  if (!backstory || occupation.length > OCCUPATION_MAX || backstory.length > BACKSTORY_MAX) return null;
  if (squash(sheet.name) !== squash(c.name)) return null;

  const line = /^Backstory: (.+)$/m.exec(c.persona.source ?? '')?.[1];
  if (!line || !bare(backstory).startsWith(bare(line).replace(/…$/, ''))) return null;
  return { occupation, backstory };
}

/**
 * The block that follows the card in the persona system block. The last
 * paragraph is T806c: without it, companions talked to a player who was home
 * from work as if the player worked at the companion's own workplace.
 */
export function renderCharacterLife(name: string, life: CharacterLife): string {
  return [
    '# YOUR LIFE',
    `This is the life you have lived so far, told about you as ${name}. When someone asks about your work, your family or your past, answer from it in your own words, and the rest of the time leave it in the background.`,
    ...(life.occupation ? [`Your work: ${life.occupation}`] : []),
    `Your story: ${life.backstory}`,
    'That is your life, and the player has a separate one. When they talk about work or a long day, they mean their own job, somewhere you have never been. If they have not told you what they do, you do not know it yet, and you can ask them.',
  ].join('\n');
}
