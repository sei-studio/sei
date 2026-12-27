import { readFileSync } from 'node:fs';
import { CHARACTERS, type ProbeCharacter } from './characters';
import { HELD_SCENES } from './scenes.held';
import { CORE, SCENES, SMALL, type Scene } from './scenes';

export interface Job { scene: Scene; ch: ProbeCharacter; rep: number }

/** The scenes and characters this run asked for (PROBE_* in the README). */
export function jobs(surface: 'app' | 'game'): Job[] {
  const env = process.env;
  const list = (v?: string): string[] => (v ?? '').split(',').filter(Boolean);
  const extra = env.PROBE_SCENES ? (JSON.parse(readFileSync(env.PROBE_SCENES, 'utf8')) as Scene[]) : [];
  const all = env.PROBE_HELD === '1' ? HELD_SCENES : [...SCENES, ...extra];
  const only = list(env.PROBE_ONLY);
  const set = env.PROBE_SET || 'full';
  if (!['full', 'core', 'small'].includes(set)) throw new Error(`PROBE_SET=${set} is not one of full, core, small`);
  const scenes = all.filter((s) =>
    (surface === 'game' ? !s.typed : s.kind !== 'task') &&
    (!only.length || only.includes(s.id) || only.includes(`kind:${s.kind}`)) &&
    (set === 'full' || (set === 'small' ? SMALL : CORE).includes(s.id)));
  if (!scenes.length) throw new Error('no scene matches PROBE_ONLY and PROBE_SET');
  const names = list(env.PROBE_CHARS);
  const cast = env.PROBE_CAST ? (JSON.parse(readFileSync(env.PROBE_CAST, 'utf8')) as ProbeCharacter[]) : CHARACTERS;
  const chars = names.length ? cast.filter((c) => names.includes(c.key)) : cast;
  const shift = Number(env.PROBE_SHIFT ?? 0);
  const out: Job[] = [];
  // Characters rotate over the scenes, and over the reps of one scene.
  for (let rep = 0; rep < Number(env.PROBE_REPS ?? 1); rep++) {
    for (const scene of scenes) out.push({ scene, ch: chars[(all.indexOf(scene) + rep + shift) % chars.length], rep });
  }
  return out;
}

/** <PROBE_OUT>/<label>.<surface>-<arm>.<model>.h<hour>.json */
export function runName(surface: 'app' | 'game'): string {
  const e = process.env;
  const arm = e.PROBE_NAME ? e.PROBE_NAME : e.PROBE_ARM && e.PROBE_ARM !== 'src' ? e.PROBE_ARM : e.PROBE_TREE ? e.PROBE_TREE.replace(/\/+$/, '').split('/').pop() : 'src';
  const model = (e.PROBE_MODEL ?? 'cloud').replace(/[^\w.-]+/g, '_') + (e.PROBE_EFFORT ? `-${e.PROBE_EFFORT}` : '');
  return `${e.PROBE_LABEL ?? 'run'}.${surface}-${arm}.${model}.h${e.PROBE_HOUR ?? new Date().getHours()}${e.PROBE_HELD === '1' ? '.held' : ''}.json`;
}
