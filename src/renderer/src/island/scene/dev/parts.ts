/**
 * Every house part on every house from the two sides the town is seen from (the start, then the front), as sheets of small pictures, and a list of what is hidden, hangs in the air or
 * leaves the plot. No browser and no app needed:
 *   npx tsx src/renderer/src/island/scene/dev/parts.ts <folder> [slot,slot] [house,house]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { PARTS, SLOTS, type Slot } from '../../../../../shared/grow/parts';
import { cubes } from '../grow/body';
import { Dresser } from '../grow/dress';
import { MODELS } from '../layout';
import { R, type Vec3 } from '../math';
import { readModel, savePng, sheet, softPicture, type Picture } from './soft';

const [dir, only, houses] = process.argv.slice(2), WIDE = new Set<Slot>(['roof_edge', 'edge', 'path']);
mkdirSync(dir, { recursive: true });
const SIDES = [0, 7];
const cells: Record<'near' | 'wide', Picture[]> = { near: [], wide: [] }, key: Record<'near' | 'wide', string[]> = { near: [], wide: [] }, lines: string[] = [];
const slots = only && only !== 'all' ? only.split(',') : SLOTS;
for (const model of houses ? houses.split(',') : ['home', 'pot', 'penguin', 'stone-cottage', 'timber-house', 'sui']) {
  const raw = readModel(model), d = new Dresser(model, raw), t = MODELS[model].tiles!, top = MODELS[model].box[1][2];
  const solid = new Set(cubes(raw).map((c) => `${Math.floor(c.x * R)},${Math.floor(c.y * R)},${Math.floor(c.z * R)}`));
  for (const p of PARTS.values()) {
    if (!p.slot || !slots.includes(p.slot)) continue;
    const [all, part] = d.split({ slots: { [p.slot]: { part: p.id } }, paint: {} }), wide = WIDE.has(p.slot), name = wide ? 'wide' : 'near', half = t / 2, note: string[] = [];
    let mid: Vec3 = [half, half, top * 0.45];
    if (part.n) {
      const q = cubes(part), lo = [9, 9, 9], hi = [-9, -9, -9];
      let touch = false;
      for (const c of q) { [c.x, c.y, c.z].forEach((v, a) => { lo[a] = Math.min(lo[a], v); hi[a] = Math.max(hi[a], v); }); if (!touch) for (let a = -2; a < 3 && !touch; a++) for (let b = -2; b < 3 && !touch; b++) for (let e = -2; e < 3; e++) if (solid.has(`${Math.floor(c.x * R) + a},${Math.floor(c.y * R) + b},${Math.floor(c.z * R) + e}`)) { touch = true; break; } }
      if (!wide) mid = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
      if (!touch) note.push('in the air');
      const out = Math.max(-lo[0], -lo[1], hi[0] - t, hi[1] - t);
      if (out > 0.12) note.push(`${out.toFixed(2)} tiles over the plot`);
    } else if (p.id !== 'painted stars') note.push('not there');
    const [w, h] = wide ? [150, 190] : [64, 70], seen: number[] = [];
    for (const v of SIDES) {
      const s = softPicture([{ cloud: part, at: [0, 0, 0.03], half, id: 2 }, { cloud: all, at: [0, 0, 0], half, id: 1 }], v * 45, w, h, mid);
      seen.push(s.id.reduce((n, i) => n + (i === 2 ? 1 : 0), 0));
      cells[name].push(s);
    }
    key[name].push(`${model} | ${p.slot} | ${p.id}`);
    if (p.id !== 'painted stars') { if (Math.max(...seen) < 14) note.push('hardly seen'); else if (Math.min(...seen) < 5) note.push('seen from one side only'); }
    lines.push(`${model} | ${p.slot} | ${p.id} | pixels ${seen.join(' ')} | ${note.join(', ')}`);
  }
}
for (const [name, across, per] of [['near', 24, 600], ['wide', 8, 96]] as const) for (let n = 0; n * per < cells[name].length; n++) {
  savePng(`${dir}/${name}-${n}.png`, sheet(cells[name].slice(n * per, (n + 1) * per), across));
  writeFileSync(`${dir}/${name}-${n}.txt`, key[name].slice((n * per) / SIDES.length, ((n + 1) * per) / SIDES.length).map((k, i) => `row ${Math.floor(i / (across / SIDES.length)) + 1}, ${(i % (across / SIDES.length)) + 1}: ${k}`).join('\n'));
}
writeFileSync(`${dir}/list.txt`, lines.join('\n'));
