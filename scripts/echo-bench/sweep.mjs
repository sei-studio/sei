/**
 * Echo bench, step 4: replay other rules over the logged echo checks.
 *
 *   node scripts/echo-bench/sweep.mjs <file.jsonl>...
 *
 * Only a finished line judged after her voice had ended is replayed (what a
 * rule about "after she stopped" can change). `kept` counts the player's own
 * words let through; `hers` her voice let through that today's rule catches.
 */
import fs from 'node:fs';
const tok = (s) => (s ?? '').toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
const overlap = (a, b) => {
  const x = tok(a);
  const y = new Set(tok(b));
  return x.length ? x.filter((w) => y.has(w)).length / x.length : 0;
};
const rows = process.argv.slice(2).flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
const rules = { today: () => false };
for (const o of [100, 200, 300]) rules[`onset>=${o}`] = (c) => c.onset >= o;
for (const e of [300, 400, 500, 600, 700, 800]) rules[`speechEnd>=${e}`] = (c) => c.speechEnd !== null && c.speechEnd >= e;
const mine = [];
const hers = [];
const herTails = [];
for (const r of rows) {
  if (!r.finished) continue;
  for (const c of r.checks) {
    if (c.purpose !== 'utterance') continue;
    const his = r.kind !== 'none' && (overlap(r.say, c.text) >= 0.5 || overlap(c.text, r.say) >= 0.5);
    if (!his) herTails.push({ ...c, cond: r.cond, words: tok(c.text).length });
    if (c.echo) (his ? mine : hers).push({ ...c, cond: r.cond });
  }
}
console.log(`dropped today: player ${mine.length}, her ${hers.length}`);
for (const [name, f] of Object.entries(rules)) console.log(`${name}\tplayer kept ${mine.filter(f).length}/${mine.length}\ther let in ${hers.filter(f).length}/${hers.length}`);
const w = {};
for (const h of herTails) w[Math.min(h.words, 5)] = (w[Math.min(h.words, 5)] ?? 0) + 1;
console.log('not the player, finished lines by word count (5 = 5+):', JSON.stringify(w));
const ends = herTails.map((h) => h.speechEnd).filter((x) => x !== null).sort((a, b) => a - b);
console.log('their speechEnd p50/p90/p99/max:', [0.5, 0.9, 0.99, 1].map((p) => ends[Math.min(ends.length - 1, Math.floor(p * ends.length))]).join(' '));
for (const h of herTails.filter((x) => x.words >= 3)) console.log('  ', h.cond, h.onset, h.speechEnd, h.echo ? 'caught' : 'through', JSON.stringify(h.text));
