import { describe, expect, it } from 'vitest';
import {
  createHudState,
  decideHud,
  markHudRoutine,
  HUD_DETAIL_H as DH,
  HUD_DETAIL_W as DW,
  HUD_FINE_H as FH,
  HUD_FINE_W as FW,
  HUD_THUMB_H as H,
  HUD_THUMB_W as W,
  type HudReading,
  type HudState,
} from './hudSignal';

/** A textured scene shifted `dx` px, with optional boxes painted on top. */
function frame(dx: number, boxes: Array<{ x: number; y: number; w: number; h: number; v: number }> = [], gain = 0): Uint8ClampedArray {
  const t = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      let v = 90 + 60 * Math.sin((x + dx) / 3) * Math.cos(y / 4) + gain;
      for (const b of boxes) if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h) v = b.v;
      t[i] = v;
      t[i + 1] = v * 0.8;
      t[i + 2] = v * 0.6;
      t[i + 3] = 255;
    }
  return t;
}

/** Feed 10 Hz frames from `scene(tSeconds)`; return fire times in seconds. */
function run(seconds: number, scene: (t: number) => Uint8ClampedArray): number[] {
  const st = createHudState();
  const fires: number[] = [];
  for (let i = 0; i < seconds * 10; i++) if (decideHud(st, i * 100, scene(i / 10))) fires.push(i / 10);
  return fires;
}

const sway = (t: number): number => Math.round(3 * Math.sin(t * 1.1));
const banner = { x: 18, y: 24, w: 28, h: 6, v: 250 };

// 261213d: these run whole replays of synthetic frames; at 1-3 s each alone
// they crossed vitest's 5 s default under a loaded full run.
describe('HUD arm (261213, QA R3-R5)', { timeout: 30_000 }, () => {
  it('fires once when a banner appears over a swaying scene and holds', () => {
    const fires = run(30, (t) => frame(sway(t), t >= 15 && t < 18 ? [banner] : []));
    expect(fires.filter((f) => f >= 15 && f < 16.5)).toHaveLength(1);
    // Not when it goes away, and nothing else in the calm stretches.
    expect(fires.filter((f) => f < 15 || f >= 16.5)).toEqual([]);
  });

  it('stays quiet through a steady pan, the scene moving everywhere at once', () => {
    expect(run(30, (t) => frame(Math.round(t * 4)))).toEqual([]);
  });

  it('does not fire on a whole-screen flash or cut (that is the colour arm)', () => {
    const fires = run(30, (t) => frame(sway(t), [], t >= 15 && t < 15.3 ? 120 : 0));
    expect(fires).toEqual([]);
    const cut = run(30, (t) => (t < 15 ? frame(sway(t)) : frame(sway(t) + 20, [], -40)));
    expect(cut).toEqual([]);
  });

  it('fires again for a second, different event in another place', () => {
    const toast = { x: 8, y: 2, w: 30, h: 4, v: 20 };
    const fires = run(40, (t) => frame(sway(t), [...(t >= 12 && t < 16 ? [banner] : []), ...(t >= 26 && t < 30 ? [toast] : [])]));
    expect(fires.filter((f) => f >= 12 && f < 13.5)).toHaveLength(1);
    expect(fires.filter((f) => f >= 26 && f < 27.5)).toHaveLength(1);
    expect(fires).toHaveLength(2);
  });
});

/** The grey detail frame (3x the thumbnail) of the same scene, with a
 *  "text" pattern inside the banner that the thumbnail is too coarse to see. */
function detailFrame(dx: number, box: { x: number; y: number; w: number; h: number } | null, text: number): Uint8Array {
  const d = new Uint8Array(DW * DH);
  const k = DW / W;
  for (let y = 0; y < DH; y++)
    for (let x = 0; x < DW; x++) {
      let v = 90 + 60 * Math.sin((x / k + dx) / 3) * Math.cos(y / k / 4);
      if (box && x >= box.x * k && x < (box.x + box.w) * k && y >= box.y * k && y < (box.y + box.h) * k) {
        // Glyph-sized stripes whose phase is the "name" in the banner.
        v = ((Math.floor(x / 3) + text) % 3 === 0 && y % 6 < 4) ? 40 : 250;
      }
      d[y * DW + x] = v;
    }
  return d;
}

function runDetailed(
  seconds: number,
  scene: (t: number) => { box: typeof banner | null; text: number },
): Array<{ t: number; r: HudReading }> {
  const st = createHudState();
  const out: Array<{ t: number; r: HudReading }> = [];
  for (let i = 0; i < seconds * 10; i++) {
    const t = i / 10;
    const s = scene(t);
    const r = decideHud(st, i * 100, frame(sway(t), s.box ? [s.box] : []), detailFrame(sway(t), s.box, s.text));
    if (r) out.push({ t, r });
  }
  return out;
}

