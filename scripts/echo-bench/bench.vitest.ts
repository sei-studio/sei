/**
 * Echo bench (261227, T837): does a call lose a player who answers quickly in
 * the companion's own words, and does her own voice off the speakers become
 * the player's turn?
 *
 * REAL: useVoiceStore (startCall, micEchoCheck, the queue and mic callbacks,
 * dispatch), dictation.ts (VAD, barge stages, delivery), audioQueue.ts
 * (playhead, duck, clear), the words (Whisper on the simulated mic's audio).
 * SIMULATED: the audio element (a clip plays in virtual time, 'ended' fires
 * PAD_MS after its samples, as measured in Chrome with the queue's silent mp3
 * tail), the room (delay, velvet-noise reverb, level, noise), and what the
 * echo canceller leaves: `leakDb` is her level at the mic AFTER it. Both
 * voices are the app's on-device TTS model, different speakers.
 *
 *   BENCH_AUDIO=<make-audio out> BENCH_OUT=<dir> BENCH_STT=http://127.0.0.1:8737 \
 *   BENCH_SET=<a key of SETS> npx vitest run --config scripts/echo-bench/vitest.config.mts
 *
 * One JSON line per trial goes to $BENCH_OUT/<set>.jsonl; score.mjs reads it.
 * stt-server.py serves the words; make-audio.mjs makes the clips (add `held`
 * for other lines and voices); sweep.mjs replays other rules over the rows.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { MicEchoInfo } from '../../src/renderer/src/lib/voice/echoGate';

const RATE = 16_000;
const SUB = 256; // 16 ms
const FRAME = 2048;
/** 'ended' after the clip's last sample (measured in Chrome 154, 110 to 129 ms). */
const PAD_MS = 110;
const AUDIO = process.env.BENCH_AUDIO!;
const OUT = process.env.BENCH_OUT!;
const STT = process.env.BENCH_STT ?? 'http://127.0.0.1:8737';
const SET = process.env.BENCH_SET ?? 'smoke';
/** A quiet microphone (T916): everything in it is this much lower, dB, and
 *  calls before this one learned the player's level on it. */
const MIC_DOWN = Number(process.env.BENCH_MIC_DOWN ?? 0);
/** Nobody was heard on this microphone before. */
const MIC_NEW = process.env.BENCH_MIC_NEW === '1';
/** Only the player is this much lower: far from it, her speaker near it. */
const PLAYER_DOWN = Number(process.env.BENCH_PLAYER_DOWN ?? 0);

interface Clip {
  file: string;
  kind: 'her' | 'pre' | 'answer' | 'other';
  id: string;
  n: number;
  text: string;
  sid: number;
  ms: number;
  voiceStartMs: number;
  voiceEndMs: number;
}

interface Cond {
  name: string;
  /** Speaker path: from the element's sample to the mic, ms. */
  delay: number;
  rt60: number;
  /** Her level at the mic after echo cancellation, dBFS (null = headphones). */
  leakDb: number | null;
  noiseDb: number;
  playerDb: number;
  sttMs: number;
  /** Main thread stalled for this long across the end of her line. */
  stallMs?: number;
  /** A screen share is on, with game sound in the mic at this level. */
  gameDb?: number;
  /** Something else sounds in the room: at `db`, from `from` ms after her last
   *  sound for `dur` ms. `tv` is another voice from make-audio's lines. */
  nz?: { kind: 'fan' | 'type' | 'tv' | 'music'; db: number; from: number; dur: number };
}

const base: Cond = { name: '', delay: 40, rt60: 0.35, leakDb: null, noiseDb: -58, playerDb: -26, sttMs: 700 };
const phones: Cond = { ...base, name: 'headphones', delay: 20 };
const phonesBt: Cond = { ...base, name: 'headphones-bt', delay: 200 };
const spk = (leakDb: number, delay: number, rt60: number): Cond => ({
  ...base,
  name: `spk${leakDb}-d${delay}-rt${rt60}`,
  leakDb,
  delay,
  rt60,
});

/** Her voice off a speaker, near and quiet to far and loud. */
const ROOMS = [spk(-34, 100, 0.35), spk(-26, 200, 0.35), spk(-26, 300, 0.6), spk(-20, 400, 0.8)];
const NOISES = ['fan', 'type', 'tv', 'music'] as const;
const noisy = (conds: Cond[], kinds: readonly NonNullable<Cond['nz']>['kind'][], dbs: number[], from: number, dur = 3000): Cond[] =>
  conds.flatMap((c) => kinds.flatMap((kind) => dbs.map((db) => ({ ...c, name: `${c.name}|${kind}${db}@${from}`, nz: { kind, db, from, dur } }))));

