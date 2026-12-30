/** Activities on the dev page, for scripts: one of them as it looks at a given moment, and a town full of them. */
import { ACTS, actById, isDrawn, playOf, stepAt, WAY_SECONDS, type TownChoice, type TownPlay } from '../../../../../shared/townActs';
import { rosterOf } from '../../../../../shared/town';
import type { Stats } from '../scene';
import type { IslandScene, Person } from '../index';

/** Which moment shows it: the longest step that is no walk, a little after its start. */
function momentOf(p: TownPlay): number {
  const s = p.steps, busy = s.map((q, i) => ({ i, n: (q.pose === 'walk' ? 0 : q.seconds) + (/^(hands|hold|sithold|carry|hop|spin)$/.test(q.pose) ? 40 : 0) })).sort((a, b) => b.n - a.n || a.i - b.i)[0].i;
  return s.slice(0, busy).reduce((n, q) => n + q.seconds + (q.to ? WAY_SECONDS : 0), 0) + (s[busy].to ? WAY_SECONDS : 0) + Math.min(1.5, s[busy].seconds / 2 || 0.5);
}

export function actsFor(scene: IslandScene, stats: Stats): object {
  const crowd = stats.crowd, e = stats.engine;
  const waitFor = async (ids: string[]): Promise<void> => {
    const own = scene as unknown as { figures: Map<string, unknown>; more: Map<string, unknown>; paint(): void };
    const all = (m: Map<string, unknown>): boolean => [...m.values()].every(Boolean);
    for (let round = 0; round < 2; round++) { // the first picture asks for the sheets of their poses
      for (let i = 0; i < 600 && (!all(own.figures) || !all(own.more)); i++) await new Promise((r) => setTimeout(r, 50));
      own.paint();
      if (e.actors.length >= ids.length && all(own.more)) return;
    }
  };
  /** `figures`: one for each who is in it. */
  async function shot(id: string, figures: string[], o: { version?: number; at?: number; w?: number; h?: number; beat?: number } = {}): Promise<{ url: string; what: string }> {
    const a = actById(id)!, n = figures.length, ids = figures.map((_, i) => `c${i}`), roster = rosterOf(ids.map((c, i) => ({ id: c, name: c, created: String(i) })), null);
    const choice = (i: number): TownChoice => ({ act: id, version: o.version ?? 0, from: 0, until: 1e12, with: ids.filter((_, k) => k !== i), role: i, host: 'c0' });
    const people = figures.map((figure, i): Person => ({ id: ids[i], name: ids[i], figure, at: null, own: playOf(choice(i), ids[i], roster)! }));
    const play = people[0].own!, ms = (o.at ?? momentOf(play)) * 1000, paused = scene as unknown as { paused: boolean; sleep(): void; paint(): void };
    scene.setPaused(true);
    crowd.clock = () => ms;
    crowd.set([]);
    scene.setPeople(people);
    crowd.tick(o.beat ?? 0.21);
    await waitFor(ids);
    const w = o.w ?? 104, h = o.h ?? 84, k = e.k, all = [...crowd.all.values()], mid = all.map((q) => e.screen([q.x, q.y, q.z])).reduce((m, q) => [m[0] + q[0] / all.length, m[1] + q[1] / all.length], [0, 0]);
    paused.paint();
    const c = document.createElement('canvas'), g = c.getContext('2d')!, from = document.querySelector('canvas')!;
    c.width = w; c.height = h; g.imageSmoothingEnabled = false;
    g.drawImage(from, Math.round(mid[0] / k - w / 2) * k, Math.round(mid[1] / k - h * 0.7) * k, w * k, h * k, 0, 0, w, h);
    const now = stepAt(play, ms);
    return { url: c.toDataURL(), what: `${a.versions[o.version ?? 0].place} ${play.steps[now.step].pose} n${n}` };
  }
  /** Fifteen who all do something with things, for the speed. */
  async function speed(figures = [...crowd.all.values()].map((w) => w.person.figure)): Promise<void> {
    const ids = figures.map((_, i) => `c${i}`), roster = rosterOf(ids.map((c, i) => ({ id: c, name: c, created: String(i) })), null), t0 = Date.now();
    const list = ['easel', 'picnic', 'knit', 'kite', 'fish_sit', 'water_flowers', 'read_book', 'radio', 'soup_stir', 'photo', 'star_telescope', 'bubbles', 'jigsaw', 'polish', 'handheld'];
    crowd.clock = () => t0 + 20_000;
    scene.setPeople(figures.map((figure, i): Person => ({ id: ids[i], name: ids[i], figure, at: null, own: playOf({ act: list[i % list.length], version: 0, from: t0, until: 1e13, with: [], role: 0 }, ids[i], roster)! })));
    await waitFor(ids);
  }
  return { list: ACTS.filter(isDrawn).map((a) => ({ id: a.id, n: a.n, people: a.people, versions: a.versions, only: a.only, notFor: a.notFor, painted: a.painted, needs: a.needs })), shot, speed };
}
