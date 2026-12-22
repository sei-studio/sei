/**
 * Lossless FLAC encoding of one voice-call utterance (261222, T774, O5 speed).
 *
 * Why: the cloud STT leg (voice/stt.ts) uploaded every utterance as a 16 kHz
 * mono 16-bit WAV, 32 KB per second of speech, over the player's uplink. The
 * same samples as FLAC are roughly 35-45% smaller on speech, and FLAC is
 * lossless: a decoder gets back the exact Int16 samples the WAV carried, so
 * the transcript cannot change. Only the upload shrinks.
 *
 * What it writes: a plain FLAC stream ("fLaC" + STREAMINFO with the MD5 of
 * the samples + fixed-blocksize frames). Each frame keeps the smallest of a
 * CONSTANT, FIXED (orders 0-4) or LPC subframe (Levinson-Durbin on a
 * Tukey-windowed autocorrelation, order picked by the expected residual
 * bits) with partitioned Rice residuals, and a VERBATIM subframe when nothing
 * beats raw samples. This is libFLAC's -5 recipe minus stereo decorrelation
 * (mono only) and wasted-bits detection (never true for mic audio).
 *
 * The samples are quantized by pcmToInt16, the same conversion encodeWav
 * uses, so the FLAC and the WAV of one clip decode to identical Int16 data
 * (stt.test.ts / flacEncode.test.ts check this sample for sample).
 */
import { createHash } from 'node:crypto';

/** Samples per frame (128 ms at 16 kHz). On speech clips 2048 came out about
 * 2% smaller than libFLAC's default 4096 at the same encode time. */
export const FLAC_BLOCK_SIZE = 2048;
/** Shortest clip encoded (a FLAC block size below 16 is outside the
 * streamable subset: ffmpeg refuses it and so does the proxy). Shorter clips
 * go up as WAV. */
export const FLAC_MIN_SAMPLES = 16;
const BITS_PER_SAMPLE = 16;
/** Highest LPC order tried (libFLAC -5 uses 8; 12 gains ~1% on speech). */
const MAX_LPC_ORDER = 12;
/** Rice parameter cap for the 4-bit parameter method (15 = escape). */
const MAX_RICE_PARAM = 14;
const MAX_PARTITION_ORDER = 6;

/** Float32 [-1, 1] PCM to the Int16 samples encodeWav writes (clamp, then
 * scale negative by 0x8000 and positive by 0x7fff; Int16Array truncates the
 * same way DataView.setInt16 does). */
export function pcmToInt16(pcm: Float32Array): Int16Array {
  const out = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i += 1) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

// ── bit writer ──────────────────────────────────────────────────────────────

class BitWriter {
  readonly buf: Uint8Array;
  pos = 0;
  private acc = 0;
  private nacc = 0;

  constructor(capacity: number) {
    this.buf = new Uint8Array(capacity);
  }

  /** Write the low `n` bits of `value` (n <= 24), MSB first. */
  bits(value: number, n: number): void {
    if (n === 0) return;
    this.acc = ((this.acc << n) | (value & ((1 << n) - 1))) >>> 0;
    this.nacc += n;
    while (this.nacc >= 8) {
      this.nacc -= 8;
      this.buf[this.pos++] = (this.acc >>> this.nacc) & 0xff;
    }
    this.acc &= (1 << this.nacc) - 1;
  }

  /** `n` zero bits then a one bit (the Rice quotient in unary). */
  unary(n: number): void {
    while (n > 16) {
      this.bits(0, 16);
      n -= 16;
    }
    this.bits(1, n + 1);
  }

  alignZero(): void {
    if (this.nacc > 0) this.bits(0, 8 - this.nacc);
  }

  get bytePos(): number {
    return this.pos;
  }
}

// ── checksums ───────────────────────────────────────────────────────────────

