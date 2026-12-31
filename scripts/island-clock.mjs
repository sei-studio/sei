/** The clock of the films of the island (island-clip.mjs, island-final.mjs). It runs in the page, so it uses nothing from here. */

/** Replaces the page's clock, timers and animation frames by ones that move only when told to. */
export function takeClock() {
  const real = { raf: window.requestAnimationFrame.bind(window), D: Date };
  let now = performance.now();
  let day = Date.now() - now;
  let ids = 1e6;
  let queue = new Map();
  const timers = new Map();
  performance.now = () => now;
  window.Date = class extends real.D {
    constructor(...a) { super(...(a.length ? a : [Math.floor(day + now)])); }
    // Whole numbers, as the real one: the app refuses a call that lasted 1833.3 ms, and then it never ends.
    static now() { return Math.floor(day + now); }
  };
  window.requestAnimationFrame = (f) => (queue.set(++ids, f), ids);
  window.cancelAnimationFrame = (id) => void queue.delete(id);
  window.setTimeout = (f, ms = 0, ...a) => (timers.set(++ids, { at: now + (ms || 0), f, a }), ids);
  window.setInterval = (f, ms = 0, ...a) => (timers.set(++ids, { at: now + ms, every: Math.max(1, ms), f, a }), ids);
  window.clearTimeout = window.clearInterval = (id) => void timers.delete(id);
  // Effects written in CSS stand still too and are moved by hand.
  const seen = new WeakSet();
  for (const an of document.getAnimations()) if (Number.isFinite(an.effect?.getComputedTiming().endTime)) { seen.add(an); an.finish(); }
  const css = (ms) => {
    for (const an of document.getAnimations()) {
      if (!seen.has(an)) { seen.add(an); an.pause(); an.currentTime = 0; continue; }
      const end = an.effect?.getComputedTiming().endTime ?? 0;
      const t = Number(an.currentTime ?? 0) + ms;
      if (t >= end) an.finish(); else an.currentTime = t;
    }
  };
  const run = () => {
    for (const [id, t] of [...timers]) {
      if (t.at > now || !timers.has(id)) continue;
      if (t.every) t.at = now + t.every; else timers.delete(id);
      t.f(...t.a);
    }
  };
  // One that starts between two steps (an answer from the app) would run in real time until the next step and
  // show its end for a picture. It is caught before the browser draws it.
  const hold = () => {
    for (const an of document.getAnimations()) if (!seen.has(an)) { seen.add(an); an.pause(); an.currentTime = 0; }
    real.raf(hold);
  };
  hold();
  // The pointer: the picture is taken from the page, which has none.
  const p = document.createElement('div');
  p.innerHTML = '<svg width="30" height="36" viewBox="0 0 20 24"><path d="M2 1.5v17.2l4.4-4 3 6.8 3.3-1.4-3-6.7h6z" fill="#fff" stroke="#16202e" stroke-width="1.5" stroke-linejoin="round"/></svg>';
  Object.assign(p.style, { position: 'fixed', left: 0, top: 0, zIndex: 2147483647, pointerEvents: 'none', transformOrigin: '3px 2px', filter: 'drop-shadow(0 2px 2px rgba(10,20,35,.4))' });
  document.body.append(p);
  window.__film = {
    async step(ms, x, y, down) {
      now += ms;
      p.style.transform = `translate(${x - 3}px,${y - 2}px) scale(${down ? 0.84 : 1})`;
      run();
      const q = queue;
      queue = new Map();
      for (const f of q.values()) f(now);
      await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
      css(ms);
      await new Promise((r) => real.raf(() => real.raf(r)));
    },
    /** The clock on the wall jumps; whoever looks at it from time to time looks now. */
    hour(h) {
      const d = new real.D(day + now);
      d.setHours(h, 10, 0, 0);
      day = d.getTime() - now;
      for (const f of window.__slow) f();
    },
  };
}
