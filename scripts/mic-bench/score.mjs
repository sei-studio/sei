/**
 * Mic bench, step 4: node scripts/mic-bench/score.mjs <out.jsonl...>
 *
 * opened  lines during which the level gate opened
 * first   of those, lines whose first word came back
 * words   words of ALL lines that came back (a line never opened counts 0)
 * wordsO  words of the opened lines only (the recognition alone)
 * For scenes without the player: false openings and false turns per minute.
 */
import fs from 'node:fs';

const NUM = { zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10' };
const toks = (s) => s.toLowerCase().replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean).map((w) => NUM[w] ?? w);
function lcs(a, b) {
  const d = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i += 1) for (let j = 1; j <= b.length; j += 1) d[i][j] = a[i - 1] === b[j - 1] ? d[i - 1][j - 1] + 1 : Math.max(d[i - 1][j], d[i][j - 1]);
  return d[a.length][b.length];
}
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '-').padStart(5);
const rows = process.argv.slice(2).flatMap((f) => fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
console.log('scene'.padEnd(20), 'opened first words wordsO  turns/min opens/min');
for (const r of rows) {
  const min = r.ms / 60_000;
  let opened = 0;
  let first = 0;
  let got = 0;
  let all = 0;
  let allO = 0;
  for (const l of r.lines) {
    const ref = toks(l.text);
    const o = r.open.some((x) => x.from < l.to && x.to > l.from);
    const text = r.heard.filter((h) => h.from < l.to + 300 && h.to > l.from - 100).flatMap((h) => toks(h.text));
    const n = lcs(ref, text);
    all += ref.length;
    got += n;
    if (!o) continue;
    opened += 1;
    allO += ref.length;
    if (text.includes(ref[0])) first += 1;
  }
  const L = r.lines.length;
  console.log(
    r.name.padEnd(20), L ? `${pct(opened, L)} ${pct(first, opened)} ${pct(got, all)} ${pct(got, allO)}` : ' '.repeat(23), r.gain ? `gain ${r.gain.gain} level ${r.gain.level === null ? '-' : Math.round(r.gain.level)}` : '',
    L ? '' : `${(r.heard.length / min).toFixed(1).padStart(9)} ${(r.open.length / min).toFixed(1).padStart(9)}  ${r.heard.slice(0, 4).map((h) => h.text).join(' | ').slice(0, 70)}`,
  );
}