describe('HUD arm, second pass (261213b)', { timeout: 30_000 }, () => {
  // 261213c (QA3 R6): 45 s rather than 90 (ten hops is already past the
  // churn limit) and an explicit timeout: at 90 s it took close to vitest's
  // 5 s default under a loaded full run and failed now and then.
  it('a hover highlight hopping between nearby slots goes quiet after a few fires', { timeout: 20_000 }, () => {
    const slots = [8, 16, 24, 16];
    const fires = run(45, (t) => frame(sway(t), t >= 5 ? [{ x: slots[Math.floor(t / 4) % 4], y: 30, w: 7, h: 5, v: 240 }] : []));
    expect(fires.length).toBeGreaterThan(0);
    expect(fires.length).toBeLessThanOrEqual(3);
  });

  it('a banner whose text is rewritten in place fires again (a multi-kill)', () => {
    const out = runDetailed(40, (t) => ({ box: t >= 10 && t < 22 ? banner : null, text: t < 13 ? 0 : t < 16 ? 1 : 2 }));
    expect(out.filter((f) => !f.r.retrigger && f.t >= 10 && f.t < 11.5)).toHaveLength(1);
    const re = out.filter((f) => f.r.retrigger);
    expect(re.map((f) => Math.floor(f.t))).toEqual([13, 16]);
    // And not when the banner goes away.
    expect(out.filter((f) => f.t >= 17)).toEqual([]);
  });

  it('a box whose text keeps changing re-fires only a couple of times', () => {
    const out = runDetailed(22, (t) => ({ box: t >= 10 ? banner : null, text: t < 10 ? 0 : Math.floor((t - 10) / 2.5) }));
    expect(out.filter((f) => f.r.retrigger)).toHaveLength(2);
    expect(out).toHaveLength(3);
  });

  it('a still banner over a swaying scene does not re-fire', () => {
    const out = runDetailed(22, (t) => ({ box: t >= 10 ? banner : null, text: 0 }));
    expect(out).toHaveLength(1);
  });

  it('marks a wide box as a banner, and a subtitle line or a corner toast as not (261213c)', () => {
    const subtitle = { x: 12, y: 31, w: 40, h: 4, v: 250 };
    const corner = { x: 50, y: 4, w: 10, h: 5, v: 250 };
    const big = (box: typeof banner) => runDetailed(16, (t) => ({ box: t >= 10 ? box : null, text: 0 }));
    expect(big(banner).map((f) => f.r.big === true)).toEqual([true]);
    expect(big(subtitle).map((f) => f.r.big === true)).toEqual([false]);
    expect(big(corner).map((f) => f.r.big === true)).toEqual([false]);
  });

  it('does not fire again where a look found nothing worth saying (261213c)', () => {
    const st = createHudState();
    const line = (n: number) => ({ x: 12, y: 31, w: 40, h: 4, v: n % 2 ? 250 : 30 });
    const fires: number[] = [];
    for (let i = 0; i < 400; i++) {
      const t = i / 10;
      // A new subtitle line every 8 s from t=10.
      const box = t >= 10 ? line(Math.floor((t - 10) / 8)) : null;
      const r = decideHud(st, i * 100, frame(sway(t), box ? [box] : []), detailFrame(sway(t), box, 0));
      if (r) {
        fires.push(Math.floor(t));
        // The look at the first one came back silent.
        if (fires.length === 1) markHudRoutine(st, r.block, i * 100);
      }
    }
    expect(fires).toEqual([10]);
  });
});

/** 261213d: a fine grey frame (HUD_FINE_W x HUD_FINE_H) of a swaying scene
 *  with small text-like boxes, and the coarse thumbnail made from it. */