const CRC8 = new Uint8Array(256);
const CRC16 = new Uint16Array(256);
for (let i = 0; i < 256; i += 1) {
  let c8 = i;
  let c16 = i << 8;
  for (let b = 0; b < 8; b += 1) {
    c8 = c8 & 0x80 ? ((c8 << 1) ^ 0x07) & 0xff : (c8 << 1) & 0xff;
    c16 = c16 & 0x8000 ? ((c16 << 1) ^ 0x8005) & 0xffff : (c16 << 1) & 0xffff;
  }
  CRC8[i] = c8;
  CRC16[i] = c16;
}

function crc8(b: Uint8Array, from: number, to: number): number {
  let c = 0;
  for (let i = from; i < to; i += 1) c = CRC8[c ^ b[i]];
  return c;
}

function crc16(b: Uint8Array, from: number, to: number): number {
  let c = 0;
  for (let i = from; i < to; i += 1) c = ((c << 8) & 0xffff) ^ CRC16[(c >>> 8) ^ b[i]];
  return c;
}

// ── residual coding ─────────────────────────────────────────────────────────

/** How one residual is Rice-coded: partition order, one parameter per
 * partition, and the size of the residual section in bits (an upper bound,
 * see riceBits). */
interface RicePlan {
  order: number;
  params: number[];
  bits: number;
}

/** 2^-k, so the hot paths multiply instead of calling Math.pow. */
const INV_POW2 = Float64Array.from({ length: 32 }, (_, k) => 2 ** -k);

/** Bits to Rice-code `m` folded residuals summing to `sum` with parameter
 * `k`: m*(k+1) + floor(sum / 2^k). An UPPER bound on the exact count (the
 * floor of a sum is at least the sum of the floors), so a plan that beats
 * verbatim by this count beats it for real. */
function riceBits(m: number, sum: number, k: number): number {
  return m * (k + 1) + Math.floor(sum * INV_POW2[k]);
}

/** The best Rice parameter for a partition: the optimum sits near
 * log2(mean), so only that and its neighbours are checked. */
function bestRiceParam(m: number, sum: number): number {
  if (m === 0 || sum < m) return 0;
  let k = 31 - Math.clz32(Math.floor(sum / m)); // floor(log2(mean))
  if (k > MAX_RICE_PARAM) k = MAX_RICE_PARAM;
  const here = riceBits(m, sum, k);
  if (k > 0 && riceBits(m, sum, k - 1) < here) return k - 1;
  if (k < MAX_RICE_PARAM && riceBits(m, sum, k + 1) < here) return k + 1;
  return k;
}

/**
 * The cheapest partitioned-Rice coding of `u` (folded residuals for samples
 * `predOrder`..blockSize-1), with its size in bits (an upper bound, see
 * riceBits).
 */
function planRice(u: Uint32Array, blockSize: number, predOrder: number): RicePlan {
  // Sums of the finest partitions; coarser orders merge them pairwise.
  let maxP = 0;
  while (
    maxP < MAX_PARTITION_ORDER &&
    blockSize % (1 << (maxP + 1)) === 0 &&
    blockSize >> (maxP + 1) > predOrder
  ) {
    maxP += 1;
  }
  let sums = new Float64Array(1 << maxP);
  const finest = blockSize >> maxP;
  for (let part = 0, i = 0; part < 1 << maxP; part += 1) {
    const m = part === 0 ? finest - predOrder : finest;
    let s = 0;
    for (const end = i + m; i < end; i += 1) s += u[i];
    sums[part] = s;
  }
  let best: RicePlan | null = null;
  for (let p = maxP; p >= 0; p -= 1) {
    const partLen = blockSize >> p;
    const params: number[] = [];
    let bits = 6; // method + partition order
    for (let part = 0; part < 1 << p; part += 1) {
      const m = part === 0 ? partLen - predOrder : partLen;
      const k = bestRiceParam(m, sums[part]);
      params.push(k);
      bits += 4 + riceBits(m, sums[part], k);
    }
    if (!best || bits < best.bits) best = { order: p, params, bits };
    if (p > 0) {
      const merged = new Float64Array(1 << (p - 1));
      for (let i = 0; i < merged.length; i += 1) merged[i] = sums[2 * i] + sums[2 * i + 1];
      sums = merged;
    }
  }
  return best!;
}

