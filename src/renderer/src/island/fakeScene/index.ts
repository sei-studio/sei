/**
 * A stand-in for the drawn island (T845): the same interface as
 * island/scene/index.ts, painted with plain rectangles on a 2D canvas, so the
 * app side can be built and tested before the real scene exists. Picked in
 * ../sceneFactory.ts; delete this folder once the real one is in.
 *
 * Like the real scene it refuses to start without WebGL, so the fallback to
 * the classic home can be tried on a machine that has none.
 */
export type BuildingId =
  | 'portal' | 'guild' | 'campfire' | 'tower' | 'terminal' | 'workshop'
  | 'yourHouse' | 'house1' | 'house2' | 'house3' | 'house4';
export type Hit =
  | { kind: 'building'; id: BuildingId }
  | { kind: 'person'; id: string }
  | { kind: 'ground'; x: number; y: number };
export interface Person {
  id: string;
  name: string;
  figure: string;
  isPlayer?: boolean;
  at?: BuildingId;
  speech?: string | null;
}
export interface IslandScene {
  setPeople(p: Person[]): void;
  walk(id: string, to: BuildingId | { x: number; y: number }): Promise<'arrived' | 'replaced'>;
  turn(step: -1 | 1): void;
  setView(v: 'flat' | 'diagonal'): void;
  focus(t: BuildingId | string | null, o?: { shiftX?: number }): void;
  setTime(t: 'day' | 'night'): void;
  setPaused(b: boolean): void;
  screenPos(t: BuildingId | string): { x: number; y: number } | null;
  on(ev: 'hit', f: (h: Hit) => void): () => void;
  dispose(): void;
}

/** Town units: the island is a disc of radius 50 around 0,0. */
const PLACES: Record<BuildingId, { x: number; y: number; w: number; h: number; color: string }> = {
  portal: { x: 0, y: -34, w: 12, h: 15, color: '#8f6bd6' },
  guild: { x: -24, y: -22, w: 14, h: 12, color: '#b5794a' },
  campfire: { x: 0, y: 4, w: 8, h: 6, color: '#e0733a' },
  tower: { x: 30, y: -20, w: 8, h: 19, color: '#9aa7b8' },
  terminal: { x: -36, y: 4, w: 9, h: 11, color: '#4fae8b' },
  workshop: { x: 36, y: 6, w: 12, h: 9, color: '#c0a05a' },
  yourHouse: { x: 0, y: 30, w: 12, h: 11, color: '#d9d2bf' },
  house1: { x: -26, y: 24, w: 10, h: 10, color: '#d98c8c' },
  house2: { x: -14, y: -8, w: 10, h: 10, color: '#8cb4d9' },
  house3: { x: 26, y: 24, w: 10, h: 10, color: '#a6d98c' },
  house4: { x: 16, y: -8, w: 10, h: 10, color: '#d9c78c' },
};
const SPEED = 24; // town units a second
const COLORS = ['#f1f5ff', '#ffd1dc', '#ffe08a', '#b7f0c8', '#c9b8ff', '#ffc49b'];

interface Figure {
  person: Person;
  x: number;
  y: number;
  target: { x: number; y: number } | null;
  done: ((r: 'arrived' | 'replaced') => void) | null;
}

function hasWebGL(): boolean {
  try {
    const probe = document.createElement('canvas');
    return !!(probe.getContext('webgl2') ?? probe.getContext('webgl'));
  } catch {
    return false;
  }
}

