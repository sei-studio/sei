/**
 * Speak the lines of scripts/ktane/bombs.ts with the app's own free on-device
 * voice pack (libritts_r, 904 speakers). Costs nothing and downloads nothing:
 *
 *   npx tsx scripts/ktane/make-voice-audio.ts <model dir> <out dir> [bomb,bomb]
 *
 * Out: <clip id>.f32 (16 kHz mono float32) and index.json. A clip that is
 * already there is kept, so a changed line costs only its own clip.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { BOMBS, spokenLines } from './bombs';
import { clipId } from './voiceScore';

const [modelDir, outDir, only] = process.argv.slice(2);
if (!modelDir || !outDir) throw new Error('usage: make-voice-audio.ts <model dir> <out dir> [bomb,bomb]');
fs.mkdirSync(outDir, { recursive: true });
const sherpa = createRequire(import.meta.url)('sherpa-onnx-node');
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

/** Windowed-sinc resample to 16 kHz (as scripts/echo-bench/make-audio.mjs). */
function to16k(x: Float32Array, rate: number): Float32Array {
  if (rate === 16000) return Float32Array.from(x);
  const out = new Float32Array(Math.floor((x.length * 16000) / rate));
  const fc = Math.min(1, 16000 / rate);
  for (let i = 0; i < out.length; i += 1) {
    const c = (i * rate) / 16000;
    for (let k = Math.max(0, Math.ceil(c - 16)); k <= c + 16 && k < x.length; k += 1) {
      const d = c - k;
      const sinc = d === 0 ? fc : Math.sin(Math.PI * d * fc) / (Math.PI * d);
      out[i] += x[k] * sinc * (0.5 + 0.5 * Math.cos((Math.PI * d) / 16.5));
    }
  }
  return out;
}

const index: Record<string, { text: string; bomb: string; ms: number }> = {};
for (const b of BOMBS.filter((x) => !only || only.split(',').includes(x.id))) {
  for (const text of spokenLines(b)) {
    const id = clipId(text, b.voice);
    const file = path.join(outDir, `${id}.f32`);
    if (!fs.existsSync(file)) {
      const a = tts.generate({ text, sid: b.voice.sid, speed: b.voice.speed });
      const pcm = to16k(a.samples, a.sampleRate);
      const rms = Math.sqrt(pcm.reduce((s, v) => s + v * v, 0) / Math.max(1, pcm.length)) || 1;
      // Speech at -23 dBFS; the room is low-passed noise (a fan) under it.
      const noise = b.voice.snrDb === undefined ? 0 : 0.07 / 10 ** (b.voice.snrDb / 20);
      let seed = parseInt(id.slice(0, 8), 16) || 1;
      let low = 0;
      for (let i = 0; i < pcm.length; i += 1) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        low = 0.8 * low + 0.6 * (seed / 2147483648 - 1); // unit-noise RMS 0.577
        pcm[i] = Math.max(-1, Math.min(1, (pcm[i] * 0.07) / rms + (low * noise) / 0.577));
      }
      fs.writeFileSync(file, Buffer.from(pcm.buffer));
    }
    index[id] = { text, bomb: b.id, ms: Math.round(fs.statSync(file).size / 64) };
  }
}
fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(index, null, 1));
const all = Object.values(index);
console.log(`${all.length} clips, ${(all.reduce((s, c) => s + c.ms, 0) / 60000).toFixed(1)} min`);
const long = all.filter((c) => c.ms > 15_000);
if (long.length) console.log(`over 15 s (a call would cut these in two): ${long.map((c) => `"${c.text.slice(0, 40)}" ${(c.ms / 1000).toFixed(1)}s`).join('; ')}`);
