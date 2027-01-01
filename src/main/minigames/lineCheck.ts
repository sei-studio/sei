/**
 * A second look at one line she is about to say in a board game (T829).
 *
 * She often has the facts right and still gives a hit or a ship to the wrong
 * side in the line itself ("That one's yours" about her own hit). A small call
 * of its own reads the line next to the table, with both sides by name, and
 * says whether it claims something false. It knows nothing of her persona or
 * the chat, and it never writes a word she says. What happens to a line called
 * false is up to the runner (boardTurn.ts): after her move it is not said, an
 * answer to the player is asked for once more with the reason.
 *
 * PURE: the request and how its reply is read.
 */

export interface LineCheckInput {
  /** The game's name, as the player knows it. */
  game: string;
  me: string;
  player: string;
  /** The table with both sides by name; never her hidden cards. */
  table: string;
  /** What is false in this game besides a plain wrong fact, by name. */
  rules: string;
  /** What the player said that this line answers. */
  said?: ReadonlyArray<string>;
  /** What just happened, for a line about her own move. */
  moment?: string;
  line: string;
}

export const LINE_CHECK_MAX_TOKENS = 700;

/** The verdict tool: first what is true, then what the line says, then whether they clash. */
function checkTool(a: LineCheckInput): { name: string; description: string; input_schema: { type: 'object'; properties: Record<string, unknown>; required: string[] } } {
  const text = (description: string): { type: string; description: string } => ({ type: 'string', description });
  const asked = !!a.said?.length;
  return {
    name: 'verdict',
    description: 'Give the result of the check.',
    input_schema: {
      type: 'object',
      properties: {
        ...(asked
          ? { asked: text(`What ${a.player} asked or claimed about the game, with names in place of "I", "you", "my" and "your", and whether the table says ${a.player} was right. At most 30 words.`) }
          : {}),
        says: text(`What the line says about the game, with names in place of "I", "you", "my" and "your"${asked ? ', its first word included' : ''}. "nothing" when it says nothing about the game. At most 30 words.`),
        sends: text(`What the line tells ${a.player} to try, follow, finish or find next, and whether by the table that is ${a.player}'s to go for or ${a.me}'s. "nothing" when it sends ${a.player} nowhere. At most 20 words.`),
        table: text('What the table says about exactly that. At most 30 words.'),
        verdict: { type: 'string', enum: ['stands', 'false'], description: '"false" only when the table shows that something the line says is false, else "stands".' },
        why: text('When it is false: one short sentence with names that says what is true instead. Else empty.'),
      },
      required: [...(asked ? ['asked'] : []), 'says', 'sends', 'table', 'verdict', 'why'],
    },
  };
}

export function lineCheckRequest(a: LineCheckInput): {
  system: string;
  tools: unknown[];
  toolName: string;
  message: string;
} {
  const { me: M, player: P } = a;
  const tool = checkTool(a);
  return {
    system: [
      `You check one line from a game of ${a.game} between two friends, ${M} and ${P}. ${M} says the line out loud to ${P}. ` +
        `So in the line "I", "me", "my" and "mine" are ${M}, and "you", "your" and "yours" are ${P}: "my board" is ${M}'s board and "your board" is ${P}'s board. ` +
        `In what ${P} said it is the other way round: "I" and "my" are ${P}, "you" and "your" are ${M}.`,
      `Compare what the line says about the game with the table: who did it, whose it is, where, how many, who is ahead.`,
      a.rules,
      `When the line answers ${P}, its first word counts too. A yes, a no, "mine", "yours", "both" or "other way round" says something about what ${P} asked or claimed, and it is false when ${P} was right and the line says ${P} was wrong, or the other way round.`,
      `These are never false: teasing, boasting, threats, jokes, feelings, guesses, plans, how well somebody plays, not wanting to tell, and anything ${M} says or hints about where ${M}'s own hidden ships are, because ${M} may bluff about that. ` +
        'Something the table does not show is not false. A loose, short or clumsy way to say something true is not false. When you are not sure, it is not false.',
      `Answer with ${tool.name}().`,
    ].join('\n'),
    tools: [tool],
    toolName: tool.name,
    message: [
      `The table${a.moment ? ' now' : ''}:`,
      a.table,
      '',
      ...(a.moment ? [`What just happened: ${a.moment}`] : []),
      ...(a.said?.length ? [`${P} said to ${M}: ${a.said.map((q) => `"${q}"`).join(' ')}`] : []),
      `${M} says to ${P}: "${a.line}"`,
    ].join('\n'),
  };
}

/** The verdict, or null when there is none to read (then the line stands). */
export function readLineCheck(content: ReadonlyArray<{ type: string }>): { wrong: boolean; why: string } | null {
  for (const b of content) {
    if (b.type !== 'tool_use') continue;
    const input = (b as { input?: { verdict?: unknown; why?: unknown } }).input;
    if (input?.verdict !== 'false' && input?.verdict !== 'stands') return null;
    return { wrong: input.verdict === 'false', why: typeof input.why === 'string' ? input.why.trim() : '' };
  }
  return null;
}
