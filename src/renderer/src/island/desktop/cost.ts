/**
 * How long this computer needs for one picture of the town (T904), from a few
 * that were measured. Pure.
 */
const KEEP = 24;
const ENOUGH = 6;
/** From so many on it is sure: until then the cost may also fall, later only rise. Starting up holds up the first ones. */
const SURE = 12;
/** So much time spent on two or more says enough for now: a computer this slow must not be kept at it for six. */
const SLOW_MS = 1500;
/** After this long it gets another chance: something else may have kept the graphics card busy. */
const AGAIN_MS = 10 * 60_000;

export class Cost {
  private had: number[] = [];
  private worst: number | null = null;
  private since = 0;

  /** ms of one picture. A picture of the whole island costs more than one at rest, and those are the ones to go by. */
  note(ms: number, now: number): void {
    // What is known stays until as much is known again, or a slow computer would work at full speed meanwhile.
    if (this.sure && now - this.since > AGAIN_MS) this.had = [];
    this.had.push(ms);
    if (this.had.length > KEEP) this.had.shift();
    const n = this.had.length;
    // The fourth part that took longest begins here: one that was held up for another reason changes nothing.
    const high = [...this.had].sort((a, b) => b - a)[Math.floor(n / 4)];
    if (n < ENOUGH) {
      if (this.worst === null && n >= 2 && this.had.reduce((a, b) => a + b, 0) >= SLOW_MS) this.worst = Math.min(...this.had);
    } else if (this.worst === null || n <= SURE || high > this.worst) {
      this.worst = high;
      this.since = now;
    }
  }

  get sure(): boolean {
    return this.had.length >= SURE;
  }
  /** null while too little is known. */
  get ms(): number | null {
    return this.worst;
  }
}
