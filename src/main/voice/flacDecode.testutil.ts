/**
 * Strict FLAC decoder for mono 16-bit streams (261222, T774). Test helper
 * here: flacEncode.test.ts and stt.test.ts decode what the client uploads
 * and compare it sample for sample with the WAV. The same decoder runs in
 * production in sei-proxy (src/stt/flacDecode.ts), which turns an uploaded
 * FLAC back into the WAV that Scribe has always received; keep the two
 * copies identical.
 *
 * Strict on purpose: STREAMINFO first, one channel, 16 bits, every frame
 * header CRC-8 and frame CRC-16 checked, the sample count and the MD5 in
 * STREAMINFO checked when present, and a hard cap on the decoded samples (a
 * small FLAC can claim hours of audio). Anything off throws FlacDecodeError.
 * It accepts only the profile the client encoder writes (fixed blocksize of
 * 16..4608, FIXED order <= 4, LPC order <= 12, partition order <= 8), so the
 * encoder tests also prove the encoder stays inside what the proxy takes.
 */
import { createHash } from 'node:crypto';

export class FlacDecodeError extends Error {}

/** Profile limits (see the header). */
const MIN_BLOCK = 16;
const MAX_BLOCK = 4608;
const MAX_LPC_ORDER = 12;
const MAX_PARTITION_ORDER = 8;

function fail(msg: string): never {
  throw new FlacDecodeError(`flac: ${msg}`);
}

class BitReader {
  private bitPos = 0;
  constructor(
    private readonly buf: Uint8Array,
    bytePos: number,
  ) {
    this.bitPos = bytePos * 8;
  }

  get bytePos(): number {
    return this.bitPos >>> 3;
  }

  get aligned(): boolean {
    return (this.bitPos & 7) === 0;
  }

  /** `n` bits (0..32) as an unsigned number. */
  bits(n: number): number {
    if (n === 0) return 0;
    if (this.bitPos + n > this.buf.length * 8) fail('truncated stream');
    if (n > 24) {
      const hi = this.bits(n - 16);
      return hi * 65536 + this.bits(16);
    }
    // A 32-bit big-endian window at the current byte (bytes past the end
    // read as 0; the bounds check above keeps them out of the result).
    const b = this.buf;
    const i = this.bitPos >>> 3;
    const w = (((b[i] ?? 0) << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0)) >>> 0;
    const v = ((w << (this.bitPos & 7)) >>> 0) >>> (32 - n);
    this.bitPos += n;
    return v;
  }

  signed(n: number): number {
    if (n === 0) return 0;
    const v = this.bits(n);
    return v >= 2 ** (n - 1) ? v - 2 ** n : v;
  }

  /** Count zero bits up to the next one bit (consumed). */
  unary(): number {
    let q = 0;
    for (;;) {
      if (this.bitPos >= this.buf.length * 8) fail('truncated stream');
      const off = this.bitPos & 7;
      const rest = (this.buf[this.bitPos >>> 3]! << off) & 0xff;
      if (rest === 0) {
        q += 8 - off;
        this.bitPos += 8 - off;
        continue;
      }
      const lead = Math.clz32(rest) - 24;
      q += lead;
      this.bitPos += lead + 1;
      return q;
    }
  }

  alignToByte(): void {
    this.bitPos = (this.bitPos + 7) & ~7;
  }
}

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
  for (let i = from; i < to; i += 1) c = CRC8[c ^ b[i]!]!;
  return c;
}

function crc16(b: Uint8Array, from: number, to: number): number {
  let c = 0;
  for (let i = from; i < to; i += 1) c = ((c << 8) & 0xffff) ^ CRC16[(c >>> 8) ^ b[i]!]!;
  return c;
}

const RATE_BY_CODE = [0, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000];

export interface DecodedFlac {
  sampleRate: number;
  samples: Int16Array;
}

function readResidual(r: BitReader, out: Int32Array, blockSize: number, order: number): void {
  const method = r.bits(2);
  if (method > 1) fail('reserved residual method');
  const paramBits = method === 0 ? 4 : 5;
  const escape = method === 0 ? 15 : 31;
  const partOrder = r.bits(4);
  if (partOrder > MAX_PARTITION_ORDER) fail('partition order beyond profile');
  const parts = 1 << partOrder;
  if (blockSize % parts !== 0) fail('bad partition order');
  const partLen = blockSize / parts;
  if (partLen < order) fail('bad partition order');
  let i = order;
  for (let p = 0; p < parts; p += 1) {
    const m = p === 0 ? partLen - order : partLen;
    const k = r.bits(paramBits);
    if (k === escape) {
      const n = r.bits(5);
      if (n === 0) {
        out.fill(0, i, i + m);
        i += m;
        continue;
      }
      for (let j = 0; j < m; j += 1) out[i++] = r.signed(n);
      continue;
    }
    const scale = 2 ** k;
    for (let j = 0; j < m; j += 1) {
      const q = r.unary();
      const u = q * scale + r.bits(k);
      out[i++] = u % 2 === 0 ? u / 2 : -(u + 1) / 2;
    }
  }
}

