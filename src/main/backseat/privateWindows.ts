/**
 * T742 r3 (261220): where the OS is drawing a private notification on the
 * shared display, read from the OS window list, so the capture worker can
 * cover it before a look is built (shared/privateCover.ts). No model call.
 *
 * Why this and not a model: two rounds of model-side privacy (prompt rules, a
 * pixel popup watch with a Haiku "privacy glance", fixed corner covers) each
 * cut the read-aloud rate but each cost game-text talk and a third more per
 * minute. The OS already knows which pixels are a notification: they are a
 * separate window, owned by a known system process.
 *
 * Scope (behind the platform check):
 *   macOS, whole-screen shares only. Notification Center's banners and
 *     alerts (and its panel, when the player opens it) are windows of
 *     com.apple.notificationcenterui. The bundled sei-mac-input helper (the
 *     backseat act helper, already shipped and signed) lists on-screen windows
 *     with owner pid, layer and bounds, and maps a pid to its bundle id.
 *     Window shares need nothing: a window capture holds that window's own
 *     pixels only, so a banner over it is not in the picture.
 *   Windows: not here. Toasts are their own windows too, but nothing shipped
 *     can list them (the seilink addon enumerates only the desktop host); it
 *     needs a small native export. See the T742 r3 design note.
 *   In-game overlays (Steam, Discord, in-game whispers) draw INTO the game's
 *     own frame, so no OS window list can see them. Out of reach here.
 *
 * Everything degrades to "no covers": a missing helper, an unknown display id
 * or a failed poll leaves the share exactly as it was before this module.
 */

import type { AppInfo, DisplayInfo, Rect, WindowInfo } from '../computerUse/types';
import { clampRect, COVER_KEEP_MS, type CoverRect, type CoverSpan } from '../../shared/privateCover';

/** Bundle ids whose on-screen windows are private by nature. */
export const PRIVATE_BUNDLES: ReadonlySet<string> = new Set(['com.apple.notificationcenterui']);
/** Owner names for the same, used only when the bundle lookup failed. The
 *  window list reports the process name, which is not localized for this one
 *  on the versions we know of; the bundle id is the primary key. */
const PRIVATE_OWNER_FALLBACK = /^notification ?center$/i;

/** How often the window list is read while a whole-screen share runs. A read
 *  is one CGWindowListCopyWindowInfo in the helper (a few ms). */
export const POLL_MS = 300;
/** Displays are re-read this often (a resolution change, a display moved). */
const DISPLAY_REFRESH_POLLS = 30;
/** A "fresh" read asked for by a look waits at most this long. */
export const FRESH_WAIT_MS = 200;
/** Points of padding around a window, for its shadow and rounded corners. */
export const COVER_PAD_PT = 6;
/** A private window bigger than this share of the display is not covered:
 *  it is not a banner (a full-screen system surface, or a bad bounds read),
 *  and covering it would blind the whole look. Logged instead. */
export const COVER_MAX_AREA = 0.45;
/** Smaller than this (points, either side) is not a readable window. */
const COVER_MIN_SIDE_PT = 16;

export type BundleOf = (w: WindowInfo) => string | null | undefined;

/** The display a `screen:<CGDirectDisplayID>:0` source shows, or null. */
export function displayIdOf(sourceId: string): number | null {
  const m = /^screen:(\d+):/.exec(sourceId);
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isFinite(id) && id > 0 ? id : null;
}

/** Is this window a private one (owner check only)? */
export function isPrivateOwner(w: WindowInfo, bundleOf: BundleOf): boolean {
  const b = bundleOf(w);
  if (b) return PRIVATE_BUNDLES.has(b);
  return !!w.owner && PRIVATE_OWNER_FALLBACK.test(w.owner);
}

/**
 * The private windows on `display` right now, as padded rectangles in
 * fractions of the display. Pure: the window list and the bundle map are
 * handed in.
 *
 * Rules: the owner is private; the window is on screen, visible (alpha), and
 * above the normal window level (layer > 0: banners float; desktop widgets,
 * which Notification Center also owns, sit below level 0 and are left alone);
 * it overlaps the display; it is neither a sliver nor most of the display.
 */
export function privateRects(
  windows: readonly WindowInfo[],
  display: DisplayInfo,
  bundleOf: BundleOf,
): { id: number; rect: CoverRect }[] {
  const d = display.bounds;
  if (!(d.w > 0 && d.h > 0)) return [];
  const out: { id: number; rect: CoverRect }[] = [];
  for (const w of windows) {
    if (!w.onScreen || w.alpha <= 0.05 || w.layer <= 0) continue;
    if (!isPrivateOwner(w, bundleOf)) continue;
    const b = w.bounds;
    if (b.w < COVER_MIN_SIDE_PT || b.h < COVER_MIN_SIDE_PT) continue;
    const ix = Math.max(0, Math.min(b.x + b.w, d.x + d.w) - Math.max(b.x, d.x));
    const iy = Math.max(0, Math.min(b.y + b.h, d.y + d.h) - Math.max(b.y, d.y));
    if (ix <= 0 || iy <= 0) continue;
    if ((ix * iy) / (d.w * d.h) > COVER_MAX_AREA) continue;
    const rect = clampRect(normalize(pad(b, COVER_PAD_PT), d));
    if (rect) out.push({ id: w.id, rect });
  }
  return out;
}