type Trial = { kind: 'answer' | 'other' | 'none'; gap: number; pre: boolean };
const SETS: Record<string, { conds: Cond[]; gaps: number[]; kinds: Trial['kind'][]; perCell: number }> = {
  smoke: { conds: [phones, spk(-26, 300, 0.6)], gaps: [250], kinds: ['answer', 'none'], perCell: 4 },
  // Real answers, no leak at all.
  phones: { conds: [phones, phonesBt], gaps: [0, 150, 300, 600, 1000, 1500, 2000], kinds: ['answer'], perCell: 36 },
  phonesOther: { conds: [phones], gaps: [150, 600], kinds: ['other'], perCell: 24 },
  // The same with her voice in the room.
  spk: {
    conds: [spk(-42, 40, 0.35), spk(-34, 100, 0.35), spk(-34, 300, 0.6), spk(-26, 200, 0.35), spk(-26, 400, 0.6)],
    gaps: [0, 150, 300, 600, 1000],
    kinds: ['answer'],
    perCell: 24,
  },
  // Her voice alone: nobody answers.
  echo: {
    conds: [-42, -34, -26, -20].flatMap((l) =>
      [0, 100, 200, 300, 400].flatMap((d) => [spk(l, d, 0.35), spk(l, d, 0.8)]),
    ),
    gaps: [0],
    kinds: ['none'],
    perCell: 24,
  },
  // Outputs later than any headset or TV we know of.
  slow: {
    conds: [600, 800].flatMap((d) => [-34, -20].map((l) => spk(l, d, 0.6))),
    gaps: [0],
    kinds: ['none'],
    perCell: 24,
  },
  // From the slowest Bluetooth speakers to AirPlay.
  late: {
    conds: [500, 600, 1000, 1500, 2000].flatMap((d) => [spk(-34, d, 0.35), spk(-26, d, 0.35)]),
    gaps: [0],
    kinds: ['none'],
    perCell: 24,
  },
  // The same with noise in the room, and in a livelier one (T847).
  lateNoise: {
    conds: [1000, 2000].flatMap((d) => [spk(-20, d, 0.8), ...noisy([spk(-26, d, 0.35)], NOISES, [-42], -1500)]),
    gaps: [0],
    kinds: ['none'],
    perCell: 12,
  },
  // Answers on late speakers, counted from when the player hears her stop.
  lateQuick: {
    conds: [600, 1000, 1500, 2000].map((d) => spk(-30, d, 0.35)),
    gaps: [0, 200, 500, 1000],
    kinds: ['answer'],
    perCell: 12,
  },
  // What could be mistaken for a late speaker: a player who always answers
  // after the same time, a second voice, music; nothing of her in the mic.
  fooled: {
    conds: [phones, ...noisy([phones], ['tv', 'music'], [-38], -2500, 5000)],
    gaps: [800],
    kinds: ['answer'],
    perCell: 36,
  },
  // Nobody answers, but the room is not silent: noise from the end of her
  // line, from inside it, and louder from well inside it. It is misread more,
  // so she cuts herself off more.
  noise: { conds: noisy(ROOMS, NOISES, [-42, -32], -100), gaps: [0], kinds: ['none'], perCell: 12 },
  noiseUnder: { conds: noisy(ROOMS, NOISES, [-42, -32], -1500), gaps: [0], kinds: ['none'], perCell: 12 },
  noiseLoud: {
    conds: noisy([spk(-20, 200, 0.6), spk(-20, 300, 0.6), spk(-26, 300, 0.35)], ['type', 'tv', 'music'], [-32], -2500, 5000),
    gaps: [0],
    kinds: ['none'],
    perCell: 24,
  },
  // Short runs of an answer after her, and over her.
  quick: { conds: [phones, ...ROOMS.slice(0, 2)], gaps: [0, 200, 500, 1000], kinds: ['answer'], perCell: 18 },
  over: { conds: [phones, ...ROOMS.slice(0, 2)], gaps: [-800, -300], kinds: ['answer'], perCell: 18 },
  // The renderer's main thread hangs across the end of her line, so her last
  // words are handed over late.
  stall: {
    conds: [400, 800, 1500].flatMap((stallMs) => [-34, -26].map((l) => ({ ...spk(l, 100, 0.35), name: `stall${stallMs}-${l}`, stallMs }))),
    gaps: [0],
    kinds: ['none'],
    perCell: 24,
  },
  // For BENCH_MIC_DOWN: answers after her and over her, and nobody.
  mic: {
    conds: [phones, spk(-34, 100, 0.35), spk(-26, 300, 0.6)],
    gaps: [-600, 300, 1000],
    kinds: ['answer', 'none'],
    perCell: 12,
  },
  // For BENCH_MIC_NEW: some answer at once, some wait.
  micNew: {
    conds: [phones, spk(-34, 100, 0.35), spk(-26, 300, 0.6), spk(-34, 1500, 0.35)],
    gaps: [300, 1000, 3500],
    kinds: ['answer', 'none'],
    perCell: 12,
  },
  // Nobody answers, on an ordinary microphone that hears her faintly: nothing
  // may be learned from her.
  faint: {
    conds: [spk(-38, 100, 0.35), spk(-44, 300, 0.6), spk(-38, 800, 0.6), spk(-38, 1500, 0.35), spk(-44, 2400, 0.35)],
    gaps: [1000],
    kinds: ['none'],
    perCell: 16,
  },
  // The player starts before she has finished.
  overlap: {
    conds: [phones, spk(-34, 100, 0.35), spk(-26, 200, 0.35)],
    gaps: [-600, -400, -200],
    kinds: ['answer'],
    perCell: 24,
  },
  // A share with game sound in the mic.
  game: {
    conds: [
      { ...spk(-34, 100, 0.35), name: 'game-46', gameDb: -46 },
      { ...spk(-34, 100, 0.35), name: 'game-38', gameDb: -38 },
    ],
    gaps: [150, 600],
    kinds: ['answer', 'none'],
    perCell: 24,
  },
};