function writeResidual(w: BitWriter, u: Uint32Array, blockSize: number, predOrder: number, plan: RicePlan): void {
  w.bits(0, 2); // RICE, 4-bit parameters
  w.bits(plan.order, 4);
  const partLen = blockSize >> plan.order;
  let start = 0;
  for (let part = 0; part < plan.params.length; part += 1) {
    const m = part === 0 ? partLen - predOrder : partLen;
    const k = plan.params[part];
    w.bits(k, 4);
    const mask = (1 << k) - 1;
    for (let i = start; i < start + m; i += 1) {
      const v = u[i]; // < 2^31 (residuals are bounded to +-2^30)
      const q = v >>> k;
      // q zeros, a one, then the k low bits: one write when it fits.
      if (q + 1 + k <= 24) {
        w.bits((1 << k) | (v & mask), q + 1 + k);
      } else {
        w.unary(q);
        if (k > 0) w.bits(v & mask, k);
      }
    }
    start += m;
  }
}

// ── predictors ──────────────────────────────────────────────────────────────

/**
 * The FIXED predictor order (0-4) with the smallest sum of |residual| over
 * the block (libFLAC FLAC__fixed_compute_best_predictor), in one pass.
 */
function bestFixedOrder(x: Int32Array): number {
  const n = x.length;
  if (n <= 4) return 0;
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let s4 = 0;
  for (let i = 4; i < n; i += 1) {
    const d1 = x[i] - x[i - 1];
    const p1 = x[i - 1] - x[i - 2];
    const p2 = x[i - 2] - x[i - 3];
    const p3 = x[i - 3] - x[i - 4];
    const d2 = d1 - p1;
    const q2 = p1 - p2;
    const d3 = d2 - q2;
    const d4 = d3 - (q2 - (p2 - p3));
    s0 += Math.abs(x[i]);
    s1 += Math.abs(d1);
    s2 += Math.abs(d2);
    s3 += Math.abs(d3);
    s4 += Math.abs(d4);
  }
  let order = 0;
  let min = s0;
  if (s1 < min) [order, min] = [1, s1];
  if (s2 < min) [order, min] = [2, s2];
  if (s3 < min) [order, min] = [3, s3];
  if (s4 < min) order = 4;
  return order;
}

/** Folded residual of the FIXED predictor of `order` (0-4). Residuals of
 * 16-bit samples stay within +-2^19, so the zigzag fold is int32-safe. */
export function fixedResidual(x: Int32Array, order: number): Uint32Array {
  const n = x.length;
  const u = new Uint32Array(n - order);
  if (order === 0) {
    for (let i = 0; i < n; i += 1) u[i] = (x[i] << 1) ^ (x[i] >> 31);
  } else if (order === 1) {
    for (let i = 1; i < n; i += 1) {
      const r = x[i] - x[i - 1];
      u[i - 1] = (r << 1) ^ (r >> 31);
    }
  } else if (order === 2) {
    for (let i = 2; i < n; i += 1) {
      const r = x[i] - 2 * x[i - 1] + x[i - 2];
      u[i - 2] = (r << 1) ^ (r >> 31);
    }
  } else if (order === 3) {
    for (let i = 3; i < n; i += 1) {
      const r = x[i] - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3];
      u[i - 3] = (r << 1) ^ (r >> 31);
    }
  } else {
    for (let i = 4; i < n; i += 1) {
      const r = x[i] - 4 * x[i - 1] + 6 * x[i - 2] - 4 * x[i - 3] + x[i - 4];
      u[i - 4] = (r << 1) ^ (r >> 31);
    }
  }
  return u;
}

/** LPC coefficients per order 1..maxOrder (libFLAC's Levinson-Durbin, with
 * the prediction sign: x[i] ~ sum_j c[j] * x[i-1-j]) and the error per
 * order. */
