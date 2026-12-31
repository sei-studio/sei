/** The ten steps of knowing each other (T904), from points that never drop. A level opens nothing; it is a name, and something to look at. */

/** Points a level starts at, and its name in English, for t(). */
export const LEVELS: readonly { from: number; name: string }[] = [
  { from: 0, name: 'Just met' },
  { from: 25, name: 'Familiar faces' },
  { from: 80, name: 'Good company' },
  { from: 180, name: 'Allies' },
  { from: 350, name: 'Confidants' },
  { from: 600, name: 'Partners in crime' },
  { from: 1000, name: 'Close as kin' },
  { from: 1600, name: 'Old souls' },
  { from: 2600, name: 'Inseparable' },
  { from: 4200, name: 'Fatebound' },
];

export interface Level {
  /** 1 to 10. */
  level: number;
  name: string;
  /** How far on the way to the next one, 0 to 1. Full after the last. */
  part: number;
}

export function levelOf(points: number): Level {
  const p = Number.isFinite(points) ? Math.max(0, points) : 0;
  const i = LEVELS.filter((l) => p >= l.from).length - 1;
  const next = LEVELS[i + 1];
  return { level: i + 1, name: LEVELS[i].name, part: next ? (p - LEVELS[i].from) / (next.from - LEVELS[i].from) : 1 };
}
