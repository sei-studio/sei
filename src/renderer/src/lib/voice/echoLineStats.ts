/**
 * Holds a `mic_echo_line` (shared/micEchoLine.ts) until it is known whether
 * the player spoke again, then hands it to `send`. A line dropped by mistake
 * is usually said again; her own echo is not. Content-free: only times.
 */
import type { MicEchoLine } from '@shared/micEchoLine';

/** The player "said something again" when new speech starts this soon. */
export const SAID_AGAIN_MS = 5_000;
/** How long to wait for that speech to end and be transcribed. */
const SETTLE_MS = 15_000;
/** Per call. A mic that loops on her voice must not flood analytics. */
const MAX_PER_CALL = 40;

export interface EchoLineStats {
  /** The gate judged a line. `t0` / `end` = its audio's start and its last voice. */
  note(line: Omit<MicEchoLine, 'said_again'>, t0: number, end: number): void;
  /** A finished line with words in it, whatever becomes of it. */
  words(t0: number): void;
  /** The call is over: send what is waiting, start clean. */
  flush(): void;
}

export function createEchoLineStats(send: (line: MicEchoLine) => void): EchoLineStats {
  let sent = 0;
  let waiting: Array<{ line: Omit<MicEchoLine, 'said_again'>; t0: number; end: number; timer: ReturnType<typeof setTimeout> }> = [];
  const settle = (w: (typeof waiting)[number], again: boolean): void => {
    clearTimeout(w.timer);
    waiting = waiting.filter((x) => x !== w);
    send({ ...w.line, said_again: again });
  };
  return {
    note(line, t0, end) {
      if (sent >= MAX_PER_CALL) return;
      sent += 1;
      const w = { line, t0, end, timer: setTimeout(() => settle(w, false), SETTLE_MS) };
      waiting.push(w);
    },
    words(t0) {
      // A line reports its own words too (it is judged, then delivered).
      for (const w of [...waiting]) if (t0 > w.t0) settle(w, t0 - w.end <= SAID_AGAIN_MS);
    },
    flush() {
      for (const w of [...waiting]) settle(w, false);
      sent = 0;
    },
  };
}

/** From the system's name for the output device, read on this machine and never
 *  sent. Most Windows PCs call a headset on the front jack "Speakers". */
export function outputKindOf(label: string | undefined): MicEchoLine['output'] {
  const l = (label ?? '').toLowerCase();
  if (/head(phone|set)|earphone|earbud|airpod|\bbuds\b|hands-?free|ヘッド|イヤ[ホフ]|耳机|耳機|kopfh|casque|auricular|cuffie|fones|наушник|гарнитур/.test(l)) return 'headset';
  if (/speaker|スピーカー|扬声器|揚聲器|喇叭|lautsprecher|haut-parleur|altavoz|altoparlant|alto-falante|динамик|hdmi|displayport|monitor|\btv\b/.test(l)) return 'speakers';
  return 'unknown';
}
