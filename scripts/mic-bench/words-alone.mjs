/**
 * Mic bench: recognition by itself. Every line is cut out of a scene at its
 * true bounds (the gate plays no part) and read as it is, and again with its
 * loud half brought to -26 dBFS.
 *
 *   node scripts/mic-bench/words-alone.mjs <scenes dir> <audio dir> <stt url> <scene regexp>
 */
import fs from 'node:fs';
import path from 'node:path';

const [scenes, audio, url, only] = process.argv.slice(2);
const NUM = { one: '1', two: '2', three: '3', four: '4', five: '5' };
const toks = (s) => s.toLowerCase().replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean).map((w) => NUM[w] ?? w);
const read = async (x) => (await fetch(url, { method: 'POST', body: Buffer.from(x.buffer, x.byteOffset, x.byteLength) })).text();
for (const s of JSON.parse(fs.readFileSync(path.join(scenes, 'scenes.json'), 'utf8'))) {
  const file = path.join(audio, `${s.name}.s16`);
  if (!s.lines.length || !new RegExp(only).test(s.name) || !fs.existsSync(file)) continue;
  const b = fs.readFileSync(file);
  const pcm = Float32Array.from(new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)), (v) => v / 32768);
  let n = 0;
  const got = [0, 0];
  for (const l of s.lines) {
    const x = pcm.slice(Math.round((l.from - 250) * 16), Math.round((l.to + 400) * 16));
    const pw = [];
    for (let i = 0; i + 512 <= x.length; i += 512) pw.push(x.subarray(i, i + 512).reduce((a, v) => a + v * v, 0) / 512);
    pw.sort((a, c) => c - a);
    const top = pw.slice(0, Math.ceil(pw.length / 2));
    const g = 0.05 / Math.sqrt(top.reduce((a, v) => a + v, 0) / top.length);
    const ref = toks(l.text);
    n += ref.length;
    for (const [k, y] of [x, x.map((v) => v * g)].entries()) {
      const t = toks(await read(y));
      got[k] += ref.filter((w) => t.includes(w)).length;
    }
  }
  console.log(s.name.padEnd(18), `as it is ${Math.round((100 * got[0]) / n)}%`.padEnd(16), `brought to -26 dBFS ${Math.round((100 * got[1]) / n)}%`);
}