function pad(r: Rect, p: number): Rect {
  return { x: r.x - p, y: r.y - p, w: r.w + 2 * p, h: r.h + 2 * p };
}

function normalize(r: Rect, d: Rect): CoverRect {
  return {
    x0: (r.x - d.x) / d.w,
    y0: (r.y - d.y) / d.h,
    x1: (r.x + r.w - d.x) / d.w,
    y1: (r.y + r.h - d.y) / d.h,
  };
}

function union(a: CoverRect, b: CoverRect): CoverRect {
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

function area(r: CoverRect): number {
  return Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0);
}

/**
 * Turns successive window-list reads into cover spans. A window keeps one
 * span for as long as it stays up, and the span's rect is the UNION of every
 * bounds seen for it (a banner slides in, and an alert grows on hover), so a
 * frame from between two reads is covered wherever the window was. A union
 * that grows past COVER_MAX_AREA closes and starts over at the new bounds.
 */
export class CoverTracker {
  private open = new Map<number, CoverSpan>();
  private closed: CoverSpan[] = [];
  /** Spans ever opened, and the ms they were up (closed ones only). */
  opened = 0;
  coveredMs = 0;

  update(at: number, seen: readonly { id: number; rect: CoverRect }[]): { opened: number; closed: number } {
    let opened = 0;
    let closed = 0;
    const now = new Set<number>();
    for (const { id, rect } of seen) {
      now.add(id);
      const s = this.open.get(id);
      if (!s) {
        this.open.set(id, { rect, from: at, to: null });
        this.opened++;
        opened++;
        continue;
      }
      const u = union(s.rect, rect);
      if (area(u) > COVER_MAX_AREA) {
        this.close(s, at);
        closed++;
        this.open.set(id, { rect, from: at, to: null });
        this.opened++;
        opened++;
      } else {
        s.rect = u;
      }
    }
    for (const [id, s] of this.open) {
      if (now.has(id)) continue;
      this.open.delete(id);
      this.close(s, at);
      closed++;
    }
    this.closed = this.closed.filter((s) => s.to !== null && at - s.to <= COVER_KEEP_MS);
    return { opened, closed };
  }

  private close(s: CoverSpan, at: number): void {
    s.to = at;
    this.coveredMs += Math.max(0, at - s.from);
    this.closed.push(s);
  }

  /** Every span that can still touch a frame in the ring, copied. */
  spans(): CoverSpan[] {
    return [...this.closed, ...this.open.values()].map((s) => ({ rect: { ...s.rect }, from: s.from, to: s.to }));
  }

  get openCount(): number {
    return this.open.size;
  }
}

/** What the watch reads from. The mac-input helper satisfies it; tests fake it. */
export interface WindowListSource {
  windows(): Promise<WindowInfo[]>;
  displays(): Promise<DisplayInfo[]>;
  app(pid: number): Promise<AppInfo | null>;
  dispose(): void;
}

export type WatchState = 'on' | 'no_display' | 'failing';

/**
 * Polls the window list for one display while a share runs. Every read goes
 * through `read()`, which also serves a look's fresh read: a read already in
 * flight is shared, never doubled.
 */
export class PrivateWindowWatch {
  readonly tracker = new CoverTracker();
  state: WatchState = 'on';
  polls = 0;
  failures = 0;
  private display: DisplayInfo | null = null;
  private bundles = new Map<number, string | null>();
  private inflight: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(
    private src: WindowListSource,
    readonly displayId: number,
    private opts: { pollMs?: number; now?: () => number; log?: (m: string) => void } = {},
  ) {}

  private now(): number {
    return (this.opts.now ?? Date.now)();
  }

  start(): void {
    this.schedule(0);
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.read().finally(() => this.schedule(this.opts.pollMs ?? POLL_MS));
    }, ms);
  }

  /** One read of the window list (shared with any read in flight). */
  read(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (!this.inflight) {
      this.inflight = this.readOnce().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  private async readOnce(): Promise<void> {
    try {
      if (!this.display || this.polls % DISPLAY_REFRESH_POLLS === 0) {
        const ds = await this.src.displays();
        this.display = ds.find((d) => d.id === this.displayId) ?? null;
        if (!this.display) {
          if (this.state !== 'no_display') this.opts.log?.(`private covers: display ${this.displayId} not in the display list`);
          this.state = 'no_display';
          this.polls++;
          return;
        }
      }
      const windows = await this.src.windows();
      const at = this.now();
      await this.learnBundles(windows);
      const seen = privateRects(windows, this.display, (w) => this.bundles.get(w.pid));
      const { opened, closed } = this.tracker.update(at, seen);
      if (opened || closed) {
        this.opts.log?.(`private covers: ${this.tracker.openCount} up (+${opened} -${closed})`);
      }
      this.polls++;
      this.failures = 0;
      this.state = 'on';
    } catch (err) {
      this.polls++;
      this.failures++;
      if (this.failures === 3) this.opts.log?.(`private covers: window list failing (${(err as Error)?.message})`);
      if (this.failures >= 3) this.state = 'failing';
    }
  }

  /** Bundle ids for the pids of floating windows not seen before. */
  private async learnBundles(windows: readonly WindowInfo[]): Promise<void> {
    const pids = new Set<number>();
    for (const w of windows) {
      if (w.layer > 0 && w.onScreen && !this.bundles.has(w.pid)) pids.add(w.pid);
    }
    for (const pid of pids) {
      try {
        const a = await this.src.app(pid);
        this.bundles.set(pid, a?.bundleId ?? null);
      } catch {
        this.bundles.set(pid, null);
      }
    }
  }

  /** A fresh read, bounded, then the spans. Used right before a look. */
  async fresh(waitMs = FRESH_WAIT_MS): Promise<CoverSpan[]> {
    let t: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.read(), new Promise<void>((r) => (t = setTimeout(r, waitMs)))]);
    if (t) clearTimeout(t);
    return this.tracker.spans();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.tracker.update(this.now(), []);
    try {
      this.src.dispose();
    } catch {
      /* already gone */
    }
  }
}

