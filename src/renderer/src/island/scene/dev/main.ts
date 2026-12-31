/**
 * The scene alone, for screenshots and for whoever builds the app round it.
 *   ?view=0..7 first side   ?night   ?bare no buttons or tags   ?empty nobody   ?still reduced motion
 *   ?idle=5 the idle camera at once, with moves of 5 seconds; any touch ends it, and it starts again after a second
 */
import { openScene } from '../scene';
import { actsFor } from './acts';
import { IdleWatch } from '../idle/watch';
import { BUILDING_IDS } from '../layout';
import type { BuildingId, Hit, Person } from '../index';

const q = new URLSearchParams(location.search), $ = <T extends HTMLElement>(s: string): T => document.querySelector<T>(s)!;
const canvas = $<HTMLCanvasElement>('canvas'), out = $('#out'), bar = $('#bar'), panel = $('#panel');
const PEOPLE: Person[] = [
  { id: 'me', name: 'You', figure: 'kai', isPlayer: true, at: 'yourHouse' },
  { id: 'sui', name: 'Sui', figure: 'sui', at: 'house1' },
  { id: 'lyra', name: 'Lyra', figure: 'lyra', speech: 'Over here!' },
  { id: 'pip', name: 'Pip', figure: 'pip', at: 'house3' },
  { id: 'bo', name: 'Bo', figure: 'bo', at: 'guild' },
  { id: 'moss', name: 'Moss', figure: 'moss', at: 'campfire' },
  { id: 'roo', name: 'Roo', figure: 'raccoon', at: 'campfire' },
  { id: 'fin', name: 'Fin', figure: 'fisherman', at: 'house2' },
];
const { scene, stats } = await openScene(canvas, { reducedMotion: q.has('still') });
for (let i = 0; i < Number(q.get('view') ?? 0); i++) scene.turn(1);
if (q.has('winter')) void scene.setWinter(true);
if (q.has('night')) scene.setTime('night');
if (!q.has('empty')) scene.setPeople(PEOPLE);

const log = (t: string): void => { out.textContent = t; };
const say = (h: Hit): string => (h.kind === 'ground' ? `ground ${h.x.toFixed(2)}, ${h.y.toFixed(2)}` : `${h.kind} ${h.id}`);
scene.on('hit', (h) => {
  log(say(h));
  if (h.kind === 'ground') void scene.walk('me', h).then((r) => { if (r === 'arrived') log('arrived'); });
});

let night = q.has('night'), open = false, flat = false;
const go = document.createElement('select');
go.append(...BUILDING_IDS.map((b) => new Option(b)));
const button = (t: string, f: () => void): void => { const b = document.createElement('button'); b.textContent = t; b.onclick = f; bar.append(b); };
button('turn left', () => scene.turn(1));
button('turn right', () => scene.turn(-1));
button('flat or diagonal', () => { flat = !flat; scene.setView(flat ? 'flat' : 'diagonal'); });
let winter = q.has('winter');
button('winter', () => { winter = !winter; void scene.setWinter(winter); });
button('day or night', () => { night = !night; scene.setTime(night ? 'night' : 'day'); });
bar.append(go);
button('walk there', () => void scene.walk('me', go.value as BuildingId).then(log));
button('panel', () => { open = !open; panel.hidden = !open; scene.focus(open ? go.value : null, { shiftX: -0.2 * innerWidth }); });
button('follow me', () => scene.focus('me'));

if (q.has('idle')) {
  const quiet = (b: boolean): void => { for (const el of [bar, tags, out]) el.style.opacity = b ? '0' : ''; };
  const watch = new IdleWatch(window, { after: 1000, start: () => { quiet(true); scene.setIdle({ seconds: Number(q.get('idle')) || undefined, quiet: () => watch.quiet() }); }, stop: () => { quiet(false); scene.setIdle(null); } });
  watch.off(false);
}

const tags = $('#tags'), made = new Map<string, HTMLElement>();
function label(id: string, text: string, speech: boolean): void {
  let t = made.get(id);
  if (!t) { t = document.createElement('div'); t.className = speech ? 'tag say' : 'tag'; t.textContent = text; tags.append(t); made.set(id, t); }
  const p = scene.screenPos(id);
  t.hidden = !p;
  if (p) t.style.transform = `translate(${Math.round(p.x)}px,${Math.round(p.y)}px) translate(-50%,-100%)`;
}
if (q.has('bare')) { bar.hidden = out.hidden = true; }
else (function tick(): void {
  for (const p of PEOPLE) label(p.id, p.speech ?? p.name, !!p.speech);
  for (const b of BUILDING_IDS) label(b, b, false);
  requestAnimationFrame(tick);
})();

/** For scripts: one exact picture. */
function pose(yaw: number, time: number, ghost = 0): void {
  const e = stats.engine;
  e.yaw = yaw; e.time = time; e.fine = 2; e.dirty = true; e.ghost = 0;
  if (ghost) { e.drawStill(); if (e.prepareGhost()) e.ghost = ghost; }
  e.draw();
}
Object.assign(window, { __island: { scene, stats, pose, openScene }, __acts: actsFor(scene, stats) });
document.body.dataset.ready = '1';
