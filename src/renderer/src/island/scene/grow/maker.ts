/** Asks the worker for houses and things (T845). It starts with the first wish, so a town where nothing has grown yet never has one. */
import { assetUrl } from '../assets';
import type { Cloud } from '../cloud';
import type { Vec3 } from '../math';
import type { HouseView, PartView } from './dress';
import { modelOf } from './make';
import type { Asked, Job, Made } from './worker';

export interface Ready { cloud: Cloud; lamps: Vec3[] }

export class Maker {
  private worker: Worker | null = null;
  private n = 0;
  private readonly open = new Map<number, { ok: (r: Ready) => void; no: (e: Error) => void }>();

  house(model: string, house: HouseView): Promise<Ready> { return this.ask({ model, url: url(model), house }); }
  thing(thing: PartView): Promise<Ready> { const model = modelOf(thing.part); return this.ask({ model, url: model && url(model), thing }); }

  private ask(job: Job): Promise<Ready> {
    const w = (this.worker ??= this.start()), n = ++this.n;
    return new Promise((ok, no) => { this.open.set(n, { ok, no }); w.postMessage({ ...job, n } satisfies Asked); });
  }
  private start(): Worker {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<Made>) => {
      const { n, cloud, lamps, error } = e.data, q = this.open.get(n);
      this.open.delete(n);
      if (cloud) q?.ok({ cloud, lamps: lamps ?? [] }); else q?.no(new Error(error));
    };
    w.onerror = (e) => { this.stop(new Error(e.message || 'island: the worker stopped')); };
    return w;
  }
  stop(why = new Error('gone')): void {
    this.worker?.terminate();
    this.worker = null;
    for (const q of this.open.values()) q.no(why);
    this.open.clear();
  }
}
const url = (model: string): string => new URL(assetUrl(`models/${model}.bin`), location.href).href;
