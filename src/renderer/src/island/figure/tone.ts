/**
 * Makes a drawn figure belong on the island: its lines get the island's strength and take the colour of what they lie on, and its colours
 * move into the island's range. The same steps the figures in scene/assets/people went through (tone.test.ts compares with those files).
 * No randomness and only the pixels of one cell count, so frames cannot flicker.
 */
import { H, W } from './grid';

type Lab = [number, number, number];

/** The colours of the island (rrggbb, 217 of them), without its near-blacks. */
const PALETTE =
  'a4e7da4e4d56e3b04f422c32dda1a26e8b5d8a8873cc433980727aa5a1c6113045c68a5fa4cb5f5d7350d1c8b14f405b799d533f552a6d4f424659445a8f8cc7d67d' +
  '55689b937046fbab80f3efd2abb28c8ba4684e37362d3b31dec4a18d6c54291e30a78365ba675c9c9b9ff18ca0794a3b7cc1bc279a81a58152d0e7d38f73683f603e' +
  'c4c2c263452878636cb55e7532453acd9f50ad6a4b996cb8324b31c46c843a5d70d17667d5d0c7e29b6d73d7cb486a42a3795bb5c47acfa46d5d607f4b3483a4c6dd' +
  'bdb1dfeac179325692735a5dd75d7f72afa285a9ca9fbb6cdce77ec19765d28566967a6c4c3f4aa7988d414e3cd3dae8213f4ab8aa9b33274963473b56352c978b8a' +
  '3a466d6f915148787e63864c2d5055934d68508386b089669c6c506c3e2fccc1888bb258bb9b8164b78f825aa7403343f3db9051744553382120203e50664bbaa67d' +
  'a859512f365f67204070687a9d7d68773854949971c6e174a655705d7d4c793837684e522d4c664235554b433e59464b6449968d8cb5f5c09ac2baaac37661b9d074' +
  '875743e58e739ebf5f7c67552c314a85a65944507b312b33795e55bfa86a4b79a5bc8437837f8b3f6c5ee6decb5e282a5a3f35d77c9450a3afb0946c3d615f71758c' +
  '500b2adcb27567584ce4e8ed8e8959a3b3737678655a485c656a65ebdcb5432c07ee7944b6bcdc5f5267a9a49f6c5a6764505e805f481b342d7d9862f2e8b3525964' +
  'b88f626e80584b2a24dd84722f573f5c504dfaf9f4555b29c9c9d9985e3ebed5c897735a659f96b1aeb9656c3d663d41785647391d1e47262e876d67668eb8b6b3ab' +
  '94ae69cbb59cadc8728b64504d5c8aa91c47537c63204231f39c7c7f6664b57d5770522c94494541322da688758d909c3e4459dfd2b6436c79';
// a, b: lightness of an outline for a surface of lightness L = a + b (L - .3); lit, shade: weaker on the lit side (left, top), stronger on
// the other; inner: how far an inner line lies under its material; curve: lightness in (AT) -> out
const S = { a: 0.3, b: 0.28, lit: 0.025, shade: 0.015, inner: 0.15, cmax: 0.15, cool: 0.03, eye: 0.26 };
const AT = [0, 0.17, 0.3, 0.45, 0.6, 0.8, 0.92, 1];
const CURVE = [0.28, 0.305, 0.375, 0.48, 0.61, 0.805, 0.91, 0.955];
const DARK = 0.36;