// ── clips ───────────────────────────────────────────────────────────────────
const index: Clip[] = JSON.parse(fs.readFileSync(path.join(AUDIO, 'index.json'), 'utf8'));
const pcmOf = new Map<string, Float32Array>();
function pcm(c: Clip): Float32Array {
  let p = pcmOf.get(c.file);
  if (!p) {
    const b = fs.readFileSync(path.join(AUDIO, c.file));
    p = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    pcmOf.set(c.file, p);
  }
  return p;
}
const amp = (db: number): number => 10 ** (db / 20);
const MIC_TRACK = { stop: () => {}, label: 'mic', getSettings: () => ({ deviceId: 'mic' }) };
const CLIP_RMS = 0.1; // make-audio.mjs levels speech to this

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** A room sound, levelled like the clips (its loud half at n.db). */
function roomNoise(n: NonNullable<Cond['nz']>, her: Clip, rnd: () => number): Float32Array {
  const len = n.dur * 16;
  const out = new Float32Array(len);
  if (n.kind === 'fan') {
    let a = 0;
    let b = 0;
    for (let i = 0; i < len; i += 1) {
      const w = 2 * rnd() - 1;
      a = 0.97 * a + 0.03 * w;
      b = 0.7 * b + 0.3 * w;
      out[i] = a * 3 + b * 0.5;
    }
  } else if (n.kind === 'type') {
    for (let t = 0; t < len; t += Math.round((90 + 160 * rnd()) * 16)) {
      const hit = 0.6 + 0.8 * rnd();
      for (let k = 0; k < 900 && t + k < len; k += 1) out[t + k] += hit * (2 * rnd() - 1) * Math.exp(-k / 220);
    }
  } else if (n.kind === 'tv') {
    const pool = index.filter((c) => c.kind === 'other' && c.id !== her.id);
    for (let t = 0; t < len; ) {
      const p = pcm(pool[Math.floor(rnd() * pool.length)]);
      out.set(p.subarray(0, Math.min(p.length, len - t)), t);
      t += p.length;
    }
  } else {
    const roots = [220, 174.6, 261.6, 196];
    for (let i = 0; i < len; i += 1) {
      const f = roots[Math.floor(i / 8000) % 4];
      const k = (i % 8000) / RATE;
      let v = 0;
      for (const m of [1, 1.25, 1.5, 2]) v += Math.sin((2 * Math.PI * f * m * i) / RATE);
      out[i] = v * (0.4 + 0.6 * Math.exp(-k * 6)) + (k < 0.03 ? 2 * (2 * rnd() - 1) : 0);
    }
  }
  const power: number[] = [];
  for (let i = 0; i + FRAME <= len; i += FRAME) power.push(out.subarray(i, i + FRAME).reduce((a, x) => a + x * x, 0) / FRAME);
  // Mean of the loud half of the frames.
  const loud = power.sort((a, b) => b - a).slice(0, Math.ceil(power.length / 2));
  const g = amp(n.db) / Math.sqrt(loud.reduce((a, x) => a + x, 0) / loud.length);
  return out.map((x) => x * g);
}

