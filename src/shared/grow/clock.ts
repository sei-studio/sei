/**
 * Island time (T845). The computer's clock can jump, run ahead, fall back or change its time zone, and nobody may lose or win anything by
 * that. So the island keeps its own count of days and only lets it follow the clock:
 *
 *   - It never goes back. A clock that goes back gives nothing until it has caught up again.
 *   - `age` grows with real days, at most MOST_AT_ONCE after a long time away.
 *   - `days` counts days somebody was here. A new date alone is not enough: as many days must have gone by, give or take one, so changing
 *     the time zone back and forth makes no second day.
 *   - A clock that is still behind on the next day was wrong before: from then on it counts again, without giving the same days twice.
 *
 *   - Whatever a clock that ran ahead gave is worked off when it is right again: over its whole life the basket never gives more than the
 *     time since the island began.
 *
 * Somebody who sets the clock forward and leaves it there cannot be told from somebody who was away. They get what one visit after a long
 * time away gives.
 */
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const JUMP = 36 * HOUR;
export const MOST_AT_ONCE = 21;
/** Days that a wrong clock gave are worked off too, but not more than this: it may have been a mistake, and the island would stand still. */
const MOST_DEBT = 1;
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
  /** Days that were given early, and are not given again. */
  owed: number;
  /** When the island began, and the hours the basket was filled for since. */
  born: number;
  hours: number;
  /** A clock that is behind, and since when. */
  low: { from: number; last: number; date: string; dates: number } | null;
}

/** The last day asked for: tens of thousands of lines are asked one after the other, most of them of the same day. */
let lastDay = { n: NaN, date: '' };
/** The player's calendar day. `tz`: minutes east of UTC. */
export function dateOf(ms: number, tz: number): string {
  const n = Math.floor((ms + (Number.isFinite(tz) ? Math.max(-720, Math.min(840, tz)) : 0) * 60_000) / DAY);
  if (n !== lastDay.n) {
    const d = new Date(n * DAY);
    lastDay = { n, date: Number.isNaN(d.getTime()) ? '1970-01-01' : d.toISOString().slice(0, 10) };
  }
  return lastDay.date;
}

export const newClock = (now: number, tz: number): Clock => ({
  anchor: now, base: 0, age: 0, last: now, days: 1, daysBase: 1, date: dateOf(now, tz), owed: 0, born: now, hours: 0, low: null,
});

export interface Tick {
  clock: Clock;
  /** Hours to fill the basket for. */
  hours: number;
  /** The days that begin now, oldest first; the last may be today. Empty: still the same day. */
  begun: string[];
  /** The clock is behind and nothing goes by. */
  held: boolean;
}

/** `most`: hours after which the basket is full. `played`: dates on which something was done while the island was not open. */
export function tick(was: Clock, now: number, tz: number, most: number, played: readonly string[] = []): Tick {
  const c: Clock = { ...was, low: was.low && { ...was.low } };
  const still = (): Tick => ({ clock: c, hours: 0, begun: [], held: true });
  if (!Number.isFinite(now) || now < TOO_EARLY) return still();
  const today = dateOf(now, tz);

  if (now < c.anchor) {
    if (!c.low || now < c.low.from) c.low = { from: now, last: now, date: today, dates: 1 };
    else if (today > c.low.date && now - c.low.last > DAY / 4) c.low = { ...c.low, last: now, date: today, dates: c.low.dates + 1 };
    if (c.low.dates < 2 || now - c.low.from < 20 * HOUR) return still();
    // The next day it is still like this: this is the right time, and the one before was not.
    const born = Math.min(c.born, now);
    const real = (now - born) / DAY;
    const days = Math.max(1, c.days - MOST_DEBT, Math.min(c.days, Math.floor(real) + 1));
    const last = now + Math.max(0, c.hours * HOUR - (now - born));
    return { clock: { anchor: now, base: c.age, age: c.age, last, days: c.days, daysBase: days, date: today, owed: Math.min(MOST_DEBT, Math.max(0, c.age - Math.floor(real))), born, hours: c.hours, low: null }, hours: 0, begun: [], held: false };
  }
  c.low = null;
  const passed = Math.max(0, now - c.last);
  const hours = Math.min(most, passed / HOUR);
  c.hours += hours;
  const whole = Math.floor((now - c.anchor) / DAY);
  const target = c.base + whole - c.owed;
  const grown = Math.max(0, Math.min(MOST_AT_ONCE, target - c.age));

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
    c.owed = Math.max(0, c.age - target);
    c.anchor += whole * DAY;
    c.base = c.age;
    c.daysBase = c.days;
  }
  c.last = Math.max(c.last, now);
  return { clock: c, hours, begun, held: false };
}
