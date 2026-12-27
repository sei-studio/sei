/**
 * Speaker-tag backstop (T775, 261222). The prompt shows the chat as
 * "<name>: line", and the model now and then copies that format into its own
 * line ("Ha-rin: come on, I am trying"); once one tagged line is in the log it
 * tends to stick. A leading tag with the character's OWN name is a formatting
 * artifact, so it is removed; nothing else in the line is touched, and any
 * other name before a colon stays (it may be the start of a real sentence).
 * Exported for testing.
 */
export function stripSpeakerTag(line: string, aiName: string): string {
  const name = aiName.trim();
  if (!name) return line;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tag = new RegExp(`^\\s*${escaped}\\s*[:：]\\s*`, 'i');
  return tag.test(line) ? line.replace(tag, '').trim() : line;
}