/** Direct sound plus velvet-noise reverb decaying 60 dB over rt60. */
function room(rt60: number, seed: number): Array<[number, number]> {
  const rnd = lcg(seed);
  const taps: Array<[number, number]> = [[0, 1]];
  const step = RATE / 1200;
  const n = Math.floor((rt60 * RATE) / step);
  const raw: Array<[number, number]> = [];
  for (let i = 1; i < n; i += 1) {
    const at = Math.floor((i + rnd()) * step) + 32;
    raw.push([at, (rnd() < 0.5 ? -1 : 1) * 10 ** ((-3 * at) / (rt60 * RATE))]);
  }
  const e = Math.sqrt(raw.reduce((a, [, g]) => a + g * g, 0));
  for (const [at, g] of raw) taps.push([at, (g / e) * 0.8]); // about +2 dB direct to reverb
  return taps;
}

// ── the simulated machine ───────────────────────────────────────────────────
const sim = {
  /** Virtual time, in samples since the call. */
  now: 0,
  speaker: new Float32Array(0),
  playing: new Set<FakeAudio>(),
  onStart: null as null | ((c: Clip, at: number) => void),
  onSound: null as null | ((c: Clip, at: number) => void),
  onEnded: null as null | ((c: Clip, at: number) => void),
};

/** A clip's bytes are its place in the index; the element looks it up. */
class FakeBlob {
  constructor(public parts: unknown[]) {}
}
const urls = new Map<string, FakeBlob>();
const bytesOf = (c: Clip): ArrayBuffer => new Uint32Array([index.indexOf(c), 0]).buffer;

class FakeAudio {
  volume = 1;
  muted = false;
  paused = true;
  duration = NaN;
  src: string;
  pos = 0;
  clip: Clip | null = null;
  private started = false;
  private ls = new Map<string, Set<() => void>>();
  constructor(url?: string) {
    this.src = url ?? '';
    if (url) {
      const buf = urls.get(url)?.parts[0];
      if (buf instanceof ArrayBuffer) this.clip = index[new Uint32Array(buf)[0]];
      if (this.clip) this.duration = this.clip.ms / 1000;
    }
  }
  get currentTime(): number {
    return this.pos / RATE;
  }
  addEventListener(t: string, f: () => void): void {
    if (!this.ls.has(t)) this.ls.set(t, new Set());
    this.ls.get(t)!.add(f);
  }
  removeEventListener(t: string, f: () => void): void {
    this.ls.get(t)?.delete(f);
  }
  private emit(t: string): void {
    const s = this.ls.get(t);
    if (!s) return;
    this.ls.delete(t); // every listener the queue adds is once
    for (const f of s) f();
  }
  async play(): Promise<void> {
    this.paused = false;
    sim.playing.add(this);
  }
  pause(): void {
    this.paused = true;
    sim.playing.delete(this);
  }
  step(): void {
    if (!this.clip || this.paused) return;
    if (!this.started) {
      this.started = true;
      sim.onStart?.(this.clip, sim.now);
      this.emit('playing');
    }
    const p = pcm(this.clip);
    const g = this.muted ? 0 : this.volume;
    const loudEnd = this.clip.voiceEndMs * 16;
    for (let i = 0; i < SUB && this.pos + i < p.length; i += 1) sim.speaker[sim.now + i] += p[this.pos + i] * g;
    if (this.pos < loudEnd && this.pos + SUB >= loudEnd) sim.onSound?.(this.clip, sim.now + (loudEnd - this.pos));
    this.pos += SUB;
    if (this.pos >= p.length + PAD_MS * 16) {
      this.pause();
      sim.onEnded?.(this.clip, sim.now);
      this.emit('ended');
    }
  }
}

let micNode: { port: { onmessage: ((e: { data: unknown }) => void) | null } } | null = null;
class FakeContext {
  state = 'running';
  currentTime = 0;
  destination = {};
  audioWorklet = { addModule: async () => {} };
  close = async () => {};
  resume = async () => {};
  addEventListener(): void {}
  removeEventListener(): void {}
  createMediaStreamSource(): unknown {
    return { connect: () => {}, disconnect: () => {} };
  }
  createGain(): unknown {
    return { gain: { value: 0 }, connect: () => {}, disconnect: () => {} };
  }
}
/** playbackReference.ts reads a clip's loudness from its bytes. */
class FakeDecoder {
  async decodeAudioData(b: ArrayBuffer): Promise<{ getChannelData: () => Float32Array }> {
    const p = pcm(index[new Uint32Array(b)[0]]);
    return { getChannelData: () => p };
  }
}
class FakeWorkletNode {
  port = { onmessage: null as ((e: { data: unknown }) => void) | null };
  constructor() {
    micNode = this;
  }
  connect(): void {}
  disconnect(): void {}
}