function outOfRange(): never {
  fail('sample out of range');
}

/** What turns a parsed subframe into samples (run once the frame CRC held). */
interface Restore {
  /** 0 = samples as read; 1..4 = FIXED order; LPC sets `q`. */
  order: number;
  q: Int32Array | null;
  shift: number;
  wasted: number;
}

/** Parse one subframe into `x` (length = the frame's block size): warm-up
 * and residuals only. The prediction (restore) runs after the frame CRC, so
 * a damaged frame costs a parse, never the reconstruction. */
function readSubframe(r: BitReader, x: Int32Array): Restore {
  const blockSize = x.length;
  if (r.bits(1) !== 0) fail('bad subframe padding');
  const type = r.bits(6);
  let wasted = 0;
  if (r.bits(1) === 1) wasted = r.unary() + 1;
  const bps = 16 - wasted;
  if (bps <= 0) fail('bad wasted bits');
  if (type === 0) {
    x.fill(r.signed(bps));
    return { order: 0, q: null, shift: 0, wasted };
  }
  if (type === 1) {
    for (let i = 0; i < blockSize; i += 1) x[i] = r.signed(bps);
    return { order: 0, q: null, shift: 0, wasted };
  }
  if (type >= 8 && type <= 12) {
    const order = type - 8;
    if (order > blockSize) fail('fixed order beyond block');
    for (let i = 0; i < order; i += 1) x[i] = r.signed(bps);
    readResidual(r, x, blockSize, order);
    // FIXED order 0 is "samples = residuals": range-check them in restore.
    return { order, q: null, shift: 0, wasted };
  }
  if (type >= 32) {
    const order = type - 31;
    if (order > MAX_LPC_ORDER) fail('lpc order beyond profile');
    if (order > blockSize) fail('lpc order beyond block');
    for (let i = 0; i < order; i += 1) x[i] = r.signed(bps);
    const precision = r.bits(4) + 1;
    if (precision === 16) fail('bad lpc precision');
    const shift = r.signed(5);
    if (shift < 0) fail('negative lpc shift');
    const q = new Int32Array(order);
    for (let i = 0; i < order; i += 1) q[i] = r.signed(precision);
    readResidual(r, x, blockSize, order);
    return { order, q, shift, wasted };
  }
  fail('reserved subframe type');
}

/** Run the prediction in place, failing on the first sample outside 16 bits
 * (so a stream built to overflow stops at once, not after the frame). */
function restore(x: Int32Array, how: Restore): void {
  const blockSize = x.length;
  const { order, q, wasted } = how;
  const lo = -32768 >> wasted;
  const hi = 32767 >> wasted;
  if (q) {
    const div = 2 ** how.shift;
    for (let i = order; i < blockSize; i += 1) {
      let sum = 0;
      for (let j = 0; j < order; j += 1) sum += q[j]! * x[i - 1 - j]!;
      const v = x[i]! + Math.floor(sum / div);
      if (v < lo || v > hi) outOfRange();
      x[i] = v;
    }
  } else {
    for (let i = order; i < blockSize; i += 1) {
      let v = x[i]!;
      switch (order) {
        case 1:
          v += x[i - 1]!;
          break;
        case 2:
          v += 2 * x[i - 1]! - x[i - 2]!;
          break;
        case 3:
          v += 3 * x[i - 1]! - 3 * x[i - 2]! + x[i - 3]!;
          break;
        case 4:
          v += 4 * x[i - 1]! - 6 * x[i - 2]! + 4 * x[i - 3]! - x[i - 4]!;
          break;
        default:
          break;
      }
      if (v < lo || v > hi) outOfRange();
      x[i] = v;
    }
  }
  if (wasted) for (let i = 0; i < blockSize; i += 1) x[i] = x[i]! * 2 ** wasted;
}

/**
 * Decode a mono 16-bit FLAC. `maxSamples` caps the decoded length (checked
 * against STREAMINFO before any frame is read; frames are then held to the
 * STREAMINFO count). `sampleRate`, when given, must match STREAMINFO.
 */