function levinson(autoc: Float64Array, maxOrder: number): { coeffs: Float64Array[]; errors: number[] } {
  const lpc = new Float64Array(maxOrder);
  const coeffs: Float64Array[] = [];
  const errors: number[] = [];
  let err = autoc[0];
  for (let i = 0; i < maxOrder; i += 1) {
    let r = -autoc[i + 1];
    for (let j = 0; j < i; j += 1) r -= lpc[j] * autoc[i - j];
    r /= err;
    lpc[i] = r;
    let j = 0;
    for (; j < i >> 1; j += 1) {
      const tmp = lpc[j];
      lpc[j] += r * lpc[i - 1 - j];
      lpc[i - 1 - j] += r * tmp;
    }
    if (i & 1) lpc[j] += lpc[j] * r;
    err *= 1 - r * r;
    const c = new Float64Array(i + 1);
    for (let k = 0; k <= i; k += 1) c[k] = -lpc[k];
    coeffs.push(c);
    errors.push(err);
    if (!(err > 0)) break;
  }
  return { coeffs, errors };
}

/** libFLAC's coefficient precision for a 16-bit block of this size. */
function qlpPrecision(blockSize: number): number {
  if (blockSize <= 192) return 7;
  if (blockSize <= 384) return 8;
  if (blockSize <= 576) return 9;
  if (blockSize <= 1152) return 10;
  if (blockSize <= 2304) return 11;
  if (blockSize <= 4608) return 12;
  return 13;
}

/** Quantize LPC coefficients (libFLAC FLAC__lpc_quantize_coefficients, with
 * error feedback). Null when the shift would be negative. */
function quantize(c: Float64Array, precision: number): { q: Int32Array; shift: number } | null {
  const qmax = (1 << (precision - 1)) - 1;
  const qmin = -(1 << (precision - 1));
  let cmax = 0;
  for (const v of c) cmax = Math.max(cmax, Math.abs(v));
  if (!(cmax > 0) || !Number.isFinite(cmax)) return null;
  const log2cmax = Math.floor(Math.log2(cmax));
  let shift = precision - 1 - log2cmax - 1;
  if (shift > 15) shift = 15;
  if (shift < 0) return null;
  const q = new Int32Array(c.length);
  let error = 0;
  for (let i = 0; i < c.length; i += 1) {
    error += c[i] * 2 ** shift;
    let v = Math.round(error);
    if (v > qmax) v = qmax;
    else if (v < qmin) v = qmin;
    error -= v;
    q[i] = v;
  }
  return { q, shift };
}

/** Folded LPC residual (decoder: x[i] = r + (sum >> shift)), or null when a
 * residual would not fit the Rice coder. Doubles keep the sum exact. */
function lpcResidual(x: Int32Array, q: Int32Array, shift: number): Uint32Array | null {
  const order = q.length;
  const n = x.length;
  const u = new Uint32Array(n - order);
  const div = 2 ** shift;
  for (let i = order; i < n; i += 1) {
    let sum = 0;
    for (let j = 0; j < order; j += 1) sum += q[j] * x[i - 1 - j];
    const r = x[i] - Math.floor(sum / div);
    if (r > 0x3fffffff || r < -0x3fffffff) return null;
    u[i - order] = (r << 1) ^ (r >> 31);
  }
  return u;
}

function tukeyWindow(n: number, p = 0.5): Float64Array {
  const w = new Float64Array(n).fill(1);
  const np = Math.floor((p / 2) * n) - 1;
  if (np > 0) {
    for (let i = 0; i <= np; i += 1) {
      const v = 0.5 - 0.5 * Math.cos((Math.PI * i) / np);
      w[i] = v;
      w[n - np - 1 + i] = 0.5 - 0.5 * Math.cos((Math.PI * (i + np)) / np);
    }
  }
  return w;
}

// ── subframes ───────────────────────────────────────────────────────────────