vi.mock('../../src/renderer/src/lib/voice/callTones', () => ({
  startRingtone: () => () => {},
  startAmbience: () => () => {},
  playConnectedChime: () => {},
  playHangupChime: () => {},
  playMuteClick: () => {},
}));
vi.mock('../../src/renderer/src/lib/voice/pitchBus', () => ({
  warm: () => {},
  attach: () => null,
  ready: () => false,
  pitchSourceFor: () => undefined,
}));
vi.mock('../../src/renderer/src/lib/voice/modelPrefetch', () => ({ prefetchVoiceModel: () => {} }));

const h = vi.hoisted(() => ({
  queue: null as null | { enqueue: (b: ArrayBuffer, id: string, text?: string) => void },
  onCheck: null as null | ((i: MicEchoInfo, onset: number, echo: boolean) => void),
  capture: null as unknown,
}));
vi.mock('../../src/renderer/src/lib/voice/audioQueue', async (orig) => {
  const real = await orig<typeof import('../../src/renderer/src/lib/voice/audioQueue')>();
  return {
    ...real,
    createAudioQueue: (...a: Parameters<typeof real.createAudioQueue>) => {
      const q = real.createAudioQueue(...a);
      h.queue = q;
      return q;
    },
  };
});
vi.mock('../../src/renderer/src/lib/voice/dictation', async (orig) => {
  const real = await orig<typeof import('../../src/renderer/src/lib/voice/dictation')>();
  return {
    ...real,
    createDictation: (o: Parameters<typeof real.createDictation>[0]) => {
      let onset = 0;
      return real.createDictation({
        ...o,
        onSpeechActive: (on) => {
          if (on) onset = Date.now() - 128;
          o.onSpeechActive?.(on);
        },
        echoCheck: async (i) => {
          const at = onset;
          const echo = (await o.echoCheck?.(i)) ?? false;
          h.onCheck?.(i, at, echo);
          return echo;
        },
      });
    },
  };
});
vi.mock('../../src/renderer/src/lib/stores/useBackseatStore', async (orig) => ({
  ...(await orig<object>()),
  backseatCapture: () => h.capture,
}));

// ── words ───────────────────────────────────────────────────────────────────
// One cache file per run (several runs work side by side); every run reads all.
const CACHE = process.env.BENCH_CACHE ?? OUT;
const STT_NAME = process.env.BENCH_STT_NAME ?? 'x';
const cache: Record<string, string> = {};
for (const f of fs.readdirSync(CACHE)) {
  if (f.startsWith(`stt-${STT_NAME}-`) && f.endsWith('.json')) Object.assign(cache, JSON.parse(fs.readFileSync(path.join(CACHE, f), 'utf8')));
}
const fresh: Record<string, string> = {};
function saveCache(): void {
  const f = path.join(CACHE, `stt-${STT_NAME}-${process.pid}.json`);
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(fresh));
  fs.renameSync(`${f}.tmp`, f);
}
let passes = 0;
async function words(buf: ArrayBuffer): Promise<string> {
  const key = createHash('sha1').update(new Uint8Array(buf)).digest('hex');
  if (!(key in cache)) {
    passes += 1;
    cache[key] = await new Promise<string>((res, rej) => {
      const body = Buffer.from(buf);
      const req = http.request(STT, { method: 'POST', headers: { 'content-length': body.length } }, (r) => {
        let t = '';
        r.on('data', (d) => (t += d));
        r.on('end', () => res(t.trim()));
      });
      req.on('error', rej);
      req.end(body);
    });
    fresh[key] = cache[key];
  }
  return cache[key];
}

