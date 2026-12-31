/**
 * Lines the audio queue gave up on by itself, for `voice_call_ended`
 * (261231, T879).
 *
 * A line that was synthesized but never played left no trace: the TTS counts
 * (`voice_lines`) say it was made, and nothing said it was not heard. Only the
 * renderer's hang-up carries these, per companion. Numbers and the closed
 * lists below, no words of the line.
 */

/** Why a line was not played: no audio came although synthesis ended well, the
 *  player could not decode it, or the browser refused to start it. A line cut
 *  off, superseded or whose synthesis failed is none of these. */
export const LINE_LOST_WHYS = ['empty', 'decode', 'refused'] as const;
export type LineLostWhy = (typeof LINE_LOST_WHYS)[number];

/** `late_ready` is not a loss: a line that was heard, although all of it was
 *  handed over before the player had read its first bytes. Until 261231 such a
 *  line was dropped, so this counts what that used to cost. */
export type LineTrouble = LineLostWhy | 'late_ready';

export interface CallLines {
  lost: number;
  /** The first one's reason. */
  lost_why?: LineLostWhy;
  late_ready: number;
}

export interface LineTally {
  note(characterId: string, what: LineTrouble): void;
  /** The counts for this companion, and forget them. */
  take(characterId: string): CallLines;
  /** A fresh call. */
  reset(): void;
}

export function createLineTally(): LineTally {
  const by = new Map<string, CallLines>();
  return {
    note(id, what) {
      const t = by.get(id) ?? { lost: 0, late_ready: 0 };
      by.set(id, t);
      if (what === 'late_ready') t.late_ready += 1;
      else {
        t.lost += 1;
        t.lost_why ??= what;
      }
    },
    take(id) {
      const t = by.get(id) ?? { lost: 0, late_ready: 0 };
      by.delete(id);
      return t;
    },
    reset: () => by.clear(),
  };
}

/** Main's read of the renderer's report, and the props: a bad or missing
 *  field left out alone. */
export function callLinesProps(raw: unknown): Record<string, number | string> {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const out: Record<string, number | string> = {};
  for (const [k, prop] of [['lost', 'voice_lines_lost'], ['late_ready', 'voice_lines_late_ready']] as const) {
    const v = r[k];
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100_000) out[prop] = v;
  }
  const why = LINE_LOST_WHYS.find((w) => w === r.lost_why);
  if (why) out.voice_lost_why = why;
  return out;
}