type Subframe =
  | { kind: 'constant'; bits: number }
  | { kind: 'verbatim'; bits: number }
  | { kind: 'fixed'; order: number; u: Uint32Array; plan: RicePlan; bits: number }
  | { kind: 'lpc'; q: Int32Array; shift: number; precision: number; u: Uint32Array; plan: RicePlan; bits: number };

const windowCache = new Map<number, Float64Array>();

function bestSubframe(x: Int32Array): Subframe {
  const n = x.length;
  const bps = BITS_PER_SAMPLE;
  let allSame = true;
  for (let i = 1; i < n && allSame; i += 1) if (x[i] !== x[0]) allSame = false;
  if (allSame) return { kind: 'constant', bits: 8 + bps };

  let best: Subframe = { kind: 'verbatim', bits: 8 + n * bps };
  {
    const order = bestFixedOrder(x);
    const u = fixedResidual(x, order);
    const plan = planRice(u, n, order);
    const bits = 8 + order * bps + plan.bits;
    if (bits < best.bits) best = { kind: 'fixed', order, u, plan, bits };
  }

  const maxOrder = Math.min(MAX_LPC_ORDER, n - 1);
  if (maxOrder >= 1) {
    let win = windowCache.get(n);
    if (!win) {
      win = tukeyWindow(n);
      windowCache.set(n, win);
    }
    const wx = new Float64Array(n);
    for (let i = 0; i < n; i += 1) wx[i] = x[i] * win[i];
    const autoc = new Float64Array(maxOrder + 1);
    for (let lag = 0; lag <= maxOrder; lag += 1) {
      let s = 0;
      for (let i = lag; i < n; i += 1) s += wx[i] * wx[i - lag];
      autoc[lag] = s;
    }
    if (autoc[0] > 0) {
      const { coeffs, errors } = levinson(autoc, maxOrder);
      const precision = qlpPrecision(n);
      // libFLAC FLAC__lpc_compute_best_order: expected residual bits per
      // order plus the warm-up and coefficient overhead.
      const errorScale = 0.5 / n;
      let bestOrder = 1;
      let bestEst = Infinity;
      for (let i = 0; i < errors.length; i += 1) {
        const order = i + 1;
        const e = errors[i];
        const perSample = e > 0 ? Math.max(0, 0.5 * Math.log2(errorScale * e)) : e < 0 ? 1e32 : 0;
        const est = perSample * (n - order) + order * (bps + precision);
        if (est < bestEst) {
          bestEst = est;
          bestOrder = order;
        }
      }
      const quant = quantize(coeffs[bestOrder - 1], precision);
      if (quant) {
        const u = lpcResidual(x, quant.q, quant.shift);
        if (u) {
          const plan = planRice(u, n, bestOrder);
          const bits = 8 + bestOrder * bps + 4 + 5 + bestOrder * precision + plan.bits;
          if (bits < best.bits) best = { kind: 'lpc', q: quant.q, shift: quant.shift, precision, u, plan, bits };
        }
      }
    }
  }
  return best;
}

function writeSubframe(w: BitWriter, x: Int32Array, sf: Subframe): void {
  const bps = BITS_PER_SAMPLE;
  const n = x.length;
  switch (sf.kind) {
    case 'constant':
      w.bits(0b00000000, 8);
      w.bits(x[0], bps);
      return;
    case 'verbatim':
      w.bits(0b00000010, 8);
      for (let i = 0; i < n; i += 1) w.bits(x[i], bps);
      return;
    case 'fixed':
      w.bits((0b001000 | sf.order) << 1, 8);
      for (let i = 0; i < sf.order; i += 1) w.bits(x[i], bps);
      writeResidual(w, sf.u, n, sf.order, sf.plan);
      return;
    case 'lpc': {
      const order = sf.q.length;
      w.bits((0b100000 | (order - 1)) << 1, 8);
      for (let i = 0; i < order; i += 1) w.bits(x[i], bps);
      w.bits(sf.precision - 1, 4);
      w.bits(sf.shift, 5);
      for (let i = 0; i < order; i += 1) w.bits(sf.q[i], sf.precision);
      writeResidual(w, sf.u, n, order, sf.plan);
    }
  }
}

