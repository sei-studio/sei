/**
 * 261220 (Backseat speed): complete sentences off the front of a streamed
 * reply, so each can be spoken while the model is still writing the rest.
 *
 * Backseat used to wait for the whole reply before the first line went to
 * TTS. A 30-word answer is two or three sentences, and the player heard
 * nothing until the last one was written. Same boundary rule as the voice
 * chat stream (chatService takeSentences): sentence-ending punctuation
 * followed by whitespace, never after a digit ("1.5" stays whole), or a CJK
 * stop with or without a space. The last sentence of a reply has no
 * whitespace after it, so it always stays in `rest()` for the end of the turn.
 *
 * A sentence of MERGE_SHORT_CHARS or fewer ("oh.", "wait.") is not its own
 * line: it is held and spoken with the sentence after it, as in chat.
 *
 * Offsets are into the raw streamed text, so the caller can take sentences
 * one by one and stop at any point; whatever was not taken is `rest()`.
 * Pure (no clock, no I/O) so it is unit tested.
 */

export const MERGE_SHORT_CHARS = 10;

const BOUNDARY = /(?<!\d)[.!?]+\s+|[。！？]+\s*/g;

export interface StreamedSentence {
  /** The sentence (or a short lead-in plus the sentence after it), trimmed. */
  text: string;
  /** Offset in the raw text just past this sentence and its whitespace. */
  end: number;
}

export interface SentenceStream {
  /** Add a text delta. Returns every complete sentence after the taken point,
   *  in order (the same ones again on the next push if they are not taken). */
  push(delta: string): StreamedSentence[];
  /** Mark the raw text up to `end` as spoken. */
  take(end: number): void;
  /** Raw text from the taken point on. */
  rest(): string;
  /** How much raw text has been taken. 0 = nothing was spoken from the stream. */
  taken(): number;
}

export function createSentenceStream(mergeShortChars = MERGE_SHORT_CHARS): SentenceStream {
  let raw = '';
  let takenTo = 0;
  return {
    push(delta: string): StreamedSentence[] {
      raw += delta;
      const out: StreamedSentence[] = [];
      const re = new RegExp(BOUNDARY.source, 'g');
      re.lastIndex = takenTo;
      let spanStart = takenTo;
      let m: RegExpExecArray | null;
      while ((m = re.exec(raw)) !== null) {
        if (m[0].length === 0) {
          re.lastIndex += 1;
          continue;
        }
        const trailingWs = /\s*$/.exec(m[0])![0].length;
        const text = raw.slice(spanStart, m.index + m[0].length - trailingWs).trim();
        // A short lead-in rides with the next sentence (the span grows).
        if (text.length <= mergeShortChars) continue;
        out.push({ text, end: re.lastIndex });
        spanStart = re.lastIndex;
      }
      return out;
    },
    take(end: number): void {
      if (end > takenTo && end <= raw.length) takenTo = end;
    },
    rest(): string {
      return raw.slice(takenTo);
    },
    taken(): number {
      return takenTo;
    },
  };
}

/**
 * The whole of `text` as sentences (short lead-ins merged as above), the last
 * one included. For the end of a turn whose stream was held back: each
 * sentence is then judged as its own line, as it would have been streamed.
 */
export function splitSentences(text: string, mergeShortChars = MERGE_SHORT_CHARS): string[] {
  const st = createSentenceStream(mergeShortChars);
  const out: string[] = [];
  for (const sn of st.push(`${text.trimEnd()} `)) {
    out.push(sn.text);
    st.take(sn.end);
  }
  const tail = st.rest().trim();
  if (tail) out.push(tail);
  return out;
}