export async function createIslandScene(
  canvas: HTMLCanvasElement,
  o: { reducedMotion?: boolean } = {},
): Promise<IslandScene> {
  if (!hasWebGL()) throw new Error('WebGL is missing');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2D canvas');

  const figures = new Map<string, Figure>();
  const listeners = new Set<(h: Hit) => void>();
  let turnStep = 0;
  let flat = false;
  let night = false;
  let paused = false;
  let focused: string | null = null;
  let shiftX = 0;
  let raf = 0;
  let last = 0;

  const scale = (): number => Math.min(canvas.clientWidth / 130, canvas.clientHeight / 88);
  const tilt = (): number => (flat ? 1 : 0.72);

  function posOf(t: string): { x: number; y: number } | null {
    return figures.get(t) ?? PLACES[t as BuildingId] ?? null;
  }
  function centre(): { x: number; y: number } {
    let x = canvas.clientWidth / 2;
    let y = canvas.clientHeight / 2 + 12;
    const f = focused ? posOf(focused) : null;
    if (f) {
      const r = rotate(f.x, f.y);
      // Ease the target toward the middle of what is left beside the panel.
      x -= r.x * scale() * 0.6;
      y -= r.y * scale() * tilt() * 0.6;
    }
    return { x: x + shiftX, y };
  }
  function rotate(x: number, y: number): { x: number; y: number } {
    const a = (turnStep * Math.PI) / 4;
    return { x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) };
  }
  function toScreen(x: number, y: number): { x: number; y: number } {
    const r = rotate(x, y);
    const c = centre();
    return { x: c.x + r.x * scale(), y: c.y + r.y * scale() * tilt() };
  }
  function toTown(px: number, py: number): { x: number; y: number } {
    const c = centre();
    const rx = (px - c.x) / scale();
    const ry = (py - c.y) / (scale() * tilt());
    const a = (-turnStep * Math.PI) / 4;
    return { x: rx * Math.cos(a) - ry * Math.sin(a), y: rx * Math.sin(a) + ry * Math.cos(a) };
  }
  /** In front of a building, or a clamped point on the island. */
  function standAt(to: BuildingId | { x: number; y: number }, id: string): { x: number; y: number } {
    if (typeof to === 'string') {
      const b = PLACES[to];
      // Two people at one place stand side by side.
      const i = [...figures.keys()].indexOf(id);
      return { x: b.x + ((i % 3) - 1) * 4.5, y: b.y + 3 };
    }
    const len = Math.hypot(to.x, to.y);
    const k = len > 48 ? 48 / len : 1;
    return { x: to.x * k, y: to.y * k };
  }
  function figureRect(f: Figure): { x: number; y: number; w: number; h: number } {
    const s = toScreen(f.x, f.y);
    const w = 3.4 * scale();
    const h = 6.4 * scale();
    return { x: s.x - w / 2, y: s.y - h, w, h };
  }
  function buildingRect(id: BuildingId): { x: number; y: number; w: number; h: number } {
    const b = PLACES[id];
    const s = toScreen(b.x, b.y);
    return { x: s.x - (b.w * scale()) / 2, y: s.y - b.h * scale(), w: b.w * scale(), h: b.h * scale() };
  }

  function draw(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const c = ctx as CanvasRenderingContext2D;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = night ? '#142446' : '#8ec5ee';
    c.fillRect(0, 0, w, h);
    const mid = toScreen(0, 0);
    const rx = 53 * scale();
    const ry = rx * tilt();
    c.fillStyle = night ? '#4b3f3a' : '#a07a55';
    c.beginPath();
    c.ellipse(mid.x, mid.y + 5 * scale(), rx, ry, 0, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = night ? '#3a6148' : '#7cb667';
    c.beginPath();
    c.ellipse(mid.x, mid.y, rx, ry, 0, 0, Math.PI * 2);
    c.fill();
    const items: Array<{ y: number; paint: () => void }> = [];
    for (const id of Object.keys(PLACES) as BuildingId[]) {
      const r = buildingRect(id);
      items.push({
        y: r.y + r.h,
        paint: () => {
          c.fillStyle = PLACES[id].color;
          c.fillRect(r.x, r.y, r.w, r.h);
          c.fillStyle = 'rgba(16,31,69,.35)';
          c.fillRect(r.x + r.w * 0.38, r.y + r.h * 0.55, r.w * 0.24, r.h * 0.45);
        },
      });
    }
    let n = 0;
    for (const f of figures.values()) {
      const r = figureRect(f);
      const color = f.person.isPlayer ? '#ffffff' : COLORS[n++ % COLORS.length];
      items.push({
        y: r.y + r.h + 0.5,
        paint: () => {
          c.fillStyle = color;
          c.fillRect(r.x, r.y, r.w, r.h);
          c.fillStyle = '#101f45';
          c.fillRect(r.x, r.y + r.h * 0.42, r.w, r.h * 0.38);
        },
      });
    }
    items.sort((a, b) => a.y - b.y).forEach((i) => i.paint());
  }

  function step(now: number): void {
    raf = 0;
    const dt = Math.min(0.1, last ? (now - last) / 1000 : 0.016);
    last = now;
    let moving = false;
    for (const f of figures.values()) {
      if (!f.target) continue;
      const dx = f.target.x - f.x;
      const dy = f.target.y - f.y;
      const left = Math.hypot(dx, dy);
      const go = o.reducedMotion ? left : SPEED * dt;
      if (left <= go) {
        f.x = f.target.x;
        f.y = f.target.y;
        f.target = null;
        const done = f.done;
        f.done = null;
        done?.('arrived');
      } else {
        f.x += (dx / left) * go;
        f.y += (dy / left) * go;
        moving = true;
      }
    }
    draw();
    if (moving) kick();
    else last = 0;
  }
  function kick(): void {
    if (!raf && !paused) raf = requestAnimationFrame(step);
  }

  function hitAt(px: number, py: number): Hit | null {
    const inside = (r: { x: number; y: number; w: number; h: number }, pad = 0): boolean =>
      px >= r.x - pad && px <= r.x + r.w + pad && py >= r.y - pad && py <= r.y + r.h + pad;
    for (const f of figures.values()) {
      if (!f.person.isPlayer && inside(figureRect(f), 4)) return { kind: 'person', id: f.person.id };
    }
    const front = (Object.keys(PLACES) as BuildingId[])
      .filter((id) => inside(buildingRect(id)))
      .sort((a, b) => buildingRect(b).y + buildingRect(b).h - (buildingRect(a).y + buildingRect(a).h));
    if (front[0]) return { kind: 'building', id: front[0] };
    const p = toTown(px, py);
    return Math.hypot(p.x, p.y) <= 53 ? { kind: 'ground', x: p.x, y: p.y } : null;
  }
  const onClick = (e: MouseEvent): void => {
    const r = canvas.getBoundingClientRect();
    const h = hitAt(e.clientX - r.left, e.clientY - r.top);
    if (h) listeners.forEach((f) => f(h));
  };
  const onMove = (e: MouseEvent): void => {
    const r = canvas.getBoundingClientRect();
    const h = hitAt(e.clientX - r.left, e.clientY - r.top);
    canvas.style.cursor = h && h.kind !== 'ground' ? 'pointer' : 'default';
  };
  canvas.addEventListener('click', onClick);
  canvas.addEventListener('mousemove', onMove);
  const ro = new ResizeObserver(() => kick());
  ro.observe(canvas);

  function walk(id: string, to: BuildingId | { x: number; y: number }): Promise<'arrived' | 'replaced'> {
    const f = figures.get(id);
    if (!f) return Promise.resolve('replaced');
    f.done?.('replaced');
    f.target = standAt(to, id);
    return new Promise((resolve) => {
      f.done = resolve;
      kick();
    });
  }

  draw();
  return {
    setPeople(people) {
      const ids = new Set(people.map((p) => p.id));
      for (const [id, f] of figures) {
        if (ids.has(id)) continue;
        f.done?.('replaced');
        figures.delete(id);
      }
      for (const p of people) {
        const f = figures.get(p.id);
        if (!f) {
          const fresh: Figure = { person: p, x: 0, y: 12, target: null, done: null };
          figures.set(p.id, fresh);
          if (p.at) Object.assign(fresh, standAt(p.at, p.id));
        } else {
          const moved = p.at && p.at !== f.person.at ? p.at : null;
          f.person = p;
          if (moved) void walk(p.id, moved);
        }
      }
      kick();
    },
    walk,
    turn(s) {
      turnStep = (turnStep + s + 8) % 8;
      kick();
    },
    setView(v) {
      flat = v === 'flat';
      kick();
    },
    focus(t, opt) {
      focused = t;
      shiftX = opt?.shiftX ?? 0;
      kick();
    },
    setTime(t) {
      night = t === 'night';
      kick();
    },
    setPaused(b) {
      paused = b;
      if (b && raf) {
        cancelAnimationFrame(raf);
        raf = 0;
        last = 0;
      }
      if (!b) kick();
    },
    screenPos(t) {
      const f = figures.get(t);
      if (f) {
        const r = figureRect(f);
        return { x: r.x + r.w / 2, y: r.y };
      }
      if (!(t in PLACES)) return null;
      const r = buildingRect(t as BuildingId);
      return { x: r.x + r.w / 2, y: r.y };
    },
    on(_ev, f) {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    dispose() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      paused = true;
      ro.disconnect();
      canvas.removeEventListener('click', onClick);
      canvas.removeEventListener('mousemove', onMove);
      listeners.clear();
      for (const f of figures.values()) f.done?.('replaced');
      figures.clear();
    },
  };
}