// ── frame + stream ──────────────────────────────────────────────────────────

const SAMPLE_RATE_CODES: Record<number, number> = {
  88200: 1, 176400: 2, 192000: 3, 8000: 4, 16000: 5, 22050: 6, 24000: 7,
  32000: 8, 44100: 9, 48000: 10, 96000: 11,
};

function blockSizeCode(n: number): { code: number; extraBits: number } {
  if (n === 192) return { code: 1, extraBits: 0 };
  for (let c = 2; c <= 5; c += 1) if (n === 576 << (c - 2)) return { code: c, extraBits: 0 };
  for (let c = 8; c <= 15; c += 1) if (n === 256 << (c - 8)) return { code: c, extraBits: 0 };
  return n <= 256 ? { code: 6, extraBits: 8 } : { code: 7, extraBits: 16 };
}

/** FLAC's UTF-8-style coding of the frame number. */
function writeFrameNumber(w: BitWriter, v: number): void {
  if (v < 0x80) {
    w.bits(v, 8);
    return;
  }
  let len = 2;
  while (v >= 2 ** (5 * len + 1) && len < 6) len += 1;
  const lead = (0xff << (8 - len)) & 0xff;
  w.bits(lead | Math.floor(v / 2 ** (6 * (len - 1))), 8);
  for (let i = len - 2; i >= 0; i -= 1) w.bits(0x80 | (Math.floor(v / 2 ** (6 * i)) & 0x3f), 8);
}

/**
 * Encode mono Int16 samples as a FLAC file. Throws on a clip shorter than
 * FLAC_MIN_SAMPLES (the caller sends WAV).
 */
export function encodeFlacInt16(
  samples: Int16Array,
  sampleRate: number,
  blockSize = FLAC_BLOCK_SIZE,
): Uint8Array<ArrayBuffer> {
  const total = samples.length;
  if (total < FLAC_MIN_SAMPLES) throw new Error(`flac: clip shorter than ${FLAC_MIN_SAMPLES} samples`);
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || sampleRate >= 2 ** 20) {
    throw new Error(`flac: bad sample rate ${sampleRate}`);
  }
  const bps = BITS_PER_SAMPLE;
  const frames = Math.ceil(total / blockSize);
  // Worst case: every frame verbatim (2 bytes/sample) + header and footer.
  const w = new BitWriter(42 + total * 2 + frames * 24 + 16);
  w.pos = 42; // "fLaC" + STREAMINFO, written below once frame sizes are known
  const rateCode = SAMPLE_RATE_CODES[sampleRate] ?? 0;
  let minFrame = Infinity;
  let maxFrame = 0;
  const block = new Int32Array(blockSize);
  for (let f = 0; f < frames; f += 1) {
    const start = f * blockSize;
    const n = Math.min(blockSize, total - start);
    const x = n === blockSize ? block : new Int32Array(n);
    for (let i = 0; i < n; i += 1) x[i] = samples[start + i];
    const frameStart = w.bytePos;
    w.bits(0xfff8, 16); // sync + reserved 0 + fixed blocksize
    const bs = blockSizeCode(n);
    w.bits(bs.code, 4);
    w.bits(rateCode, 4);
    w.bits(0b0000, 4); // mono
    w.bits(0b100, 3); // 16 bits per sample
    w.bits(0, 1);
    writeFrameNumber(w, f);
    if (bs.extraBits) w.bits(n - 1, bs.extraBits);
    w.bits(crc8(w.buf, frameStart, w.bytePos), 8);
    writeSubframe(w, x, bestSubframe(x));
    w.alignZero();
    w.bits(crc16(w.buf, frameStart, w.bytePos), 16);
    const size = w.bytePos - frameStart;
    minFrame = Math.min(minFrame, size);
    maxFrame = Math.max(maxFrame, size);
  }
  const end = w.bytePos;

  const md5 = createHash('md5')
    .update(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength))
    .digest();
  const h = new BitWriter(42);
  for (const ch of 'fLaC') h.bits(ch.charCodeAt(0), 8);
  h.bits(0x80, 8); // last metadata block, type 0 = STREAMINFO
  h.bits(34, 24);
  const minBlock = frames === 1 ? total : blockSize;
  h.bits(minBlock, 16);
  h.bits(frames === 1 ? total : blockSize, 16);
  h.bits(minFrame, 24);
  h.bits(maxFrame, 24);
  h.bits(sampleRate, 20);
  h.bits(0, 3); // channels - 1
  h.bits(bps - 1, 5);
  h.bits(Math.floor(total / 2 ** 32), 4);
  h.bits(Math.floor(total / 2 ** 16) & 0xffff, 16);
  h.bits(total & 0xffff, 16);
  for (const b of md5) h.bits(b, 8);
  w.buf.set(h.buf, 0);
  return w.buf.slice(0, end);
}

