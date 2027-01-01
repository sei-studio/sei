/**
 * The 2D context for a canvas that feeds a three.js CanvasTexture.
 *
 * Kept in normal memory (`willReadFrequently`), never on the GPU: after a GPU
 * reset (driver update, sleep, crash) three.js uploads every texture again from
 * its source, and a GPU-backed canvas has lost its picture by then. The boards
 * came back with a black table and a black board (261227).
 */
export function textureContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return canvas.getContext('2d', { willReadFrequently: true });
}
