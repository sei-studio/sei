/**
 * The things of the kit that people carry or have beside them, drawn once from the front into acts/kit.json. Again after one of them changed:
 *   npx tsx src/renderer/src/island/scene/dev/kit.ts
 */
import { writeFileSync } from 'node:fs';
import { PIECES } from '../grow/parts';
import { thingOf } from '../grow/make';
import { softPicture } from './soft';

const NAMES = ['telescope', 'crates', 'kettle', 'watering can', 'apples', 'toy boat', 'flower pot', 'basket', 'stump seat'];
const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&()*+,-/:;<=>?@[]^_{|}~';
const out: Record<string, { pal: Record<string, string>; rows: string[] }> = {};
for (const name of NAMES) {
  if (!PIECES[name]) throw new Error(`no part ${name}`);
  const p = softPicture([{ cloud: thingOf({ part: name }, null), at: [0, 0, 0] }], 0, 48, 48, [0, 0, 0.3]), key = new Map<string, string>(), rows: string[] = [];
  for (let y = 0; y < p.h; y++) {
    let r = '';
    for (let x = 0; x < p.w; x++) {
      const o = y * p.w + x;
      if (!p.id[o]) { r += '.'; continue; }
      const c = '#' + [0, 1, 2].map((k) => p.px[o * 3 + k].toString(16).padStart(2, '0')).join('');
      if (!key.has(c)) key.set(c, LETTERS[key.size]);
      r += key.get(c);
    }
    rows.push(r);
  }
  const full = rows.filter((r) => /[^.]/.test(r)), left = Math.min(...full.map((r) => r.search(/[^.]/))), right = Math.max(...full.map((r) => r.replace(/\.+$/, '').length));
  out[name] = { pal: Object.fromEntries([...key].map(([c, k]) => [k, c])), rows: full.map((r) => r.slice(left, right)) };
  console.log(name, right - left, full.length, key.size);
}
writeFileSync(new URL('../acts/kit.json', import.meta.url).pathname, `${JSON.stringify(out, null, 1)}\n`);