/** Encode 16 kHz mono Float32 PCM as FLAC (samples quantized exactly like
 * encodeWav). */
export function encodeFlac(pcm: Float32Array, sampleRate: number): Uint8Array<ArrayBuffer> {
  return encodeFlacInt16(pcmToInt16(pcm), sampleRate);
}

// ── JIT warm-up ─────────────────────────────────────────────────────────────

/** Short synthetic clips that take every encoder path: digital silence
 * (constant), quiet and clipping-loud voice-like harmonics (LPC, long Rice
 * codes), full-scale and faint noise (verbatim, low orders), a low tone (high
 * fixed orders), a short last block, and a clip of the minimum length. */
function warmupClips(): Int16Array[] {
  let seed = 7;
  const rnd = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const voice = (gain: number, len = FLAC_BLOCK_SIZE): Int16Array => {
    const a = new Int16Array(len);
    let f0 = 120 + 80 * rnd();
    for (let i = 0; i < len; i += 1) {
      f0 += (rnd() - 0.5) * 0.5;
      const t = i / 16_000;
      let v = 0;
      for (let h = 1; h <= 6; h += 1) v += Math.sin(2 * Math.PI * f0 * h * t + h) / h;
      a[i] = Math.max(-32768, Math.min(32767, Math.round(gain * v * Math.sin((Math.PI * i) / len) + (rnd() - 0.5) * 300)));
    }
    return a;
  };
  const noise = (amp: number): Int16Array =>
    Int16Array.from({ length: FLAC_BLOCK_SIZE }, () => Math.round((rnd() * 2 - 1) * amp));
  const tone = Int16Array.from({ length: FLAC_BLOCK_SIZE }, (_, i) => Math.round(9000 * Math.sin((2 * Math.PI * 60 * i) / 16_000)));
  return [new Int16Array(FLAC_BLOCK_SIZE), voice(3000), voice(30_000), noise(32_767), noise(40), tone, voice(12_000, 700), voice(1000, FLAC_MIN_SAMPLES)];
}

const WARMUP_PASSES = 4;
let warmup: Promise<void> | null = null;

/**
 * Warm the encoder's JIT once per process (261222, T774). The first encode
 * in a fresh process runs in V8's interpreter: about 60 ms for a 3 s clip on
 * a server vCPU against 6-10 ms once optimized. Called when the player starts
 * speaking (voice:stt-prewarm), so by the end of the utterance the hot paths
 * are compiled. Runs in one-block steps (a few ms each) between event-loop
 * turns, so main never stalls for long; about 80 ms of CPU in all.
 */
export function prewarmFlacEncoder(): Promise<void> {
  if (!warmup) {
    warmup = (async () => {
      const clips = warmupClips();
      for (let pass = 0; pass < WARMUP_PASSES; pass += 1) {
        for (const clip of clips) {
          encodeFlacInt16(clip, 16_000);
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
    })().catch(() => {
      /* telemetry-free best effort: a failed warm-up only costs speed */
    });
  }
  return warmup;
}
