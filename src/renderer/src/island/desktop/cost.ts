/**
 * How long this computer needs for one picture of the town (T904), from a few
 * that were measured. Pure.
 */
const KEEP = 24;
const ENOUGH = 6;
/** After this long it gets another chance: something else may have kept the graphics card busy. */
const AGAIN_MS = 10 * 60_000;

export class Cost {
  private had: number[] = [];
  private worst: number | null = null;
  private since = 0;

  /** ms of one picture. A picture of the whole island costs more than one at rest, and those are the ones to go by. */
  note(ms: number, now: number): void {
    if (this.worst !== null && now - this.since > AGAIN_MS) {
      this.worst = null;
      this.had = [];
    }
    this.had.push(ms);
    if (this.had.length > KEEP) this.had.shift();
    if (this.had.length < ENOUGH) return;
    // The fourth part that took longest begins here: one that was held up for another reason changes nothing.
    const high = [...this.had].sort((a, b) => b - a)[Math.floor(this.had.length / 4)];
    if (this.worst === null || high > this.worst) {
      this.worst = high;
      this.since = now;
    }
  }

  /** null while too little is known. */
  get ms(): number | null {
    return this.worst;
  }
}
