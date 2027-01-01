/**
 * Snow, the cold colours and the cold sky are worked out beside the window's own thread (T904): for a whole town that is a second or more.
 * Each thing comes back by itself, so the town turns white house by house. The worker starts with the first wish and goes when it is done.
 */
import type { Part } from './winter';
import { cold, type Asked, type Cold, type Job } from './frostWorker';

/** Handing a thing over copies it: after so long the rest waits for the next turn, ms. */
const HAND_MS = 8;
/** A worker without work is let go after this long, ms. */
const REST_MS = 3000;

export class Frost {
  private worker: Worker | null = null;
  /** Workers do not run here: one thing at a time in the window instead. */
  private here = typeof Worker === 'undefined';
  private n = 0;
  private gone = false;
  private rest: ReturnType<typeof setTimeout> | undefined;
  private readonly open = new Map<number, { job: Job; ok: (r: Cold) => void; sent?: boolean }>();
  private readonly skies = new Map<boolean, Promise<Uint8Array>>();
  private colours: Promise<Uint8Array> | null = null;

  palette(d: Uint8Array): Promise<Uint8Array> { return (this.colours ??= this.ask({ what: 'palette', d }) as Promise<Uint8Array>); }
  sky(d: Uint8Array, night: boolean): Promise<Uint8Array> {
    let s = this.skies.get(night);
    if (!s) this.skies.set(night, (s = this.ask({ what: 'sky', d, night }) as Promise<Uint8Array>));
    return s;
  }
  snow(part: Part, model: string): Promise<Part> { return this.ask({ what: 'snow', part, model }) as Promise<Part>; }

  /** Never fails; after stop() nothing comes back any more. */
  private ask(job: Job): Promise<Cold> {
    return new Promise((ok) => {
      if (this.gone) return;
      const n = ++this.n;
      this.open.set(n, { job, ok });
      clearTimeout(this.rest);
      if (this.here) this.byHand();
      else this.send();
    });
  }
  private sending = false;
  private send(): void {
    if (this.sending) return;
    this.sending = true;
    setTimeout(() => {
      this.sending = false;
      if (this.here) return;
      const t = performance.now();
      for (const [n, q] of this.open) {
        if (q.sent) continue;
        if (performance.now() - t > HAND_MS) { this.send(); return; }
        q.sent = true;
        try { (this.worker ??= this.start()).postMessage({ ...q.job, n } satisfies Asked); } catch { this.alone(); return; }
      }
    }, 0);
  }
  private start(): Worker {
    const w = new Worker(new URL('./frostWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<{ n: number; made: Cold | null }>) => { if (e.data.made) this.done(e.data.n, e.data.made); else this.alone(); };
    w.onerror = (e) => { e.preventDefault(); this.alone(); };
    return w;
  }
  private done(n: number, r: Cold): void {
    const q = this.open.get(n);
    this.open.delete(n);
    if (!this.open.size) this.rest = setTimeout(() => { this.worker?.terminate(); this.worker = null; }, REST_MS);
    q?.ok(r);
  }
  private alone(): void {
    if (this.here || this.gone) return;
    this.worker?.terminate();
    this.worker = null;
    this.here = true;
    this.byHand();
  }
  private busy = false;
  private byHand(): void {
    if (this.busy) return;
    this.busy = true;
    const step = (): void => {
      const next = this.gone ? undefined : this.open.entries().next().value;
      if (!next) { this.busy = false; return; }
      const [n, { job }] = next;
      try { this.done(n, cold(job)); } catch (err) { this.open.delete(n); console.warn('[sei] no snow on a thing', err); }
      setTimeout(step, 0);
    };
    setTimeout(step, 0);
  }
  stop(): void {
    this.gone = true;
    clearTimeout(this.rest);
    this.worker?.terminate();
    this.worker = null;
    this.open.clear();
  }
}
