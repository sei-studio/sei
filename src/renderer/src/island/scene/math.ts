/** Small shared maths. Colours are OKLab everywhere; textures hold them packed in bytes (L 0..1, a and b -.25...25). */

/** cubes per tile */
export const R = 34;
/** height of one picture row, in tiles */
export const ROW = 1 / 29.3939;

export const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);

const LIN = new Float32Array(256).map((_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** sRGB bytes to OKLab */
export function lab(r8: number, g8: number, b8: number): [number, number, number] {
  const r = LIN[r8], g = LIN[g8], b = LIN[b8];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export type Vec3 = [number, number, number];

/** Puts a spot on the pixel grid of the first view. */
export function snap(x: number, y: number, z: number): Vec3 {
  z = Math.round(z / ROW) * ROW;
  const a = Math.round((x - y) * 12) / 12, b = Math.round((x + y) * 12) / 12;
  return [(a + b) / 2, (b - a) / 2, z];
}

/** Stands a building h picture rows up without moving it in the first view. */
export function lift(x: number, y: number, z: number, h = 5): Vec3 {
  [x, y, z] = snap(x, y, z);
  return [x + h / 24, y + h / 24, z + h * ROW];
}
