/**
 * Island time (T845). The computer's clock can jump, run ahead, fall back or change its time zone, and nobody may lose or win anything by
 * that. So the island keeps its own count of days and only lets it follow the clock:
 *
 *   - It never goes back. A clock that goes back gives nothing until it has caught up again.
 *   - `age` grows with real days, at most MOST_AT_ONCE after a long time away.
 *   - `days` counts days somebody was here. A new date alone is not enough: as many days must have gone by, give or take one, so changing
 *     the time zone back and forth makes no second day.
 *   - A clock that stays behind for three dates was wrong before: from then on it counts again, without giving the same days twice.
 *
 * Somebody who sets the clock forward and leaves it there cannot be told from somebody who was away. They get what one visit after a long
 * time away gives.
 */
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const JUMP = 36 * HOUR;
/** What the basket got from a wrong time, it does not get again. */
const EARLY = 3 * DAY;
export const MOST_AT_ONCE = 21;
/** Earlier than any version with an island: a clock that was never set. */
const TOO_EARLY = Date.UTC(2026, 0, 1);

export interface Clock {
  /** Whole days are counted from here, and `base` is how old the island was then. */
  anchor: number;
  base: number;
  age: number;
  /** The latest time seen; the basket fills from here. */
  last: number;
  days: number;
  daysBase: number;
  /** The running day, as the player's calendar has it. */
  date: string;
  /** Days given for the last jump, and days that were given early and are not given again. */
  lead: number;
  owed: number;
  /** A clock that is behind, and since when. */
  low: { from: number; last: number; date: string; dates: number } | null;
}

/** The player's calendar day. `tz`: minutes east of UTC. */
export function dateOf(ms: number, tz: number): string {
  const d = new Date(ms + (Number.isFinite(tz) ? Math.max(-720, Math.min(840, tz)) : 0) * 60_000);
  return Number.isNaN(d.getTime()) ? '1970-01-01' : d.toISOString().slice(0, 10);
}

export const newClock = (now: number, tz: number): Clock => ({
  anchor: now, base: 0, age: 0, last: now, days: 1, daysBase: 1, date: dateOf(now, tz), lead: 0, owed: 0, low: null,
});

export interface Tick {
  clock: Clock;
  /** Time that went by for the basket. */
  passed: number;
  /** The days that begin now, oldest first; the last may be today. Empty: still the same day. */
  begun: string[];
  /** The clock is behind and nothing goes by. */
  held: boolean;
}

/** `played`: dates on which something was done since the last look, while the island was not open. */
export function tick(was: Clock, now: number, tz: number, played: readonly string[] = []): Tick {
  const c: Clock = { ...was, low: was.low && { ...was.low } };
  const still = (): Tick => ({ clock: c, passed: 0, begun: [], held: true });
  if (!Number.isFinite(now) || now < TOO_EARLY) return still();
  const today = dateOf(now, tz);

  if (now < c.anchor) {
    if (!c.low || now < c.low.from) c.low = { from: now, last: now, date: today, dates: 1 };
    else if (today > c.low.date && now - c.low.last > DAY / 4) c.low = { ...c.low, last: now, date: today, dates: c.low.dates + 1 };
    if (c.low.dates < 3 || now - c.low.from < JUMP) return still();
    // It has been like this for three days: this is the right time, and the one before was not.
    const early = c.owed + Math.max(0, c.lead - (c.age - c.base));
    return { clock: { ...c, anchor: now, base: c.age, last: now + Math.min(EARLY, Math.max(0, c.last - now)), daysBase: c.days, date: today, owed: early, lead: 0, low: null }, passed: 0, begun: [], held: false };
  }
  c.low = null;
  const passed = Math.max(0, now - c.last);
  const whole = Math.floor((now - c.anchor) / DAY);
  const target = c.base + whole - c.owed;
  // Whoever was given days early once gets fewer the next time.
  const grown = Math.max(0, Math.min(MOST_AT_ONCE - Math.min(MOST_AT_ONCE, c.owed), target - c.age));

  const begun: string[] = [];
  const room = (): boolean => c.days < c.daysBase + whole + 1;
  for (const d of [...new Set(played)].sort()) {
    if (d > c.date && d < today && room()) {
      c.days += 1;
      c.date = d;
      begun.push(d);
    }
  }
  if (today > c.date && room()) {
    c.days += 1;
    c.date = today;
    begun.push(today);
  }
  c.age += grown;
  if (passed > JUMP) {
    // From here on anew, with what was given early still open.
    c.owed = Math.max(0, c.owed - whole);
    c.anchor += whole * DAY;
    c.base = c.age;
    c.daysBase = c.days;
    c.lead = grown;
  }
  c.last = Math.max(c.last, now);
  return { clock: c, passed, begun, held: false };
}