export function decodeFlacMono16(buf: Uint8Array, opts: { maxSamples: number; sampleRate?: number }): DecodedFlac {
  if (buf.length < 42) fail('too short');
  if (String.fromCharCode(buf[0]!, buf[1]!, buf[2]!, buf[3]!) !== 'fLaC') fail('no fLaC marker');
  const r = new BitReader(buf, 4);
  // STREAMINFO must come first.
  let last = r.bits(1);
  if (r.bits(7) !== 0) fail('STREAMINFO not first');
  if (r.bits(24) !== 34) fail('bad STREAMINFO length');
  const minBlock = r.bits(16);
  const maxBlock = r.bits(16);
  r.bits(24); // min frame size
  r.bits(24); // max frame size
  const sampleRate = r.bits(20);
  const channels = r.bits(3) + 1;
  const bps = r.bits(5) + 1;
  const total = r.bits(4) * 2 ** 32 + r.bits(32);
  const md5 = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) md5[i] = r.bits(8);
  if (channels !== 1) fail('not mono');
  if (bps !== 16) fail('not 16-bit');
  if (sampleRate === 0) fail('no sample rate');
  if (opts.sampleRate !== undefined && sampleRate !== opts.sampleRate) fail('sample rate differs');
  if (maxBlock < MIN_BLOCK || maxBlock > MAX_BLOCK || minBlock > maxBlock) fail('block size beyond profile');
  if (total === 0) fail('unknown sample count');
  if (total > opts.maxSamples) fail('too long');
  let pos = r.bytePos;
  while (!last) {
    if (pos + 4 > buf.length) fail('truncated metadata');
    last = buf[pos]! >>> 7;
    const len = (buf[pos + 1]! << 16) | (buf[pos + 2]! << 8) | buf[pos + 3]!;
    pos += 4 + len;
  }
  if (pos > buf.length) fail('truncated metadata');

  const samples = new Int16Array(total);
  const scratch = new Int32Array(maxBlock);
  const maxFrames = Math.ceil(total / maxBlock);
  let frames = 0;
  let decoded = 0;
  while (pos < buf.length) {
    if (decoded === total || ++frames > maxFrames) fail('more frames than STREAMINFO');
    const frameStart = pos;
    const fr = new BitReader(buf, pos);
    const sync = fr.bits(15);
    if (sync !== 0x7ffc) fail('lost frame sync');
    if (fr.bits(1) !== 0) fail('variable block size');
    const bsCode = fr.bits(4);
    const rateCode = fr.bits(4);
    const chan = fr.bits(4);
    const sizeCode = fr.bits(3);
    if (fr.bits(1) !== 0) fail('reserved frame bit');
    if (chan !== 0) fail('frame not mono');
    if (sizeCode !== 0 && sizeCode !== 4) fail('frame not 16-bit');
    // UTF-8-coded frame/sample number: only its length matters here.
    const lead = fr.bits(8);
    let extra = 0;
    if (lead >= 0x80) {
      if (lead >= 0xfe || (lead & 0xc0) === 0x80) fail('bad frame number');
      let m = 0x40;
      while (lead & m) {
        extra += 1;
        m >>>= 1;
      }
    }
    for (let i = 0; i < extra; i += 1) if ((fr.bits(8) & 0xc0) !== 0x80) fail('bad frame number');
    let blockSize: number;
    if (bsCode === 0) fail('reserved block size');
    else if (bsCode === 1) blockSize = 192;
    else if (bsCode <= 5) blockSize = 576 << (bsCode - 2);
    else if (bsCode === 6) blockSize = fr.bits(8) + 1;
    else if (bsCode === 7) blockSize = fr.bits(16) + 1;
    else blockSize = 256 << (bsCode - 8);
    if (rateCode === 12) fr.bits(8);
    else if (rateCode === 13 || rateCode === 14) fr.bits(16);
    else if (rateCode === 15) fail('bad sample rate code');
    else if (rateCode !== 0 && RATE_BY_CODE[rateCode] !== sampleRate) fail('frame sample rate differs');
    const headerEnd = fr.bytePos;
    if (fr.bits(8) !== crc8(buf, frameStart, headerEnd)) fail('frame header crc');
    // Fixed blocksize: every frame holds maxBlock samples except the last,
    // which may be shorter and must end exactly at the STREAMINFO count.
    if (blockSize > maxBlock || decoded + blockSize > total) fail('frame beyond STREAMINFO');
    if (blockSize !== maxBlock && decoded + blockSize !== total) fail('short frame before the last');
    const x = scratch.subarray(0, blockSize);
    const how = readSubframe(fr, x);
    fr.alignToByte();
    const crcAt = fr.bytePos;
    if (fr.bits(16) !== crc16(buf, frameStart, crcAt)) fail('frame crc');
    restore(x, how);
    samples.set(x, decoded);
    decoded += blockSize;
    pos = fr.bytePos;
  }
  if (decoded !== total) fail('sample count differs from STREAMINFO');
  if (md5.some((b) => b !== 0)) {
    const got = createHash('md5').update(new Uint8Array(samples.buffer, 0, samples.byteLength)).digest();
    if (!got.equals(Buffer.from(md5))) fail('md5 mismatch');
  }
  return { sampleRate, samples };
}
