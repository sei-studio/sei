/**
 * flacEncode (261222, T774): the FLAC the cloud STT leg uploads must decode
 * to EXACTLY the Int16 samples the WAV carried, or the transcript could
 * change. Every case round-trips through a strict decoder (CRCs, sample
 * count, MD5) and is compared sample for sample with the WAV's samples. When
 * ffmpeg is on the machine, its decoder must agree too.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { encodeFlac, encodeFlacInt16, pcmToInt16, prewarmFlacEncoder, FLAC_BLOCK_SIZE, FLAC_MIN_SAMPLES } from './flacEncode';
import { decodeFlacMono16, FlacDecodeError } from './flacDecode.testutil';

const RATE = 16_000;

/** Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Speech-like: a few drifting harmonics + noise, syllable envelope, pauses. */
function speechLike(n: number, seed = 1, gain = 0.3): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(n);
  let f0 = 140;
  for (let i = 0; i < n; i += 1) {
    f0 += (r() - 0.5) * 0.5;
    const t = i / RATE;
    const env = Math.max(0, Math.sin(Math.PI * 3.3 * t)) ** 2;
    let v = 0;
    for (let h = 1; h <= 6; h += 1) v += Math.sin(2 * Math.PI * f0 * h * t + h) / h;
    out[i] = gain * env * v * 0.5 + (r() - 0.5) * 0.004;
  }
  return out;
}

/** The old encodeWav quantization, verbatim (pre-T774 stt.ts). */
function oldWavSamples(pcm: Float32Array): Int16Array {
  const view = new DataView(new ArrayBuffer(pcm.length * 2));
  for (let i = 0; i < pcm.length; i += 1) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Int16Array(view.buffer);
}

function roundTrip(samples: Int16Array): Uint8Array {
  const flac = encodeFlacInt16(samples, RATE);
  const out = decodeFlacMono16(flac, { maxSamples: samples.length });
  expect(out.sampleRate).toBe(RATE);
  expect(out.samples.length).toBe(samples.length);
  expect(Buffer.from(out.samples.buffer).equals(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength))).toBe(true);
  return flac;
}

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
})();

describe('pcmToInt16', () => {
  it('quantizes exactly like the WAV encoder always did (clamp, scale, truncate, NaN -> 0)', () => {
    const r = rng(7);
    const pcm = new Float32Array(5000);
    for (let i = 0; i < pcm.length; i += 1) pcm[i] = (r() - 0.5) * 2.6; // includes out-of-range
    pcm.set([0, -0, 1, -1, 1.5, -1.5, NaN, 1e-9, -1e-9, 0.5, -0.5], 0);
    expect(Array.from(pcmToInt16(pcm))).toEqual(Array.from(oldWavSamples(pcm)));
  });
});

describe('encodeFlacInt16: lossless round trip', () => {
  const cases: Array<[string, () => Int16Array]> = [
    ['silence', () => new Int16Array(16_000)],
    ['DC offset (constant subframes)', () => new Int16Array(5000).fill(-1234)],
    ['speech-like 3s', () => pcmToInt16(speechLike(48_000))],
    ['loud speech-like with clipping', () => pcmToInt16(speechLike(32_000, 3, 2.5))],
    [
      'full-scale white noise (verbatim subframes)',
      () => {
        const r = rng(11);
        return Int16Array.from({ length: 20_000 }, () => Math.floor(r() * 65536) - 32768);
      },
    ],
    [
      'extremes alternating (+32767 / -32768)',
      () => Int16Array.from({ length: 4100 }, (_, i) => (i % 2 ? 32767 : -32768)),
    ],
    ['the minimum (16 samples)', () => Int16Array.from({ length: FLAC_MIN_SAMPLES }, (_, i) => (i * 977) % 3000 - 1500)],
    ['17 samples', () => Int16Array.from({ length: 17 }, (_, i) => -i * 31)],
    ['exactly one block', () => pcmToInt16(speechLike(FLAC_BLOCK_SIZE, 5))],
    ['one block + 1 sample', () => pcmToInt16(speechLike(FLAC_BLOCK_SIZE + 1, 6))],
    // > 128 frames: the frame number takes the two-byte UTF-8 form.
    ['20s (multi-byte frame numbers)', () => pcmToInt16(speechLike(320_000, 8))],
  ];
  for (const [name, make] of cases) {
    it(name, () => {
      roundTrip(make());
    });
  }

  it('is smaller than the WAV on speech, and never larger than raw on noise by more than framing', () => {
    const speech = pcmToInt16(speechLike(48_000));
    expect(roundTrip(speech).byteLength).toBeLessThan(44 + speech.length * 2);
    const r = rng(2);
    const noise = Int16Array.from({ length: 48_000 }, () => Math.floor(r() * 65536) - 32768);
    const frames = Math.ceil(noise.length / FLAC_BLOCK_SIZE);
    expect(roundTrip(noise).byteLength).toBeLessThanOrEqual(42 + noise.length * 2 + frames * 12);
  });

  it('encodeFlac (Float32 in) carries the same samples as encodeWav', () => {
    const pcm = speechLike(24_000, 9, 1.4);
    const out = decodeFlacMono16(encodeFlac(pcm, RATE), { maxSamples: pcm.length });
    expect(Array.from(out.samples)).toEqual(Array.from(oldWavSamples(pcm)));
  });

  it('throws on a clip under 16 samples (the caller sends those as WAV)', () => {
    expect(() => encodeFlacInt16(new Int16Array(0), RATE)).toThrow();
    expect(() => encodeFlacInt16(new Int16Array(FLAC_MIN_SAMPLES - 1), RATE)).toThrow();
  });
});

describe('prewarmFlacEncoder', () => {
  it('runs once per process (same promise) and leaves the encoder lossless', async () => {
    const a = prewarmFlacEncoder();
    expect(prewarmFlacEncoder()).toBe(a);
    await a;
    roundTrip(pcmToInt16(speechLike(10_000, 21)));
  });
});

describe('the strict decoder catches damage', () => {
  it('a flipped bit fails a CRC or the MD5', () => {
    const flac = encodeFlacInt16(pcmToInt16(speechLike(16_000)), RATE);
    const bad = flac.slice();
    bad[Math.floor(bad.length / 2)] ^= 0x10;
    expect(() => decodeFlacMono16(bad, { maxSamples: 16_000 })).toThrow(FlacDecodeError);
  });

  it('refuses a stream longer than the cap', () => {
    const flac = encodeFlacInt16(new Int16Array(10_000), RATE);
    expect(() => decodeFlacMono16(flac, { maxSamples: 9_999 })).toThrow(/too long/);
  });
});

describe.skipIf(!hasFfmpeg)('ffmpeg decodes the same samples', () => {
  it('speech-like, loud, and noise clips', () => {
    const r = rng(4);
    const clips = [
      pcmToInt16(speechLike(48_000, 12)),
      pcmToInt16(speechLike(20_000, 13, 2)),
      Int16Array.from({ length: 9000 }, () => Math.floor(r() * 65536) - 32768),
    ];
    for (const s of clips) {
      const flac = encodeFlacInt16(s, RATE);
      const raw = execFileSync('ffmpeg', ['-v', 'error', '-f', 'flac', '-i', 'pipe:0', '-f', 's16le', 'pipe:1'], {
        input: flac,
        timeout: 20_000,
        maxBuffer: 1 << 24,
      });
      expect(raw.equals(Buffer.from(s.buffer, s.byteOffset, s.byteLength))).toBe(true);
    }
  });
});
