/**
 * Echo bench (261227), step 1: speak the bench lines with the app's own free
 * on-device voices (the 'tts-en' pack, sherpa-onnx). Nothing is downloaded
 * here and nothing is written to the repo:
 *
 *   node scripts/echo-bench/make-audio.mjs <model dir> <out dir>
 *
 * Out: <kind>-<id>-<n>-<sid>.f32, 16 kHz mono float32, plus index.json. The
 * companion speaks with the app's own en-f and en-m speakers; the players are
 * other speakers of the same 904-speaker model.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const sherpa = require('sherpa-onnx-node');
const [modelDir, outDir, held] = process.argv.slice(2);
if (!modelDir || !outDir) throw new Error('usage: make-audio.mjs <model dir> <out dir> [held]');
const lines = JSON.parse(fs.readFileSync(new URL(held ? './lines-held.json' : './lines.json', import.meta.url), 'utf8'));
fs.mkdirSync(outDir, { recursive: true });

const tts = new sherpa.OfflineTts({
  model: {
    vits: {
      model: path.join(modelDir, 'en_US-libritts_r-medium.onnx'),
      tokens: path.join(modelDir, 'tokens.txt'),
      dataDir: path.join(modelDir, 'espeak-ng-data'),
    },
    numThreads: 2,
    provider: 'cpu',
  },
  maxNumSentences: 1,
});

/** The app's en-f and en-m (src/main/speech/localVoice.ts). `held` = other
 *  lines and other voices, to check a constant on what it was not chosen on. */
const HER = held ? [12, 77] : [0, 50];
const PLAYERS = held ? [
  { sid: 310, speed: 1.1 },
  { sid: 25, speed: 1.0 },
  { sid: 440, speed: 1.3 },
] : [
  { sid: 90, speed: 1.0 },
  { sid: 200, speed: 1.15 },
  { sid: 100, speed: 1.05 },
  { sid: 333, speed: 1.25 },
];

/** Windowed-sinc resample to 16 kHz. */
function to16k(x, rate) {
  if (rate === 16000) return Float32Array.from(x);
  const n = Math.floor((x.length * 16000) / rate);
  const out = new Float32Array(n);
  const fc = Math.min(1, 16000 / rate);
  for (let i = 0; i < n; i += 1) {
    const c = (i * rate) / 16000;
    let s = 0;
    for (let k = Math.ceil(c - 16); k <= c + 16; k += 1) {
      if (k < 0 || k >= x.length) continue;
      const d = c - k;
      const sinc = d === 0 ? fc : Math.sin(Math.PI * d * fc) / (Math.PI * d);
      s += x[k] * sinc * (0.5 + 0.5 * Math.cos((Math.PI * d) / 16.5));
    }
    out[i] = s;
  }
  return out;
}

const index = [];
function say(kind, id, n, text, sid, speed) {
  const a = tts.generate({ text, sid, speed });
  const pcm = to16k(a.samples, a.sampleRate);
  // Level: speech RMS (over the loud part) to -20 dBFS; the bench scales it.
  const voiced = [];
  for (let i = 0; i + 512 <= pcm.length; i += 512) {
    let e = 0;
    for (let j = i; j < i + 512; j += 1) e += pcm[j] * pcm[j];
    voiced.push(Math.sqrt(e / 512));
  }
  const top = [...voiced].sort((p, q) => q - p).slice(0, Math.ceil(voiced.length / 2));
  const g = 0.1 / Math.sqrt(top.reduce((p, q) => p + q * q, 0) / top.length);
  for (let i = 0; i < pcm.length; i += 1) pcm[i] *= g;
  const loud = voiced.map((v) => v * g > 0.01);
  const file = `${kind}-${id}-${n}-${sid}.f32`;
  fs.writeFileSync(path.join(outDir, file), Buffer.from(pcm.buffer));
  index.push({
    file, kind, id, n, text, sid,
    ms: Math.round(pcm.length / 16),
    voiceStartMs: Math.max(0, loud.indexOf(true)) * 32,
    voiceEndMs: (loud.lastIndexOf(true) + 1) * 32,
  });
}

for (const l of lines) {
  for (const sid of HER) {
    say('pre', l.id, 0, l.pre, sid, 1);
    say('her', l.id, 0, l.her, sid, 1);
  }
  for (const p of PLAYERS) {
    l.answers.forEach((t, i) => say('answer', l.id, i, t, p.sid, p.speed));
    l.other.forEach((t, i) => say('other', l.id, i, t, p.sid, p.speed));
  }
}
fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(index, null, 1));
console.log(`${index.length} clips`);