// ── The one watch main runs (one share at a time) ─────────────────────────

let watch: PrivateWindowWatch | null = null;
let watchSource: string | null = null;
let starting: Promise<PrivateWindowWatch | null> | null = null;
/** Sources this session could not watch (no helper, helper failed to start). */
let unavailable: { sourceId: string; why: string } | null = null;
/** The summary of the last watch stopped, until the session end takes it
 *  (the renderer's capture stop can land before main's session end). */
let lastStats: Record<string, string | number> | null = null;

/** Opens the bundled helper. Replaced in tests. */
export type OpenSource = () => Promise<WindowListSource | null>;

const openMacHelper: OpenSource = async () => {
  const { app } = await import('electron');
  const { helperAvailable, helperPath, MacInputHelper } = await import('../computerUse/inputHelper');
  const bin = helperPath(app.isPackaged, process.resourcesPath, app.getAppPath());
  if (!helperAvailable(bin)) return null;
  return await MacInputHelper.start(bin, { log: (m) => console.log(`[sei] backseat: ${m}`) });
};

/**
 * The cover spans for a share, after a fresh read. Starts the watch on the
 * first call for a source (the capture controller calls it once at share
 * start, then before every look). Null when this share gets no covers: not
 * macOS, a window share, or the helper is not there; the renderer then stops
 * asking.
 */
export async function privateCoverSpans(
  sourceId: string,
  opts: { platform?: string; open?: OpenSource; log?: (m: string) => void } = {},
): Promise<CoverSpan[] | null> {
  const platform = opts.platform ?? process.platform;
  if (platform !== 'darwin') return null;
  const displayId = displayIdOf(sourceId);
  if (displayId === null) return null;
  if (unavailable?.sourceId === sourceId) return null;
  if (watch && watchSource === sourceId) return await watch.fresh();
  if (starting && watchSource === sourceId) {
    const w = await starting;
    return w ? await w.fresh() : null;
  }
  stopPrivateWatch();
  lastStats = null;
  watchSource = sourceId;
  const log = opts.log ?? ((m: string) => console.log(`[sei] backseat: ${m}`));
  const open = opts.open ?? openMacHelper;
  const p = (async (): Promise<PrivateWindowWatch | null> => {
    let src: WindowListSource | null = null;
    try {
      src = await open();
    } catch (err) {
      unavailable = { sourceId, why: 'helper_failed' };
      log(`private covers off: helper did not start (${(err as Error)?.message})`);
      return null;
    }
    if (!src) {
      unavailable = { sourceId, why: 'no_helper' };
      log('private covers off: mac-input helper missing');
      return null;
    }
    // The share may have ended (or moved on) while the helper started.
    if (watchSource !== sourceId) {
      src.dispose();
      return null;
    }
    const w = new PrivateWindowWatch(src, displayId, { log });
    watch = w;
    w.start();
    return w;
  })();
  starting = p;
  const w = await p;
  if (starting === p) starting = null;
  return w ? await w.fresh() : null;
}

/** Shape-only summary for backseat_ended. */
function statsOf(): Record<string, string | number> | null {
  if (watch) {
    return {
      private_cover: watch.state,
      private_cover_spans: watch.tracker.opened,
      private_cover_ms: watch.tracker.coveredMs,
    };
  }
  if (unavailable) return { private_cover: unavailable.why };
  return null;
}

/** Stop the watch (and its helper). Returns the summary of what it did, for
 *  backseat_ended; null when no watch ran. */
export function stopPrivateWatch(): Record<string, string | number> | null {
  watch?.stop();
  const stats = statsOf();
  if (stats) lastStats = stats;
  watch = null;
  watchSource = null;
  starting = null;
  unavailable = null;
  return stats;
}

/** For the session end: stop whatever runs and hand over its summary once. */
export function takePrivateCoverStats(): Record<string, string | number> | null {
  stopPrivateWatch();
  const s = lastStats;
  lastStats = null;
  return s;
}