// ── one call ────────────────────────────────────────────────────────────────
async function runCall(cond: Cond, trials: Array<Trial & { her: Clip; preClip: Clip; say: Clip | null }>, seed: number): Promise<object[]> {
  vi.resetModules();
  vi.useFakeTimers({
    now: 1_800_000_000_000,
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  // What the app measured the speakers' delay to be, the last time it said so.
  let delayMs: number | null = null;
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    const m = /speaker_delay ms=(\d+)/.exec(String(line));
    if (m) delayMs = Number(m[1]);
  });
  sim.now = 0;
  sim.speaker = new Float32Array(RATE * (40 + trials.length * 22));
  sim.playing.clear();
  micNode = null;
  const jobs: Array<{ buf: ArrayBuffer; done: (t: string) => void }> = [];
  const heard: Array<{ at: number; text: string }> = [];
  const sent = (text: string): void => void heard.push({ at: Date.now(), text });
  const sei = new Proxy(
    {
      platform: 'win32',
      chatSend: async (a: { text: string }) => {
        sent(a.text);
        return { replies: [], messages: [] };
      },
      voiceStt: ({ pcm: b }: { pcm: ArrayBuffer }) =>
        new Promise((res) => jobs.push({ buf: b, done: (text) => setTimeout(() => res({ text }), cond.sttMs) })),
      getConfig: async () => ({ ai_backend_kind: 'cloud-proxy' }),
      voiceElevenKeyStatus: async () => ({ present: false }),
      speechPackStatus: async () => ({ packs: {} }),
      track: () => {},
      onChatMessage: () => () => {},
      onVoiceTtsChunk: () => () => {},
      onPersonaBlocked: () => () => {},
    } as Record<string | symbol, unknown>,
    { get: (t, k) => (k in t ? t[k] : async () => undefined) },
  );
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = {
    sei,
    setTimeout: (f: () => void, ms?: number) => setTimeout(f, ms),
    clearTimeout: (id: never) => clearTimeout(id),
    setInterval: (f: () => void, ms?: number) => setInterval(f, ms),
    clearInterval: (id: never) => clearInterval(id),
  };
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('AudioWorkletNode', FakeWorkletNode);
  vi.stubGlobal('OfflineAudioContext', FakeDecoder);
  vi.stubGlobal('navigator', {
    language: 'en-US',
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }], getAudioTracks: () => [MIC_TRACK] }) },
  });
  vi.stubGlobal('Blob', FakeBlob);
  URL.createObjectURL = (b: unknown) => {
    const u = `blob:${urls.size}`;
    urls.set(u, b as FakeBlob);
    return u;
  };
  URL.revokeObjectURL = () => {};

  const { micKeyOf } = await import('../../src/renderer/src/lib/voice/micGain');
  const known = JSON.stringify([[micKeyOf(MIC_TRACK as never), Math.round(cond.playerDb - PLAYER_DOWN - MIC_DOWN)]]);
  const kept = new Map<string, string>(MIC_NEW ? [] : [['sei.micLevel', known]]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  const { useVoiceStore } = await import('../../src/renderer/src/lib/stores/useVoiceStore');
  const { useBackseatStore } = await import('../../src/renderer/src/lib/stores/useBackseatStore');
  h.capture = null;

  const rnd = lcg(seed);
  const taps = cond.leakDb === null ? null : room(cond.rt60, 7);
  const leak = cond.leakDb === null ? 0 : amp(cond.leakDb) / CLIP_RMS;
  const say = amp(cond.playerDb - PLAYER_DOWN) / CLIP_RMS;
  const noise = amp(cond.noiseDb) * Math.sqrt(3);
  const down = amp(-MIC_DOWN);
  let player: { clip: Clip; at: number } | null = null;
  let nz: { pcm: Float32Array; at: number } | null = null;
  const gameEnv: Array<{ t: number; db: number }> = [];
  let gameLevel = 0;
  let hit = 0;
  let lp = 0;
  const frame = new Float32Array(FRAME);
  let stallFrom = -1;
  let quietAt = 0; // when playback last stopped, finished or cut
  const held: Float32Array[] = [];

  const wet = new Float32Array(SUB);
  let wetFrom = 0;
  let quietFrom = 0; // the speaker has been silent since
  /** Her voice in the room, for the 16 ms from sim.now. */
  function makeWet(): void {
    wetFrom = sim.now;
    wet.fill(0);
    for (let i = 0; i < SUB; i += 1) if (sim.speaker[sim.now + i] !== 0) quietFrom = sim.now + i + 1;
    if (!taps || sim.now - quietFrom > (cond.delay / 1000 + cond.rt60) * RATE + SUB) return;
    for (const [d, w] of taps) {
      const from = sim.now - cond.delay * 16 - d;
      if (from < 0) continue;
      for (let i = 0; i < SUB; i += 1) wet[i] += leak * w * sim.speaker[from + i];
    }
  }

  function micAt(i: number): number {
    let x = noise * (2 * rnd() - 1);
    x += wet[i - wetFrom];
    if (player) {
      const k = i - player.at;
      const p = pcm(player.clip);
      if (k >= 0 && k < p.length) x += say * p[k];
    }
    if (nz && i >= nz.at && i < nz.at + nz.pcm.length) x += nz.pcm[i - nz.at];
    if (cond.gameDb !== undefined) {
      lp = lp * 0.85 + 0.15 * (2 * rnd() - 1); // dull noise bed
      x += lp * gameLevel;
    }
    return x;
  }

  /** 128 ms of the machine. */
  async function tick(): Promise<void> {
    for (let s = 0; s < FRAME / SUB; s += 1) {
      if (sim.playing.size) quietAt = sim.now / 16;
      for (const el of [...sim.playing]) el.step();
      makeWet();
      if (cond.gameDb !== undefined && s % 2 === 0) {
        if (hit > 0) hit -= 1;
        else if (rnd() < 0.02) hit = 4;
        gameLevel = amp(cond.gameDb) * 9 * (hit > 0 ? 3 : 0.7 + 0.6 * rnd());
        gameEnv.push({ t: Date.now(), db: 20 * Math.log10(gameLevel / 9) + 12 });
      }
      for (let i = 0; i < SUB; i += 1) frame[s * SUB + i] = down * micAt(sim.now + i);
      sim.now += SUB;
      await vi.advanceTimersByTimeAsync(16);
    }
    const stalledNow = stallFrom >= 0 && sim.now >= stallFrom && sim.now < stallFrom + (cond.stallMs ?? 0) * 16;
    if (micNode) {
      held.push(frame.slice());
      if (!stalledNow) for (const f of held.splice(0)) micNode.port.onmessage?.({ data: f });
    }
    await vi.advanceTimersByTimeAsync(0);
    while (jobs.length) {
      const j = jobs.shift()!;
      j.done(await words(j.buf));
    }
    await vi.advanceTimersByTimeAsync(0);
  }

  if (process.env.BENCH_DEBUG) process.stderr.write('dial\n');
  const dial = useVoiceStore.getState().startCall('x');
  while (useVoiceStore.getState().status !== 'live' && sim.now < 30 * RATE) await tick();
  if (process.env.BENCH_DEBUG) process.stderr.write(`live at ${sim.now / RATE}s ${useVoiceStore.getState().status}\n`);
  for (let i = 0; i < 12; i += 1) await tick(); // the pickup beat after connect
  await dial;
  expect(useVoiceStore.getState().status).toBe('live');
  if (cond.gameDb !== undefined) {
    useBackseatStore.setState({ sharingFor: 'x' } as never);
    const target: Record<string | symbol, unknown> = {
      echoRefHasOwnAudio: true,
      echoFlush: async () => {},
      echoProbe: (t0: number, t1: number) => ({
        envelope: gameEnv.filter((e) => e.t >= t0 - 1000 && e.t <= t1 + 800),
        // A Windows loopback transcribes her line with the game.
        transcript: lastHer,
      }),
      sendUserTick: async (text: string) => sent(text),
      sceneChangeSince: () => null,
      newestFrameAt: () => null,
      lastUserLineAt: () => null,
      playerHasFloor: () => false,
      playheadHoldMs: () => 0,
    };
    h.capture = new Proxy(target, { get: (t, k) => (k in t ? t[k] : () => undefined) });
  }
  let lastHer = '';
  const rows: object[] = [];
  for (const tr of trials) {
    for (let i = 0; i < 14; i += 1) await tick();
    heard.length = 0;
    const checks: Array<Record<string, unknown>> = [];
    let soundEnd = 0; // her last sound at the element, samples
    let clipEnd = 0;
    let sayEndMs = 0;
    player = null;
    nz = null;
    const epoch = Date.now() - sim.now / 16;
    h.onCheck = (i, onset, echo) =>
      checks.push({
        purpose: i.purpose,
        text: i.text,
        echo,
        onset: onset - epoch,
        speechEnd: i.speechEnd === undefined ? null : i.speechEnd - epoch,
        t0: i.t0 - epoch,
        t1: i.t1 - epoch,
        quiet: quietAt,
        leakDb: i.leakDb === undefined ? null : Math.round(i.leakDb * 10) / 10,
      });
    sim.onStart = (c, at) => {
      if (c.kind !== 'her') return;
      lastHer = c.text;
      const end = at + c.voiceEndMs * 16;
      clipEnd = (at + c.ms * 16) / 16 + PAD_MS;
      if (tr.say) sayEndMs = end / 16 + cond.delay + tr.gap + tr.say.voiceEndMs - tr.say.voiceStartMs;
      if (tr.say) player = { clip: tr.say, at: Math.round(end + (cond.delay + tr.gap - tr.say.voiceStartMs) * 16) };
      if (cond.nz) nz = { pcm: roomNoise(cond.nz, tr.her, rnd), at: Math.round(end + (cond.delay + cond.nz.from) * 16) };
      if (cond.stallMs) stallFrom = Math.round(end - (cond.stallMs - 200) * 16);
    };
    sim.onSound = (c, at) => {
      if (c.kind === 'her') soundEnd = at;
    };
    let endedAt = 0;
    sim.onEnded = (c, at) => {
      if (c.kind === 'her') endedAt = at / 16;
    };
    if (tr.pre) {
      h.queue!.enqueue(bytesOf(tr.preClip), 'x', tr.preClip.text);
    }
    h.queue!.enqueue(bytesOf(tr.her), 'x', tr.her.text);
    const span = tr.her.ms + (tr.pre ? tr.preClip.ms : 0) + 1200 + (tr.say ? Math.max(0, tr.gap) + tr.say.ms : 0) + cond.delay + 3200
      + (cond.nz ? Math.max(0, cond.nz.dur + cond.nz.from - 1000) : 0);
    for (let i = 0; i < span / 128; i += 1) await tick();
    // An interrupted (ducked, then resumed) line may still be playing.
    for (let i = 0; i < 60 && sim.playing.size; i += 1) await tick();
    // Every time in a row is relative to the clip's 'ended' event (or, when
    // something cut her off, to when it would have ended).
    const zero = endedAt || clipEnd;
    for (const c of checks) {
      for (const k of ['onset', 'speechEnd', 't0', 't1', 'quiet']) if (typeof c[k] === 'number') c[k] = Math.round((c[k] as number) - zero);
    }
    rows.push({
      finished: endedAt > 0,
      nth: rows.length, // how far into the call
      delayMs,
      set: SET, cond: cond.name, kind: tr.kind, gap: tr.gap, pre: tr.pre, id: tr.her.id, her: tr.her.text,
      herSid: tr.her.sid, say: tr.say?.text ?? null, saySid: tr.say?.sid ?? null, sayMs: tr.say ? tr.say.voiceEndMs - tr.say.voiceStartMs : 0,
      // Her last sound at the mic, relative to the clip's reported end.
      soundEnd: soundEnd ? Math.round(soundEnd / 16 + cond.delay - zero) : null,
      checks, heard: heard.map((x) => x.text),
      // When each was sent, and when the player's last word was over.
      heardAt: heard.map((x) => Math.round(x.at - epoch - zero)),
      sayEnd: player ? Math.round(sayEndMs - zero) : null,
    });
    player = null;
    stallFrom = -1;
    h.onCheck = null;
  }
  useVoiceStore.getState().endCall();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  return rows;
}

