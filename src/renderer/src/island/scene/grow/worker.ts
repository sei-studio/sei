/** Makes houses and things beside the window's own thread (T845): a full house takes up to a few tenths of a second. */
import { cloudOf, type Cloud } from '../cloud';
import type { Vec3 } from '../math';
import { Dresser, type HouseView, type PartView } from './dress';
import { lampsOf, thingOf } from './make';

export type Job = { model: string; url: string; house: HouseView } | { model: string | null; url: string | null; thing: PartView };
export type Asked = Job & { n: number };
export interface Made { n: number; cloud?: Cloud; lamps?: Vec3[]; error?: string }

const files = new Map<string, Promise<Cloud>>();
const dressers = new Map<string, Dresser>();
async function read(url: string): Promise<Cloud> {
  const r = await fetch(url);
  if (!r.ok && r.status !== 0) throw new Error(`island: model ${r.status}`);
  const b = new Uint8Array(await r.arrayBuffer());
  return cloudOf(b[0] !== 31 || b[1] !== 139 ? b : new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()));
}
function file(url: string): Promise<Cloud> {
  let f = files.get(url);
  if (!f) { f = read(url); files.set(url, f); f.catch(() => files.delete(url)); }
  return f;
}
async function make(j: Job): Promise<Pick<Made, 'cloud' | 'lamps'>> {
  const raw = j.url ? await file(j.url) : null;
  if ('thing' in j) { const cloud = thingOf(j.thing, raw); return { cloud, lamps: lampsOf(cloud) }; }
  let d = dressers.get(j.model);
  if (!d) dressers.set(j.model, (d = new Dresser(j.model, raw!)));
  const [cloud, own] = d.split(j.house);
  return { cloud, lamps: lampsOf(own) };
}

const post = self as unknown as { postMessage(m: Made, move?: Transferable[]): void };
self.onmessage = (e: MessageEvent<Asked>): void => {
  const { n } = e.data;
  make(e.data).then(
    (m) => post.postMessage({ n, ...m }, [m.cloud!.P.buffer, m.cloud!.N.buffer, m.cloud!.C.buffer, m.cloud!.V.buffer] as Transferable[]),
    (err: unknown) => post.postMessage({ n, error: err instanceof Error ? err.message : String(err) }),
  );
};