type FineBox = { x: number; y: number; w: number; h: number; phase?: number; plate?: number; digit?: number };
/** 3x5 digits, a corner counter at 720p scaled to the fine frame. */
const DIGITS: Record<number, string[]> = {
  0: ['111', '101', '101', '101', '111'],
  1: ['010', '110', '010', '010', '111'],
  2: ['111', '001', '111', '100', '111'],
};
const fineScenes = new Map<number, Float64Array>();
function fineScene(dx: number): Float64Array {
  let s = fineScenes.get(dx);
  if (!s) {
    s = new Float64Array(FW * FH);
    for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) s[y * FW + x] = 90 + 60 * Math.sin((x / 6 + dx) / 3) * Math.cos(y / 24);
    fineScenes.set(dx, s);
  }
  return s;
}
function fineFrame(dx: number, boxes: FineBox[] = [], gain = 0): Uint8Array {
  const f = new Uint8Array(FW * FH);
  const scene = fineScene(dx);
  for (let y = 0; y < FH; y++)
    for (let x = 0; x < FW; x++) {
      let v = scene[y * FW + x] + gain;
      for (const b of boxes)
        if (b.digit !== undefined && x >= b.x && x < b.x + 3 && y >= b.y && y < b.y + 5)
          v = DIGITS[b.digit][y - b.y][x - b.x] === '1' ? 235 : 30;
        else if (x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h && b.digit === undefined)
          // Glyph-like strokes; the phase is the text.
          v = (Math.floor(x / 2) + (b.phase ?? 0)) % 3 === 0 || (y - b.y) % 5 === 0 ? 245 : b.plate !== undefined ? 30 : v;
        // The still backing plate a HUD counter sits on.
        else if (b.plate !== undefined && x >= b.x - b.plate && x < b.x + b.w + b.plate && y >= b.y - b.plate && y < b.y + b.h + b.plate)
          v = 30;
      f[y * FW + x] = Math.max(0, Math.min(255, v));
    }
  return f;
}
function coarseOf(f: Uint8Array): Uint8ClampedArray {
  const t = new Uint8ClampedArray(W * H * 4);
  const k = FW / W;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let sum = 0;
      for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) sum += f[(y * k + dy) * FW + x * k + dx];
      const v = sum / (k * k);
      const i = (y * W + x) * 4;
      t[i] = v;
      t[i + 1] = v * 0.8;
      t[i + 2] = v * 0.6;
      t[i + 3] = 255;
    }
  return t;
}
function runFine(seconds: number, scene: (t: number) => Uint8Array, onFire?: (st: HudState, r: HudReading, at: number) => void) {
  const st = createHudState();
  const out: Array<{ t: number; r: HudReading }> = [];
  for (let i = 0; i < seconds * 10; i++) {
    const f = scene(i / 10);
    const r = decideHud(st, i * 100, coarseOf(f), undefined, f);
    if (r) {
      out.push({ t: i / 10, r });
      onFire?.(st, r, i * 100);
    }
  }
  return out;
}

describe('HUD fine arm (261213d, QA4 must-fix 2)', () => {
  const feed = { x: 8, y: 14, w: 70, h: 6 }; // a kill feed line, top left
  const centre = { x: 150, y: 120, w: 80, h: 7 }; // "ELIMINATED name"
  const counter = (n: number) => ({ x: 352, y: 6, w: 3, h: 5, digit: n, plate: 3 }); // one digit on its plate, top right

  it('fires on a kill feed line, a counter digit and a centre kill line over a swaying scene', { timeout: 60_000 }, () => {
    const out = runFine(36, (t) =>
      fineFrame(sway(t), [
        ...(t >= 10 && t < 14 ? [feed] : []),
        counter(t >= 20 ? 1 : 0),
        ...(t >= 28 && t < 31 ? [centre] : []),
      ]),
    );
    const at = (a: number) => out.filter((f) => f.t >= a && f.t < a + 1.5);
    expect(at(10)).toHaveLength(1);
    expect(at(10)[0].r.big).toBeFalsy();
    expect(at(20)).toHaveLength(1);
    expect(at(28)).toHaveLength(1);
    expect(at(28)[0].r.big).toBe(true);
    // Nothing else: not the calm stretches, not the lines going away.
    expect(out).toHaveLength(3);
  });

  it('stays quiet through a sway, a steady pan, a flash and a cut', { timeout: 60_000 }, () => {
    expect(runFine(25, (t) => fineFrame(sway(t)))).toEqual([]);
    expect(runFine(25, (t) => fineFrame(Math.round(t * 4)))).toEqual([]);
    expect(runFine(25, (t) => fineFrame(sway(t), [], t >= 12 && t < 12.3 ? 120 : 0))).toEqual([]);
    expect(runFine(25, (t) => (t < 12 ? fineFrame(sway(t)) : fineFrame(sway(t) + 20, [], -40)))).toEqual([]);
  });

  it('a hover highlight or a subtitle box rewriting itself goes quiet after a few fires', { timeout: 60_000 }, () => {
    const slots = [40, 90, 140, 90];
    const hover = runFine(45, (t) => fineFrame(sway(t), t >= 5 ? [{ x: slots[Math.floor(t / 4) % 4], y: 170, w: 30, h: 20 }] : []));
    expect(hover.length).toBeGreaterThan(0);
    expect(hover.length).toBeLessThanOrEqual(3);
    const sub = runFine(45, (t) => fineFrame(sway(t), t >= 5 ? [{ x: 100, y: 196, w: 180, h: 8, phase: Math.floor((t - 5) / 3) }] : []));
    expect(sub.length).toBeLessThanOrEqual(3);
    expect(sub.every((f) => !f.r.big)).toBe(true);
  });

  it('a region a look found routine stays quiet (the subtitle case)', { timeout: 60_000 }, () => {
    const out = runFine(
      40,
      (t) => fineFrame(sway(t), t >= 10 ? [{ x: 100, y: 196, w: 180, h: 8, phase: Math.floor((t - 10) / 8) }] : []),
      (st, r, at) => markHudRoutine(st, r.block, at),
    );
    expect(out.map((f) => Math.floor(f.t))).toEqual([10]);
  });
});