const lin = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
function labOf(r: number, g: number, b: number): Lab {
  const [x, y, z] = [lin(r / 255), lin(g / 255), lin(b / 255)];
  const l = Math.cbrt(0.4122214708 * x + 0.5363325363 * y + 0.0514459929 * z),
    m = Math.cbrt(0.2119034982 * x + 0.6806995451 * y + 0.1073969566 * z),
    s = Math.cbrt(0.0883024619 * x + 0.2817188376 * y + 0.6299787005 * z);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function rgbOf([L, A, B]: Lab): [number, number, number] {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3,
    m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3,
    s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const out = (v: number): number => {
    const c = Math.min(1, Math.max(0, v));
    return Math.round((c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255);
  };
  return [
    out(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    out(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    out(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}
const island: Lab[] = [];
for (let i = 0; i < PALETTE.length; i += 6) {
  const n = parseInt(PALETTE.slice(i, i + 6), 16);
  island.push(labOf(n >> 16, (n >> 8) & 255, n & 255));
}

/** Lightness into the island's range, strong colour held back, shadows a little cooler. */
function tone([L, A, B]: Lab): Lab {
  let i = 1;
  while (i < AT.length - 1 && L > AT[i]) i++;
  const u = Math.min(1, Math.max(0, (L - AT[i - 1]) / (AT[i] - AT[i - 1])));
  const l = CURVE[i - 1] + (CURVE[i] - CURVE[i - 1]) * u;
  const c = Math.hypot(A, B),
    k = 0.6 * S.cmax;
  const c2 = c > k ? k + (S.cmax - k) * (1 - Math.exp(-(c - k) / (S.cmax - k))) : c;
  const f = c2 / Math.max(c, 1e-6);
  return [l, A * f, B * f + S.cool * Math.min(l - 0.62, 0)];
}

/** A small step toward the nearest colour of the island, never far from its own hue: light skin and white hair move least. */
function snap(q: Lab): Lab {
  let best = island[0],
    dist = Infinity;
  for (const p of island) {
    const d = (q[0] - p[0]) ** 2 + (2.2 * (q[1] - p[1])) ** 2 + (2.2 * (q[2] - p[2])) ** 2;
    if (d < dist) {
      dist = d;
      best = p;
    }
  }
  const c0 = Math.hypot(q[1], q[2]);
  const reach = Math.min(0.011, 0.002 + 0.15 * c0) * Math.min(1, Math.max(0.15, (1 - q[0]) / 0.35));
  const f = Math.min(1, reach / Math.max(Math.hypot(best[1] - q[1], best[2] - q[2]), 1e-6));
  const o: Lab = [q[0] + (best[0] - q[0]) * f, q[1] + (best[1] - q[1]) * f, q[2] + (best[2] - q[2]) * f];
  const g = Math.max(1, (0.95 * c0) / Math.max(Math.hypot(o[1], o[2]), 1e-6));
  return [o[0], o[1] * g, o[2] * g];
}

const OFFSETS: [number, number, number][] = [];
for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) if (j || i) OFFSETS.push([i, j, 1 / (j * j + i * i)]);

/** The material a line at (x, y) lies on: the closest usable pixel, evened out over those like it. Null = nothing usable near. */
function material(L: Lab[], ok: Uint8Array, x: number, y: number): Lab | null {
  let best = 0,
    b: Lab | null = null;
  const seen: [Lab, number][] = [];
  for (const [i, j, w] of OFFSETS) {
    const X = x + i,
      Y = y + j;
    if (X < 0 || Y < 0 || X >= W || Y >= H || !ok[Y * W + X]) continue;
    const v = L[Y * W + X];
    seen.push([v, w]);
    if (w > best) {
      best = w;
      b = v;
    }
  }
  if (!b) return null;
  const n: Lab = [0, 0, 0];
  let t = 0;
  for (const [v, w] of seen) {
    const q = Math.exp(-(((v[0] - b[0]) / 0.09) ** 2 + ((v[1] - b[1]) / 0.09) ** 2 + ((v[2] - b[2]) / 0.09) ** 2)) * w;
    n[0] += q * v[0];
    n[1] += q * v[1];
    n[2] += q * v[2];
    t += q;
  }
  return [n[0] / t, n[1] / t, n[2] / t];
}

function toneCell(px: Uint8Array, labs: Map<number, Lab>, ends: Map<number, [number, number, number]>): void {
  const N = W * H,
    on = new Uint8Array(N),
    inside = new Uint8Array(N),
    edge = new Uint8Array(N),
    dark = new Uint8Array(N),
    light = new Uint8Array(N);
  const L: Lab[] = new Array<Lab>(N),
    out: Lab[] = new Array<Lab>(N);
  let top = H,
    bottom = -1;
  for (let i = 0; i < N; i++) {
    if (!px[i * 4 + 3]) continue;
    on[i] = 1;
    const y = (i / W) | 0;
    if (y < top) top = y;
    bottom = y;
    const key = (px[i * 4] << 16) | (px[i * 4 + 1] << 8) | px[i * 4 + 2];
    let v = labs.get(key);
    if (!v) labs.set(key, (v = labOf(px[i * 4], px[i * 4 + 1], px[i * 4 + 2])));
    L[i] = v;
    out[i] = tone(v);
  }
  if (bottom < 0) return;
  const at = (a: Uint8Array, x: number, y: number): boolean => x >= 0 && y >= 0 && x < W && y < H && a[y * W + x] === 1;
  for (let i = 0; i < N; i++) {
    if (!on[i]) continue;
    const x = i % W,
      y = (i / W) | 0;
    if (at(on, x - 1, y) && at(on, x, y - 1) && at(on, x + 1, y) && at(on, x, y + 1)) {
      inside[i] = 1;
      if (L[i][0] < DARK) dark[i] = 1;
      else light[i] = 1;
    } else edge[i] = 1;
  }

  // Inner lines: dark and thin, something clearly lighter close by most of the way round. A line is one pixel wide: anything that fills
  // 2x2 is a dark material (fur, boots, a coat) and keeps its own colour.
  const block = (x: number, y: number): boolean => at(dark, x, y) && at(dark, x + 1, y) && at(dark, x, y + 1) && at(dark, x + 1, y + 1);
  const under = new Float64Array(N),
    usable = inside.slice();
  for (let i = 0; i < N; i++) {
    if (!dark[i]) continue;
    const x = i % W,
      y = (i / W) | 0,
      l = L[i][0];
    const R = material(L, light, x, y);
    under[i] = R ? R[0] : l;
    if (!R || block(x, y) || block(x - 1, y) || block(x, y - 1) || block(x - 1, y - 1)) continue;
    let all = 0,
      lighter = 0;
    for (const [a, b] of OFFSETS) {
      if (!at(light, x + a, y + b)) continue;
      all++;
      if (L[(y + b) * W + x + a][0] > l + 0.12) lighter++;
    }
    const thin = Math.min(1, Math.max(0, (lighter / all - 0.38) / 0.2));
    if (!thin) continue;
    if (thin >= 0.5) usable[i] = 0;
    const T = tone(R),
      own = out[i];
    const line: Lab = [
      Math.max(T[0] - Math.min(S.inner, Math.max(R[0] - l, 0)), S.a + 0.02),
      T[1] * 0.62 + own[1] * 0.38,
      T[2] * 0.62 + own[2] * 0.38,
    ];
    out[i] = [0, 1, 2].map((k) => own[k] * (1 - thin) + line[k] * thin) as Lab;
  }

  // Outer line: the island's own rule, from the colour that lies inside it.
  for (let i = 0; i < N; i++) {
    if (!edge[i]) continue;
    const x = i % W,
      y = (i / W) | 0,
      l = L[i];
    const T = tone(material(L, usable, x, y) ?? material(L, inside, x, y) ?? [l[0] + 0.12, l[1], l[2]]);
    const [left, up, right, down] = [at(on, x - 1, y), at(on, x, y - 1), at(on, x + 1, y), at(on, x, y + 1)];
    const lit = (!left || !up) && right && down,
      shaded = (!right || !down) && left && up;
    const base = S.a + S.b * Math.max(T[0] - 0.3, 0) + (lit ? S.lit : 0) - (shaded ? S.shade : 0);
    const lo = Math.min(base, Math.max(T[0] - 0.03, S.a)),
      own = out[i];
    out[i] = [l[0] < 0.5 ? lo : Math.min(own[0], lo + 0.12), T[1] * 0.62 + own[1] * 0.25, T[2] * 0.62 + own[2] * 0.25];
  }

  // Eyes: the darkest pixel of a small dark spot with skin or fur round it, in the upper part, stays dark.
  const seen = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (!dark[i] || seen[i] || ((i / W) | 0) > top + (bottom + 1 - top) * 0.56) continue;
    const stack = [i],
      spot: number[] = [];
    seen[i] = 1;
    while (stack.length) {
      const p = stack.pop()!,
        x = p % W,
        y = (p / W) | 0;
      spot.push(p);
      for (const [a, b] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const q = (y + b) * W + x + a;
        if (at(dark, x + a, y + b) && !seen[q]) {
          seen[q] = 1;
          stack.push(q);
        }
      }
    }
    if (spot.length > 7) continue;
    const r = spot.map((p) => under[p]).sort((a, b) => a - b),
      half = r.length >> 1;
    if ((r.length % 2 ? r[half] : (r[half - 1] + r[half]) / 2) <= 0.5) continue; // a dark strand in dark hair
    const low = Math.min(...spot.map((p) => L[p][0])),
      darkest = spot.filter((p) => L[p][0] < low + 0.02);
    const k = darkest[darkest.length >> 1];
    out[k] = [S.eye, L[k][1] * 0.7, L[k][2] * 0.7];
  }

  for (let i = 0; i < N; i++) {
    if (!on[i]) continue;
    const q = out[i].map((v) => Math.round(v * 1e4)) as Lab;
    const key = (q[0] * 8192 + q[1] + 4096) * 8192 + q[2] + 4096;
    let c = ends.get(key);
    if (!c) ends.set(key, (c = rgbOf(snap([q[0] / 1e4, q[1] / 1e4, q[2] / 1e4]))));
    px[i * 4] = c[0];
    px[i * 4 + 1] = c[1];
    px[i * 4 + 2] = c[2];
  }
}

/** Changes the cells (RGBA, 32x48 each) in place. */
export function toneCells(cells: Uint8Array[]): void {
  const labs = new Map<number, Lab>(),
    ends = new Map<number, [number, number, number]>();
  for (const px of cells) toneCell(px, labs, ends);
}
