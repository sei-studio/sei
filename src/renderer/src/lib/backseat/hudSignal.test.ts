import { describe, expect, it } from 'vitest';
import {
  createHudState,
  decideHud,
  markHudRoutine,
  HUD_DETAIL_H as DH,
  HUD_DETAIL_W as DW,
  HUD_THUMB_H as H,
  HUD_THUMB_W as W,
  type HudReading,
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

describe('HUD arm (261213, QA R3-R5)', () => {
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

describe('HUD arm, second pass (261213b)', () => {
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
