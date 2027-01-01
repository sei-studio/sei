/**
 * Mic bench (270102, T916), step 3: scenes through the real dictation.ts
 * (level gate, pre-roll, end of speech, delivery) in virtual time; the words
 * come from a local Whisper server (stt-server.mjs).
 *
 *   MIC_SCENES=<scenes.json dir> MIC_AUDIO=<dir of .s16> MIC_OUT=<file.jsonl> \
 *   MIC_STT=http://127.0.0.1:8741 npx vitest run --config scripts/mic-bench/vitest.config.mts
 *
 * MIC_SENS: the sensitivity slider (default 50). MIC_ONLY: a regular
 * expression over scene names. One JSON line per scene; score.mjs reads it.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { it, vi } from 'vitest';
import { createDictation } from '../../src/renderer/src/lib/voice/dictation';
import { micGateScale } from '../../src/renderer/src/lib/voice/micPrefs';

const { MIC_SCENES = '', MIC_AUDIO = '', MIC_OUT = '', MIC_STT = 'http://127.0.0.1:8741', MIC_SENS = '50', MIC_ONLY = '.' } = process.env;
const FRAME = 2048;
const STT_MS = 500;

interface Scene { name: string; kind: string; room: string; level: number; ms: number; lines: Array<{ text: string; sid: number; from: number; to: number }> }

const CACHE = process.env.MIC_CACHE ?? `${MIC_OUT}.cache.json`;
const cache: Record<string, string> = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, 'utf8')) : {};
async function words(audio: Float32Array): Promise<string> {
  const body = Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength);
  const key = createHash('sha1').update(body).digest('hex');
  cache[key] ??= await new Promise<string>((res, rej) => {
    const req = http.request(MIC_STT, { method: 'POST', headers: { 'content-length': body.length } }, (r) => {
      let t = '';
      r.on('data', (d) => (t += d));
      r.on('end', () => res(t.trim()));
    });
    req.on('error', rej);
    req.end(body);
  });
  return cache[key];
}

let node: { port: { onmessage: ((e: { data: unknown }) => void) | null } } | null = null;
const wire = { connect: () => {}, disconnect: () => {} };
class FakeContext {
  destination = {};
  audioWorklet = { addModule: async () => {} };
  close = async () => {};
  createMediaStreamSource = () => wire;
  createGain = () => ({ gain: { value: 0 }, ...wire });
}
class FakeNode {
  port = { onmessage: null };
  connect(): void {}
  disconnect(): void {}
  constructor() {
    node = this;
  }
}

async function run(s: Scene): Promise<object> {
  const b = fs.readFileSync(path.join(MIC_AUDIO, `${s.name}.s16`));
  const pcm = Float32Array.from(new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.byteLength & ~1))), (v) => v / 32768);
  vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('AudioWorkletNode', FakeNode);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }], getAudioTracks: () => [] }) } });
  const t0 = Date.now();
  const jobs: Array<{ audio: Float32Array; done: (t: string) => void }> = [];
  const heard: Array<{ text: string; from: number; to: number }> = [];
  const open: Array<{ from: number; to: number }> = [];
  let noWords = 0;
  let passes = 0;
  const d = await createDictation({
    localModel: 'none',
    gateScale: micGateScale(Number(MIC_SENS)),
    // MIC_SAVED: a microphone somebody was heard on before, at this level.
    micLevels: { read: () => (process.env.MIC_SAVED ? Number(process.env.MIC_SAVED === 'own' ? s.level : process.env.MIC_SAVED) : null), write: () => {} },
    onStatus: () => {},
    onUtterance: (text, span) => void heard.push({ text, from: span!.t0 - t0, to: (span!.speechEnd ?? span!.t1) - t0 }),
    onNoWords: () => void (noWords += 1),
    onSpeechActive: (on) => {
      const at = Date.now() - t0;
      if (on) open.push({ from: at - 128, to: at });
      else if (open.length) open[open.length - 1].to = at;
    },
    cloudTranscribe: (audio) => {
      passes += 1;
      return new Promise((res) => jobs.push({ audio, done: (t) => setTimeout(() => res(t), STT_MS) }));
    },
  });
  const levels: number[] = [];
  const ticks = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(0);
    while (jobs.length) {
      const j = jobs.shift()!;
      j.done(await words(j.audio));
    }
    await vi.advanceTimersByTimeAsync(0);
  };
  for (let i = 0; i + FRAME <= pcm.length; i += FRAME) {
    await vi.advanceTimersByTimeAsync(128);
    const f = pcm.slice(i, i + FRAME);
    levels.push(Math.sqrt(f.reduce((a, v) => a + v * v, 0) / FRAME));
    node!.port.onmessage?.({ data: f });
    await ticks();
  }
  for (let i = 0; i < 20; i += 1) {
    await vi.advanceTimersByTimeAsync(128);
    await ticks();
  }
  const open_ = d.micLevel().openLevel;
  const gain = (d as { micGain?: () => object }).micGain?.() ?? null;
  d.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  return { ...s, sens: Number(MIC_SENS), heard, open, noWords, passes, openLevel: open_, gain, levels: levels.map((v) => Math.round(v * 1e5) / 1e5) };
}

it('mic bench', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const scenes = (JSON.parse(fs.readFileSync(path.join(MIC_SCENES, 'scenes.json'), 'utf8')) as Scene[])
    .filter((s) => new RegExp(MIC_ONLY).test(s.name) && fs.existsSync(path.join(MIC_AUDIO, `${s.name}.s16`)));
  fs.writeFileSync(MIC_OUT, '');
  for (const s of scenes) {
    fs.appendFileSync(MIC_OUT, `${JSON.stringify(await run(s))}\n`);
    fs.writeFileSync(CACHE, JSON.stringify(cache));
  }
  log.mockRestore();
});
