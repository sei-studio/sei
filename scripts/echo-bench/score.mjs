/**
 * Echo bench, step 3: read the trial rows and count both directions.
 *
 *   node scripts/echo-bench/score.mjs <file.jsonl>...
 *
 * An answer trial is `kept` when words of what the player said reached the
 * companion, `echo` when the echo gate threw them away, `lost` when neither
 * happened (no words read, or taken for no interrupt). A trial where nobody
 * spoke counts what reached the companion as the player: `leak` with 1 or 2
 * words, `LEAK3` with 3 or more.
 */
import fs from 'node:fs';

const tok = (s) => (s ?? '').toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
export function overlap(a, b) {
  const x = tok(a);
  const y = new Set(tok(b));
  return x.length ? x.filter((w) => y.has(w)).length / x.length : 0;
}
export function verdict(r) {
  if (r.kind === 'none') {
    const n = Math.max(0, ...r.heard.map((h) => tok(h).length));
    return n >= 3 ? 'LEAK3' : n > 0 ? 'leak' : 'quiet';
  }
  const says = (t) => overlap(r.say, t) >= 0.5 || overlap(t, r.say) >= 0.5;
  if (r.heard.some(says)) return 'kept';
  if (r.checks.some((c) => c.echo && says(c.text))) return 'echo';
  return 'lost';
}
const rows = process.argv.slice(2).flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
const cells = new Map();
for (const r of rows) {
  const key = r.kind === 'none' ? `${r.cond}\tnobody` : `${r.cond}\t${r.kind} ${r.gap}ms`;
  const c = cells.get(key) ?? { n: 0, cut: 0 };
  c.n += 1;
  if (!r.finished) c.cut += 1;
  const v = verdict(r);
  c[v] = (c[v] ?? 0) + 1;
  if (v === 'kept' && r.heardAt) (c.waits ??= []).push(r.heardAt[r.heard.length - 1] - r.sayEnd);
  cells.set(key, c);
}
for (const [k, c] of cells) {
  const { n, cut, waits, ...v } = c;
  const wait = waits ? `\tlast word to sent p50 ${waits.sort((a, b) => a - b)[waits.length >> 1]} ms` : '';
  console.log(`${k}\tn=${n}\t${Object.entries(v).sort().map(([a, b]) => `${a}=${b}`).join(' ')}${cut ? `\tshe was cut in ${cut}` : ''}${wait}`);
}
