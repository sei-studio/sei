/** The work of frost.ts, in the worker or, where there is none, in the window. */
import { lieOf, snowOn, winterPalette, winterSky, type Part } from './winter';

export type Job = { what: 'palette'; d: Uint8Array } | { what: 'sky'; d: Uint8Array; night: boolean } | { what: 'snow'; part: Part; model: string };
export type Asked = Job & { n: number };
export type Cold = Uint8Array | Part;

export const cold = (j: Job): Cold => (j.what === 'palette' ? winterPalette(j.d) : j.what === 'sky' ? winterSky(j.d, j.night) : snowOn(j.part, lieOf(j.model)));

// In the window this file only lends its function.
if (typeof document === 'undefined' && typeof self !== 'undefined' && 'postMessage' in self) {
  const post = self as unknown as { postMessage(m: { n: number; made: Cold | null }, move?: Transferable[]): void };
  self.onmessage = (e: MessageEvent<Asked>): void => {
    const { n } = e.data;
    try {
      const made = cold(e.data);
      post.postMessage({ n, made }, (made instanceof Uint8Array ? [made] : [made.P, made.N, made.C, made.V]).map((a) => a.buffer as ArrayBuffer));
    } catch {
      post.postMessage({ n, made: null });
    }
  };
}