it(`echo bench: ${SET}`, async () => {
  const set = SETS[SET];
  const only = process.env.BENCH_COND;
  const suffix = only ? `.${only}` : '';
  const file = path.join(OUT, `${SET}${suffix}.jsonl`);
  fs.writeFileSync(file, '');
  const by = (k: Clip['kind']): Clip[] => index.filter((c) => c.kind === k);
  let seed = 1;
  for (const cond of set.conds) {
    if (only && !cond.name.includes(only)) continue;
    const trials: Array<Trial & { her: Clip; preClip: Clip; say: Clip | null }> = [];
    for (const kind of set.kinds) {
      for (const gap of kind === 'none' ? [0] : set.gaps) {
        const says = kind === 'none' ? [] : by(kind);
        for (let i = 0; i < set.perCell; i += 1) {
          // Spread over lines, answers, players and her two voices.
          const s = says.length ? says[(i * 37 + Math.abs(gap)) % says.length] : null;
          const hers = by('her').filter((c) => (s ? c.id === s.id : true));
          const her = hers[(i + (gap > 300 ? 1 : 0)) % hers.length];
          const preClip = by('pre').find((c) => c.id === her.id && c.sid === her.sid)!;
          trials.push({ kind, gap, pre: i % 2 === 1, her, preClip, say: s });
        }
      }
    }
    for (let i = 0; i < trials.length; i += 12) {
      const rows = await runCall(cond, trials.slice(i, i + 12), (seed += 1));
      fs.appendFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
      saveCache();
    }
    process.stderr.write(`${cond.name}: ${trials.length} trials, ${passes} STT passes\n`);
  }
});
