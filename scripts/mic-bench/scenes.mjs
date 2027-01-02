/**
 * Mic bench (270102, T916), step 1: what a microphone hears on a call, as one
 * long 16 kHz mono 16-bit file per scene plus where each line is in it.
 *
 *   node scripts/mic-bench/scenes.mjs <echo-bench audio dir> <out dir> [from]
 * SCENES_ONLY: a regular expression over scene names.
 *
 * The voices are echo-bench clips (make-audio.mjs). A scene's LEVEL is the
 * player's loud half in dBFS: -26 is an ordinary mic, the bench goes down from
 * there. Room sound (fan, hum, keys, breath, TV) is given against the
 * player at -26 and sinks with the mic, as a turned-down mic does; `hiss` is
 * the electronics and does not. `voice: false` leaves the player out: what
 * opens speech then is a false alarm. `from` starts elsewhere in the clip
 * list, for lines a constant was not chosen on.
 */
import fs from 'node:fs';
import path from 'node:path';

const [audio, out, fromArg] = process.argv.slice(2);
const RATE = 16_000;
const index = JSON.parse(fs.readFileSync(path.join(audio, 'index.json'), 'utf8'));
fs.mkdirSync(out, { recursive: true });
const amp = (db) => 10 ** (db / 20);
const pcm = (c) => {
  const b = fs.readFileSync(path.join(audio, c.file));
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};
function lcg(seed) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

const from = Number(fromArg ?? 0);
const players = index.filter((c) => c.kind === 'answer' || c.kind === 'other').filter((c) => c.text.split(/\s+/).length >= 2);
const LINES = 24;
const pick = (k, step = 37) => players[(from + k * step) % players.length];

/** Room sounds, each with its loud half at 1. */
const SOUNDS = {
  fan(len, rnd) {
    let a = 0;
    let b = 0;
    return Float32Array.from({ length: len }, () => {
      const w = 2 * rnd() - 1;
      a = 0.97 * a + 0.03 * w;
      b = 0.7 * b + 0.3 * w;
      return a * 3 + b * 0.5;
    });
  },
  hum: (len) => Float32Array.from({ length: len }, (_, i) => [50, 100, 150, 250].reduce((s, f, n) => s + Math.sin((2 * Math.PI * f * i) / RATE) / (n + 1), 0)),
  keys(len, rnd) {
    const x = new Float32Array(len);
    for (let t = 8000; t < len; t += Math.round((90 + 160 * rnd()) * 16) + (rnd() < 0.08 ? 24_000 : 0)) {
      const hit = 0.6 + 0.8 * rnd();
      for (let k = 0; k < 900 && t + k < len; k += 1) x[t + k] += hit * (2 * rnd() - 1) * Math.exp(-k / 220);
    }
    return x;
  },
  breath(len, rnd) {
    const x = new Float32Array(len);
    for (let t = 16_000; t < len; t += Math.round((2.6 + 1.4 * rnd()) * RATE)) {
      const n = Math.round((0.5 + 0.5 * rnd()) * RATE);
      let hp = 0;
      let lp = 0;
      for (let k = 0; k < n && t + k < len; k += 1) {
        const w = 2 * rnd() - 1;
        hp = 0.6 * hp + 0.4 * w;
        lp = 0.95 * lp + 0.05 * hp;
        x[t + k] = (hp - lp) * Math.sin((Math.PI * k) / n) ** 2;
      }
    }
    return x;
  },
  tv(len, rnd) {
    const x = new Float32Array(len);
    const pool = index.filter((c) => c.kind === 'her' || c.kind === 'pre');
    for (let t = 0; t < len; ) {
      const p = pcm(pool[Math.floor(rnd() * pool.length)]);
      x.set(p.subarray(0, Math.min(p.length, len - t)), t);
      t += p.length + 2000;
    }
    return x;
  },
};
function levelled(x) {
  const pw = [];
  for (let i = 0; i + 2048 <= x.length; i += 2048) pw.push(x.subarray(i, i + 2048).reduce((a, v) => a + v * v, 0) / 2048);
  const loud = pw.sort((a, b) => b - a).slice(0, Math.ceil(pw.length / 2)).filter((v) => v > 0);
  const g = 1 / Math.sqrt(loud.reduce((a, v) => a + v, 0) / loud.length);
  return x.map((v) => v * g);
}

/** name, level of the player, room sound in dBFS on the ordinary mic. */
const scenes = [];
const LEVELS = [-14, -20, -26, -32, -35, -38, -41, -44, -47, -50, -56];
const ROOMS = { still: null, fan: ['fan', -56], fanloud: ['fan', -46], hum: ['hum', -50], keys: ['keys', -44], tv: ['tv', -46] };
for (const [room, nz] of Object.entries(ROOMS)) {
  for (const level of LEVELS) scenes.push({ name: `say-${room}${level}`, kind: 'say', room, nz, level, voice: true });
}
const ALONE = { fan: ['fan', -46], hum: ['hum', -40], keys: ['keys', -38], keysloud: ['keys', -30], breath: ['breath', -36], tv: ['tv', -40], tvloud: ['tv', -34] };
for (const [room, nz] of Object.entries(ALONE)) {
  for (const level of [-14, -26, -38, -44, -50]) scenes.push({ name: `alone-${room}${level}`, kind: 'alone', room, nz, level, voice: false });
}

const HISS = -78;
const meta = [];
const only = new RegExp(process.env.SCENES_ONLY ?? '.');
for (const s of scenes.filter((x) => only.test(x.name))) {
  const rnd = lcg(99);
  const lines = [];
  let at = 9 * RATE; // the room is heard first, as in the ring and her greeting
  const clips = Array.from({ length: LINES }, (_, k) => pick(k));
  for (const [k, c] of clips.entries()) {
    lines.push({ at, c });
    at += c.ms * 16 + Math.round((1.5 + 0.1 * (k % 5)) * RATE);
  }
  const len = Math.ceil((at + RATE) / 2048) * 2048;
  const x = new Float32Array(len);
  const mic = amp(s.level + 26);
  if (s.voice) for (const l of lines) for (const [i, v] of pcm(l.c).entries()) x[l.at + i] += v * amp(-6) * mic;
  if (s.nz) for (const [i, v] of levelled(SOUNDS[s.nz[0]](len, rnd)).entries()) x[i] += v * amp(s.nz[1]) * mic;
  for (let i = 0; i < len; i += 1) x[i] = Math.max(-1, Math.min(1, x[i] + (2 * rnd() - 1) * Math.sqrt(3) * amp(HISS)));
  fs.writeFileSync(path.join(out, `${s.name}.s16`), Buffer.from(Int16Array.from(x, (v) => Math.round(v * 32767)).buffer));
  meta.push({
    name: s.name, kind: s.kind, room: s.room, level: s.level, ms: len / 16,
    lines: s.voice ? lines.map((l) => ({ text: l.c.text, sid: l.c.sid, from: l.at / 16 + l.c.voiceStartMs, to: l.at / 16 + l.c.voiceEndMs })) : [],
  });
}
fs.writeFileSync(path.join(out, 'scenes.json'), JSON.stringify(meta, null, 1));
console.log(`${meta.length} scenes, ${Math.round(meta.reduce((a, m) => a + m.ms, 0) / 60_000)} min`);
