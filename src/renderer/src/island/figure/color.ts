import type { RGB } from './types';
// Colour work in OKLCH: ramps with hue-shifted shadows, never plain darkening.
const lin = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4),
  gam = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
export function rgb2lch(r: number, g: number, b: number): RGB {
  r = lin(r / 255);
  g = lin(g / 255);
  b = lin(b / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
    m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
    s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360];
}
export function lch2rgb(L: number, C: number, H: number): RGB {
  L = Math.min(1, Math.max(0, L));
  for (let k = 0; k < 24; k++) {
    const a = C * Math.cos((H * Math.PI) / 180),
      b = C * Math.sin((H * Math.PI) / 180);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3,
      m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3,
      s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const c = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    if (c.every((v) => v > -0.002 && v < 1.002) || C < 0.004) return c.map((v) => Math.round(255 * gam(Math.min(1, Math.max(0, v))))) as RGB;
    C *= 0.93;
  }
  return [0, 0, 0];
}
export const hex2rgb = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
export const rgb2hex = (c: number[]): string => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
const hueTo = (h: number, t: number, f: number, max = 26): number => {
  let d = ((t - h + 540) % 360) - 180;
  d = Math.max(-max, Math.min(max, d * f));
  return (h + d + 360) % 360;
};
// 6 tones: 0 outline, 1 deep, 2 shadow, 3 base, 4 light, 5 shine. kind tunes the contrast.
// shade: the colour the portrait itself uses in that material's shadows (its hue is followed, within reason)
export function ramp(hex: string, kind = 'cloth', shade: string | null = null): RGB[] {
  let [L, C, H] = rgb2lch(...hex2rgb(hex));
  if (C < 0.012) H = 275;
  const cool = 285,
    warm = 85;
  if (kind === 'skin') {
    // shadows go to rose, lights to cream
    L = Math.min(0.93, Math.max(0.4, L));
    C = Math.min(0.11, Math.max(0.03, C));
    return [
      lch2rgb(L * 0.38, 0.065, 22),
      lch2rgb(L - 0.22, C + 0.045, 30),
      lch2rgb(L - 0.1, C + 0.024, 40),
      lch2rgb(L, C, H),
      lch2rgb(L + 0.035, C * 0.8, hueTo(H, warm, 0.2)),
      lch2rgb(L + 0.06, C * 0.5, warm),
    ];
  }
  L = Math.min(0.955, Math.max(0.27, L));
  const light = L > 0.8,
    dark = L < 0.4;
  const s = light ? [0.6, 0.255, 0.12] : dark ? [0.13, 0.1, 0.055] : [0.34, 0.2, 0.095];
  const up = light ? [0.035, 0.06] : dark ? [0.09, 0.2] : [0.075, 0.16];
  const chroma = C + (C < 0.05 ? 0.022 : 0.0);
  let sh = [0.45, 0.28, 0.14].map((f) => hueTo(H, cool, f));
  if (shade) {
    const [, sc, shH] = rgb2lch(...hex2rgb(shade));
    if (sc > 0.025 && C > 0.03)
      sh = [1, 0.85, 0.5].map((f, i) => {
        const h = hueTo(H, shH, f, 30);
        return hueTo(h, cool, [0.22, 0.12, 0.05][i], 12);
      });
  }
  // warm white (white hair, wool, cream paint): shadows stay a warm grey, a full hue shift would turn them pink
  const ww = light && C < 0.032 && H > 20 && H < 130;
  if (ww) sh = [H - 20, H - 12, H - 5];
  const o0 = Math.max(0.17, light ? L - s[0] : Math.min(L - s[0], L * 0.5));
  return [
    lch2rgb(o0, Math.min(0.085, chroma * 0.7 + 0.02), sh[0]),
    lch2rgb(L - s[1], ww ? 0.03 : chroma + (light ? 0.03 : 0.0), sh[1]),
    lch2rgb(L - s[2], ww ? 0.02 : chroma + (light ? 0.012 : 0.008), sh[2]),
    lch2rgb(L, C, H),
    lch2rgb(L + up[0], C * 0.92, hueTo(H, warm, C < 0.05 ? 0 : 0.12, 9)),
    lch2rgb(L + up[1], C * 0.6, hueTo(H, warm, C < 0.05 ? 0 : 0.22, 15)),
  ];
}
