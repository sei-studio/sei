/**
 * Backseat capture worker — the ring buffer, the local signals, and the
 * image-grid compositor. Runs off the main thread because the capture loop must
 * survive the player being in a fullscreen game with Sei behind it: a worker is
 * never rAF-throttled, and MediaStreamTrackProcessor's readable is
 * transferable, so the frames come straight here.
 *
 * ── Why this does not hold 900 frames ────────────────────────────────────
 *
 * At 30-60 fps, BUFFER_MS of retained 720p video is several hundred raw frames —
 * several GB, or 60 JPEG encodes a second, and neither is survivable on a
 * machine that is also running a game.
 *
 * It does not have to be. The grid only ever reads six moments out of the
 * buffer, and GRID_OFFSETS_S says in advance roughly where they land, so the
 * ring only needs to be fine enough to resolve the tightest gap in that table
 * (187 ms). SAMPLE_INTERVAL_MS = 100 ms clears it with room to spare: one
 * cell-sized JPEG every tenth of a second, ~90 of them (~3 MB) covering
 * BUFFER_MS, at 10 encodes/second rather than 60.
 *
 * The full-rate video is kept only when the player turned Clip That on
 * (261123): MediaRecorder in the controller keeps it for clip export, the
 * only thing that needs every frame. Off (the default), no recorder runs.
 *
 * 260801: this used to keep ONE frame per one-second bucket, chosen by running
 * argmax over audio gain. That made the cell spacing depend on where the loud
 * moments fell — consecutive cells 40 ms to 1.9 s apart, under a prompt that
 * claimed "about a second apart" — which is why the companion could never read
 * a sequence off the grid. Uniform sampling plus a fixed offset table replaces
 * it, and the selection rule no longer depends on audio at all (which also
 * retires the video-only special case it used to need).
 *
 * Frames are still examined at capture rate for two signals, both cheap enough
 * to run on every single frame: the audio gain, and a 32x18 thumbnail whose
 * frame-to-frame distance is the colour-jolt trigger.
 *
 * 260804: that thumbnail now has a second job. It is retained with each ring
 * sample, and the compositor uses it to drop cells that show the same picture
 * as the cell before them, so a still screen produces a one-cell grid rather
 * than six copies of itself. See composite() and GRID_DUPLICATE_DELTA.
 */

import {
  BUFFER_MS,
  CELL_W,
  CELL_H,
  GRID_W,
  GRID_H,
  GRID_OFFSETS_S,
  gridLayout,
  PREV_GRID_SCALE,
  SAMPLE_INTERVAL_MS,
  JOLT_COLOR_FLOOR,
  JOLT_COLOR_MAD,
  JOLT_GAIN_DB,
  JOLT_REFRACTORY_MS,
  SCENE_THUMB_INTERVAL_MS,
} from '../../../../shared/backseatIpc';
import {
  baselineGain,
  colorDelta,
  colorThreshold,
  createJoltState,
  decideJolt,
  pushGain,
  pushThumb,
  THUMB_H,
  THUMB_W,
} from './signals';
import { pickGridSamples, splitGridForNow } from './gridPick';
import { BASE_AREA, contentRect, FULL_RECT, nowSize, type NowRect } from './nowFrame';
import { MASK_FILL } from './notificationMask';
import {
  createPopupWatch,
  detectPopups,
  planPopups,
  popupCropRect,
  popupInZone,
  popupWatchReady,
  pushPopupFrame,
  resetPopupWatch,
  POPUP_DETECT_INTERVAL_MS,
  POPUP_HOLD_AT_LOOK_MS,
  type PopupBox,
  type PopupPlan,
} from './popupWatch';
import {
  createHudState,
  decideHud,
  HUD_BLOCK_COLS,
  HUD_BLOCK_ROWS,
  HUD_FINE_H,
  HUD_FINE_W,
  HUD_THUMB_H,
  HUD_THUMB_W,
  markHudRoutine,
  resetHudState,
  toGrey,
} from './hudSignal';

/** How often a thumbnail is retained for the colour comparison. At capture
 *  rate that would be 60 a second to answer a question about one second ago. */
const THUMB_INTERVAL_MS = 100;
/** Retained-frame JPEG quality. The model reads shapes and banners off these,
 *  not fine text, so this is well above what it needs. */
const CELL_QUALITY = 0.72;
const GRID_QUALITY = 0.82;

interface Sample {
  /** Capture time of the frame this was encoded from. */
  at: number;
  jpeg: Blob;
  /** The 32x18 thumbnail of the same frame, kept so the compositor can tell
   *  whether two cells are the same picture without decoding their JPEGs. It is
   *  a copy: the live thumbnail buffer is overwritten on the next frame. */
  thumb: Uint8ClampedArray;
}

// ── Worker state ──────────────────────────────────────────────────────────

let cellCanvas: OffscreenCanvas | null = null;
let cellCtx: OffscreenCanvasRenderingContext2D | null = null;
/** Separate surface for the JPEG encode. It has to be separate: convertToBlob
 *  is async, and the frame loop keeps drawing into cellCanvas while it is
 *  pending, so encoding through the live canvas would sometimes write a LATER
 *  frame into the sample. The copy into it is synchronous, which is what pins
 *  the sample to the moment it claims. */
let encodeCanvas: OffscreenCanvas | null = null;
let encodeCtx: OffscreenCanvasRenderingContext2D | null = null;
let thumbCanvas: OffscreenCanvas | null = null;
let thumbCtx: OffscreenCanvasRenderingContext2D | null = null;
/** 261213: the HUD arm's own, finer thumbnail (hudSignal.ts). */
let hudCanvas: OffscreenCanvas | null = null;
let hudCtx: OffscreenCanvasRenderingContext2D | null = null;
/** 261213d: the fine arm's frame (hudSignal.ts), read back grey; the banner
 *  watch's detail frame is made from it (fineToDetail). */
let fineCanvas: OffscreenCanvas | null = null;
let fineCtx: OffscreenCanvasRenderingContext2D | null = null;
/**
 * 261213e (QA5 should-fix 6): the ONE draw from the source frame. Every
 * drawImage of a VideoFrame pays for the frame's conversion (about 15-20 ms
 * at 1280x720 with no GPU, whatever the target size), and the frame was
 * drawn up to five times per analysed frame (thumb, HUD, fine, cell, now):
 * the worker fell to 13-15 fps on the QA box against dev's 21-23. Now the
 * frame is drawn once into this canvas, at about BASE_AREA pixels in the
 * source's own aspect, and the thumb, HUD, fine, cell and "right now" images
 * are all drawn from it, canvas to canvas.
 */
let baseCanvas: OffscreenCanvas | null = null;
/** 261220 (T742b): the whole-screen notification corner, as fractions of the
 *  frame (notificationMask.ts), for this share. Since r2 it is not covered on
 *  every frame: a new box the popup watch finds there is covered in her own
 *  looks' pictures (composite), so corner HUD stays readable. */
let notifMask: NowRect | null = null;
/** 261220 (T742 r2): the popup watch (popupWatch.ts), its newest fine frame,
 *  and the crops of the boxes it found, cut from the source frame at its own
 *  resolution on the frame after a box is found (the frame it was found on is
 *  already closed by then; the box has held still, so it is the same). */
const popups = createPopupWatch();
let lastFine: Uint8Array | null = null;
let cropQueue: PopupBox[] = [];
const popupCrops = new Map<number, string>();
const POPUP_CROP_QUALITY = 0.85;
/** How long a look waits for a crop cut on the next frame. */
const POPUP_CROP_WAIT_MS = 250;
let baseCtx: OffscreenCanvasRenderingContext2D | null = null;
/** When the frame in baseCanvas was captured. */
let baseAt = 0;
/** 261213d (nowFrame.ts): the "right now" image, cut from baseCanvas only
 *  when a look asks for it (261213e; it used to be drawn ten times a second
 *  from the source to be used a few times a minute). */
let nowCanvas: OffscreenCanvas | null = null;
let nowCtx: OffscreenCanvasRenderingContext2D | null = null;
let nowRect: NowRect = FULL_RECT;
const NOW_QUALITY = 0.8;
/** How far the now image may sit from the grid's newest cell. The base
 *  canvas holds the newest analysed frame, at most a frame or two past the
 *  newest sample, or exactly it on a stalled source. */
const NOW_MAX_SKEW_MS = 500;
let gridCanvas: OffscreenCanvas | null = null;
let gridCtx: OffscreenCanvasRenderingContext2D | null = null;
/** Half-size copy of the finished grid, kept by main and sent back with the
 *  next tick as the companion's memory of what it last looked at. */
let smallCanvas: OffscreenCanvas | null = null;
let smallCtx: OffscreenCanvasRenderingContext2D | null = null;

/** Samples, oldest first, spanning at most BUFFER_MS. */
const ring: Sample[] = [];
/** When the last sample was taken, so the 10 Hz cadence is independent of the
 *  capture rate (which varies with what the shared window is doing). */
let lastSampleAt = 0;
/** One encode in flight at a time. At 10 Hz with a ~2 ms encode this never
 *  actually skips; it exists so a stalled encode drops samples instead of
 *  queueing them and pushing them out of order. */
let encoding = false;

/** Latest audio loudness, posted from the main thread (dBFS, -100..0). It
 *  arrives on its own cadence, so it is held here and sampled per frame. */
let currentGain = -100;
/** Rolling state for both local signals. The arithmetic lives in signals.ts so
 *  the offline sim can run exactly this code over recorded footage. */
const jolt = createJoltState();
/** 261213: the HUD arm (a banner, toast or alert appearing in one region). */
const hud = createHudState();
let lastHudAt = 0;
/** 261213: the sample that was live when the player began talking or typing,
 *  kept past the ring so a long sentence's grid can still open on it. */
let pinned: Sample | null = null;
/** 261215 (QA8): the sample live when a banner was held behind her answer
 *  (answerHold.ts), so the one look after the answer can still open on it.
 *  Answers run 10 to 15 s, longer than the ring. */
let momentPinned: Sample | null = null;

let running = false;
/** Frames analysed vs samples encoded, surfaced for diagnostics and the
 *  backseat_perf event (cumulative; the controller takes differences). */
let framesSeen = 0;
let encodes = 0;
/** 261123: frames closed on arrival because the stream runs faster than the
 *  analysis rate (Clip That at 60/120 fps), and samples skipped because the
 *  previous JPEG encode had not finished (the "falling behind" signal). */
let framesSkipped = 0;
let sampleBusy = 0;

/**
 * 261123: the worker analyses at most ANALYSIS_FPS frames a second (the
 * controller sends it), whatever the stream delivers. A frame inside the gap
 * is closed untouched. The 0.85 lets a 30 fps stream's jitter through whole
 * while a 60 fps stream keeps every other frame and a 120 fps one every
 * fourth. Nothing downstream needs more: sampling is 10 Hz and both jolt arms
 * are time-based (signals.test: "a 10 Hz sim and a 60 fps app agree").
 */
let minFrameGapMs = 0;
let lastAnalysedAt = 0;
/** A sample is due within this much of SAMPLE_INTERVAL_MS. Without it a 30 fps
 *  stream (frames ~33 ms apart) lands its 10 Hz sample on the frame AFTER the
 *  100 ms mark about half the time, and the ring thins to ~7.5 Hz. */
const SAMPLE_SLACK_MS = 10;

/**
 * Periodic signal report (260728), so "is the jolt arm alive" is answerable
 * from the dev console instead of by faith: the controller logs each one, and
 * the overlay's console is forwarded to the terminal in dev. Numbers only —
 * the controller owns the wording.
 */
const STATS_INTERVAL_MS = 10_000;
let lastStatsAt = 0;
/** 261010: last thumbnail handed to the renderer for the staleness gate. */
let lastSceneThumbAt = 0;
let statsFramesSeen = 0;
let statsEncodes = 0;
/**
 * 261213d (QA4 should-fix 8): source stalls. A window capture on Windows only
 * delivers a frame when the window repaints, and a game that minimized or
 * lost its swap chain stops delivering at all; the ring then holds the last
 * frame and every grid is of a moment that has passed ("it only looks at the
 * old frame"). A gap of SOURCE_STALL_MS or more between source frames counts
 * as a stall. Cumulative, read by backseat_perf; also counts the source
 * changing size, which is when a window capturer can crop.
 */
const SOURCE_STALL_MS = 1_000;
let lastSourceFrameAt = 0;
let sourceStalls = 0;
let sourceStallMaxMs = 0;
let sourceResizes = 0;
let lastSourceW = 0;
let lastSourceH = 0;

// ── Setup ─────────────────────────────────────────────────────────────────

function ensureCanvases(): void {
  if (cellCanvas) return;
  cellCanvas = new OffscreenCanvas(CELL_W, CELL_H);
  cellCtx = cellCanvas.getContext('2d', { alpha: false });
  encodeCanvas = new OffscreenCanvas(CELL_W, CELL_H);
  encodeCtx = encodeCanvas.getContext('2d', { alpha: false });
  thumbCanvas = new OffscreenCanvas(THUMB_W, THUMB_H);
  thumbCtx = thumbCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
  hudCanvas = new OffscreenCanvas(HUD_THUMB_W, HUD_THUMB_H);
  hudCtx = hudCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
  // 261213d: an area-averaged downscale. The default filter samples a few
  // source pixels per output pixel, so 20 px text at 1080p aliased into
  // noise that differs frame to frame and the HUD arms never saw it hold.
  hudCtx!.imageSmoothingQuality = 'high';
  fineCanvas = new OffscreenCanvas(HUD_FINE_W, HUD_FINE_H);
  fineCtx = fineCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
  fineCtx!.imageSmoothingQuality = 'high';
  // Allocated at the LARGEST layout and resized down per composite: the grid is
  // variable-size now (duplicates are dropped), and reallocating a canvas per
  // tick would churn GPU memory for nothing.
  gridCanvas = new OffscreenCanvas(GRID_W, GRID_H);
  gridCtx = gridCanvas.getContext('2d', { alpha: false });
  smallCanvas = new OffscreenCanvas(GRID_W * PREV_GRID_SCALE, GRID_H * PREV_GRID_SCALE);
  smallCtx = smallCanvas.getContext('2d', { alpha: false });
}

/**
 * Draw a source into a cell, preserving aspect ratio with letterbox/pillarbox
 * bars rather than stretching. The cell is 602x336 (1.79:1) and a 16:9 source
 * is 1.78:1, so on a normal game window the bars are about two pixels — but
 * the player can share ANY window, including a portrait one, and a stretched
 * frame is a frame the model reads wrong.
 */
function drawFitted(
  ctx: OffscreenCanvasRenderingContext2D,
  src: CanvasImageSource,
  srcW: number,
  srcH: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
): void {
  ctx.fillStyle = '#000';
  ctx.fillRect(dx, dy, dw, dh);
  if (!srcW || !srcH) return;
  const scale = Math.min(dw / srcW, dh / srcH);
  const w = srcW * scale;
  const h = srcH * scale;
  ctx.drawImage(src, dx + (dw - w) / 2, dy + (dh - h) / 2, w, h);
}

/** The thresholds the app runs at. signals.ts takes them as an argument so the
 *  offline sim can sweep them without touching shipped constants. */
const JOLT_THRESHOLDS = {
  gainDb: JOLT_GAIN_DB,
  colorMad: JOLT_COLOR_MAD,
  colorFloor: JOLT_COLOR_FLOOR,
  refractoryMs: JOLT_REFRACTORY_MS,
};

// ── Sampling ──────────────────────────────────────────────────────────────

/**
 * Freeze the current frame into the ring. The copy onto the encode surface is
 * synchronous, so the JPEG is of the frame that was live at `at` even though
 * the encode itself finishes later and the frame loop has moved on.
 */
function sample(at: number, thumb: Uint8ClampedArray): void {
  encoding = true;
  try {
    encodeCtx!.drawImage(cellCanvas!, 0, 0);
  } catch {
    encoding = false;
    return;
  }
  // Copied here, synchronously with the pixel copy above, so the thumbnail and
  // the JPEG are of the same instant. getImageData hands back a live view that
  // the next frame overwrites.
  const thumbCopy = new Uint8ClampedArray(thumb);
  void encodeCanvas!
    .convertToBlob({ type: 'image/jpeg', quality: CELL_QUALITY })
    .then((jpeg) => {
      ring.push({ at, jpeg, thumb: thumbCopy });
      while (ring.length && at - ring[0].at > BUFFER_MS) ring.shift();
      encodes++;
    })
    // A dropped sample costs at most one grid cell, never the session.
    .catch(() => {})
    .finally(() => {
      encoding = false;
    });
}

/** Draw the source frame once into the base canvas (its aspect, about
 *  BASE_AREA pixels). Returns false when the frame could not be drawn. */
function drawBase(frame: VideoFrame, srcW: number, srcH: number, at: number): boolean {
  const size = nowSize(srcW, srcH, BASE_AREA);
  if (!size.w || !size.h) return false;
  if (!baseCanvas) {
    baseCanvas = new OffscreenCanvas(size.w, size.h);
    baseCtx = baseCanvas.getContext('2d', { alpha: false });
    if (baseCtx) baseCtx.imageSmoothingQuality = 'high';
  } else if (baseCanvas.width !== size.w || baseCanvas.height !== size.h) {
    // Resizing resets the context state.
    baseCanvas.width = size.w;
    baseCanvas.height = size.h;
    if (baseCtx) baseCtx.imageSmoothingQuality = 'high';
  }
  if (!baseCtx) return false;
  baseCtx.drawImage(frame, 0, 0, size.w, size.h);
  baseAt = at;
  return true;
}

/** Cut the "right now" image from the base canvas (inside its bars), at
 *  the base's own scale: it is already NOW-sized, so this is a copy. */
function cutNow(): boolean {
  if (!baseCanvas || !baseAt) return false;
  const bw = baseCanvas.width;
  const bh = baseCanvas.height;
  const sx = Math.round(nowRect.x0 * bw);
  const sy = Math.round(nowRect.y0 * bh);
  const sw = Math.max(1, Math.round(nowRect.x1 * bw) - sx);
  const sh = Math.max(1, Math.round(nowRect.y1 * bh) - sy);
  if (!nowCanvas) {
    nowCanvas = new OffscreenCanvas(sw, sh);
    nowCtx = nowCanvas.getContext('2d', { alpha: false });
  } else if (nowCanvas.width !== sw || nowCanvas.height !== sh) {
    nowCanvas.width = sw;
    nowCanvas.height = sh;
  }
  try {
    nowCtx?.drawImage(baseCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    return !!nowCtx;
  } catch {
    return false;
  }
}

async function onFrame(frame: VideoFrame): Promise<void> {
  const now = Date.now();
  if (lastSourceFrameAt && now - lastSourceFrameAt >= SOURCE_STALL_MS) {
    sourceStalls++;
    sourceStallMaxMs = Math.max(sourceStallMaxMs, now - lastSourceFrameAt);
  }
  lastSourceFrameAt = now;
  if (frame.displayWidth !== lastSourceW || frame.displayHeight !== lastSourceH) {
    if (lastSourceW) sourceResizes++;
    lastSourceW = frame.displayWidth;
    lastSourceH = frame.displayHeight;
  }
  if (minFrameGapMs && lastAnalysedAt && now - lastAnalysedAt < minFrameGapMs) {
    frame.close();
    framesSkipped++;
    return;
  }
  lastAnalysedAt = now;
  const srcW = frame.displayWidth;
  const srcH = frame.displayHeight;
  // Uniform 10 Hz, independent of the capture rate. 261123: decided BEFORE
  // drawing, because the cell-sized copy is only ever read by sample(); it used
  // to be drawn on every frame (60 a second) to be used on ten.
  const sampleDue = now - lastSampleAt >= SAMPLE_INTERVAL_MS - SAMPLE_SLACK_MS;
  if (sampleDue) {
    lastSampleAt = now;
    if (encoding) sampleBusy++;
  }
  const drawCell = sampleDue && !encoding;
  let hudDue = false;
  try {
    // 261213e: the only draw from the frame (see baseCanvas).
    if (!drawBase(frame, srcW, srcH, now)) return;
    // 261220 (T742 r2): a new box's crop, from the source at full size.
    if (cropQueue.length) takeCrops(frame, srcW, srcH);
  } finally {
    // A VideoFrame holds a hardware buffer; not closing it stalls the whole
    // pipeline within a few dozen frames. Closed as soon as it is copied.
    frame.close();
  }
  const base = baseCanvas!;
  if (drawCell) drawFitted(cellCtx!, base, base.width, base.height, 0, 0, CELL_W, CELL_H);
  thumbCtx!.drawImage(base, 0, 0, THUMB_W, THUMB_H);
  hudDue = now - lastHudAt >= THUMB_INTERVAL_MS;
  if (hudDue) {
    hudCtx!.drawImage(base, 0, 0, HUD_THUMB_W, HUD_THUMB_H);
    fineCtx!.drawImage(base, 0, 0, HUD_FINE_W, HUD_FINE_H);
  }
  framesSeen++;

  const thumb = thumbCtx!.getImageData(0, 0, THUMB_W, THUMB_H).data;
  pushGain(jolt, now, currentGain);
  const lastThumbAt = jolt.thumbTrace.length
    ? jolt.thumbTrace[jolt.thumbTrace.length - 1][0]
    : 0;
  if (now - lastThumbAt >= THUMB_INTERVAL_MS) pushThumb(jolt, now, thumb);
  if (hudDue) {
    lastHudAt = now;
    // Copied: getImageData's buffer is reused and the trace keeps ~2 s of these.
    const hudThumb = new Uint8ClampedArray(hudCtx!.getImageData(0, 0, HUD_THUMB_W, HUD_THUMB_H).data);
    const fine = toGrey(fineCtx!.getImageData(0, 0, HUD_FINE_W, HUD_FINE_H).data);
    // The fine frame is the whole source stretched, so its bars are the source's.
    nowRect = contentRect(fine, HUD_FINE_W, HUD_FINE_H);
    // 261220 (T742 r2): the popup watch reads the same frame.
    pushPopupFrame(popups, now, fine);
    lastFine = fine;
    if (now - popups.lastDetectAt >= POPUP_DETECT_INTERVAL_MS) queueCrops(detectPopups(popups, now, fine));
    let hit = decideHud(hud, now, hudThumb, undefined, fine);
    // 261220 (T742 r2): a HUD fire on a new box in the notification corner of
    // a whole-screen share is a notification; it is covered in the looks, so
    // it wakes none (as it did not while the corner was always covered).
    if (hit && notifMask && hudBlockInZone(hit.block, notifMask)) {
      queueCrops(detectPopups(popups, now, fine, POPUP_HOLD_AT_LOOK_MS));
      if (popups.boxes.some((b) => b.goneAt === null && popupInZone(b.rect, notifMask))) hit = null;
    }
    if (hit) {
      self.postMessage({
        type: 'jolt',
        reason: 'hud',
        at: now,
        gainDb: round1(currentGain),
        baseDb: round1(baselineGain(jolt)),
        colorDelta: null,
        colorThr: null,
        hudScore: round3n(hit.score),
        hudBar: round3n(hit.bar),
        hudBlock: hit.block,
        ...(hit.retrigger ? { hudRetrigger: true } : {}),
        ...(hit.big ? { hudBig: true } : {}),
        ...(hit.fine ? { hudFine: true } : {}),
      });
    }
  }

  // sample() returns immediately; the encode finishes on a microtask so the
  // frame loop is never stalled by it. One encode in flight at a time: a
  // stalled encode drops samples instead of queueing them out of order.
  if (drawCell) sample(now, thumb);
  // 261010: a 2.3 KB thumbnail twice a second, so the renderer can tell at
  // playback time how far the screen has moved from a line's frame without a
  // round trip (the audio queue's check is synchronous).
  if (now - lastSceneThumbAt >= SCENE_THUMB_INTERVAL_MS) {
    lastSceneThumbAt = now;
    const copy = new Uint8ClampedArray(thumb);
    self.postMessage({ type: 'thumb', at: now, thumb: copy }, { transfer: [copy.buffer] });
  }

  const fired = decideJolt(jolt, now, thumb, JOLT_THRESHOLDS);
  if (fired) {
    self.postMessage({
      type: 'jolt',
      reason: fired,
      at: now,
      gainDb: round1(currentGain),
      baseDb: round1(baselineGain(jolt)),
      colorDelta: round3n(colorDelta(jolt, now, thumb)),
      colorThr: round3n(colorThreshold(jolt, JOLT_THRESHOLDS)),
    });
  }

  if (now - lastStatsAt >= STATS_INTERVAL_MS) {
    const span = now - lastStatsAt;
    self.postMessage({
      type: 'stats',
      // null on the first report: there is no previous window to rate against.
      fps: lastStatsAt ? Math.round(((framesSeen - statsFramesSeen) * 1000) / span) : null,
      // Should sit at ~10/s. Below that means the encode is not keeping up and
      // the grid's recent cells are landing off their offsets.
      eps: lastStatsAt ? Math.round(((encodes - statsEncodes) * 1000) / span) : null,
      gainDb: round1(currentGain),
      baseDb: round1(baselineGain(jolt)),
      colorDelta: round3n(colorDelta(jolt, now, thumb)),
      // The bar the colour arm has to clear right now. It moves with the
      // screen, so a log line reporting the delta alone says nothing.
      colorThr: round3n(colorThreshold(jolt, JOLT_THRESHOLDS)),
      samples: ring.length,
      // 261123: cumulative counters for the backseat_perf event.
      totals: { analysed: framesSeen, skipped: framesSkipped, encodes, sampleBusy, sourceStalls, sourceStallMaxMs, sourceResizes },
    });
    lastStatsAt = now;
    statsFramesSeen = framesSeen;
    statsEncodes = encodes;
  }
}

/** A coarse HUD block's centre lies inside `zone`. */
function hudBlockInZone(block: number, zone: NowRect): boolean {
  const c = block % HUD_BLOCK_COLS;
  const r = Math.floor(block / HUD_BLOCK_COLS);
  return popupInZone(
    { x0: c / HUD_BLOCK_COLS, y0: r / HUD_BLOCK_ROWS, x1: (c + 1) / HUD_BLOCK_COLS, y1: (r + 1) / HUD_BLOCK_ROWS },
    zone,
  );
}

/** Boxes the glance will be asked about get a crop (central ones and ones in
 *  the covered corner never are). */
function queueCrops(found: PopupBox[]): void {
  for (const b of found) if (!b.central && !popupInZone(b.rect, notifMask)) cropQueue.push(b);
}

/** Cut the queued crops from the source frame (sync copy), encode them later. */
function takeCrops(frame: VideoFrame, srcW: number, srcH: number): void {
  const queue = cropQueue;
  cropQueue = [];
  for (const b of queue) {
    try {
      const r = popupCropRect(b.rect, srcW, srcH);
      const c = new OffscreenCanvas(r.w, r.h);
      const ctx = c.getContext('2d', { alpha: false });
      if (!ctx) continue;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(frame, r.sx, r.sy, r.sw, r.sh, 0, 0, r.w, r.h);
      void c
        .convertToBlob({ type: 'image/jpeg', quality: POPUP_CROP_QUALITY })
        .then(async (blob) => {
          popupCrops.set(b.id, `data:image/jpeg;base64,${await b64(blob)}`);
          // Only the crops of boxes still remembered are kept.
          for (const id of popupCrops.keys()) if (!popups.boxes.some((x) => x.id === id)) popupCrops.delete(id);
        })
        .catch(() => {});
    } catch {
      /* no crop: the look falls back to the base canvas */
    }
  }
}

/** A box's crop from the base canvas (smaller), when the full-size one is not there. */
async function cropFromBase(b: PopupBox): Promise<string | null> {
  if (!baseCanvas) return null;
  try {
    const r = popupCropRect(b.rect, baseCanvas.width, baseCanvas.height);
    const c = new OffscreenCanvas(r.w, r.h);
    c.getContext('2d', { alpha: false })!.drawImage(baseCanvas, r.sx, r.sy, r.sw, r.sh, 0, 0, r.w, r.h);
    return `data:image/jpeg;base64,${await b64(await c.convertToBlob({ type: 'image/jpeg', quality: POPUP_CROP_QUALITY }))}`;
  } catch {
    return null;
  }
}

/** Grey boxes over the covered rects that were on screen at `at`, inside the
 *  fitted picture (dx, dy, dw, dh) of a frame. */
function drawCovers(
  ctx: OffscreenCanvasRenderingContext2D,
  plan: PopupPlan | null,
  at: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  view: NowRect = FULL_RECT,
): boolean {
  if (!plan?.cover.length) return false;
  let drew = false;
  const vw = view.x1 - view.x0;
  const vh = view.y1 - view.y0;
  for (const c of plan.cover) {
    if (at < c.from || (c.to !== null && at > c.to)) continue;
    const x0 = Math.max(0, (c.rect.x0 - view.x0) / vw);
    const y0 = Math.max(0, (c.rect.y0 - view.y0) / vh);
    const x1 = Math.min(1, (c.rect.x1 - view.x0) / vw);
    const y1 = Math.min(1, (c.rect.y1 - view.y0) / vh);
    if (x1 <= x0 || y1 <= y0) continue;
    ctx.fillStyle = MASK_FILL;
    ctx.fillRect(
      Math.floor(dx + x0 * dw),
      Math.floor(dy + y0 * dh),
      Math.ceil((x1 - x0) * dw) + 1,
      Math.ceil((y1 - y0) * dh) + 1,
    );
    drew = true;
  }
  return drew;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round3n(n: number | null): number | null {
  return n === null ? null : Math.round(n * 1000) / 1000;
}

// ── Grid compositing ──────────────────────────────────────────────────────

/**
 * Build the grid: the cells pickGridSamples chose (gridPick.ts: one per
 * GRID_OFFSETS_S entry, near-duplicate runs collapsed to their NEWEST frame,
 * the oldest cell pulled back to `anchorAt` for a player's long sentence),
 * oldest in the top-left, filled row-first — the arrangement IG-VLM (arXiv
 * 2403.18406) found best, and the one the prompt describes to the model.
 *
 * `ages` is what was ACTUALLY drawn, in seconds before capturedAt, oldest
 * first, one entry per cell. It goes to the model, because a variable-size
 * grid cannot be described once in the cached contract. capturedAt is the
 * newest drawn frame, which since 261213 is also the newest frame there is.
 */
async function composite(
  anchorAt: number | null,
  notBefore: number | null = null,
  wantNow = false,
  moment = false,
  withPopups = false,
): Promise<{
  dataUrl: string;
  smallUrl: string;
  nowUrl?: string;
  capturedAt: number;
  ages: number[];
  dropped: number;
  popupWatch?: 'ready' | 'warming';
  popups?: Array<{ id: number; crop: string }>;
  covered?: boolean;
} | null> {
  if (!ring.length) return null;
  const now = Date.now();

  // 261215 (QA8): a follow-up look opens on the held moment's frame.
  const all =
    moment && momentPinned
      ? pickGridSamples(ring, now, { anchorAt: momentPinned.at, pinned: momentPinned, notBefore })
      : pickGridSamples(ring, now, { anchorAt, pinned, notBefore });
  // Every offset missed: the ring holds only samples older than the whole
  // table, so there is no honest grid to build.
  if (!all.length) return null;
  // 261213f (round 6, cost): with a now image, the grid stops a little
  // before it (splitGridForNow).
  const { grid: picked, now: splitNow } = splitGridForNow(all, wantNow);
  const split = splitNow !== null;
  const nowSample = all[all.length - 1];

  // 261220 (T742 r2): her own looks. The boxes the popup watch found on any
  // of the pictures: new ones in the notification corner of a whole-screen
  // share are covered, the rest go to the privacy glance as crops.
  let plan: PopupPlan | null = null;
  const ready = popupWatchReady(popups, now);
  if (withPopups && lastFine) {
    queueCrops(detectPopups(popups, now, lastFine, POPUP_HOLD_AT_LOOK_MS));
    plan = planPopups(popups, all[0].at, notifMask);
  }
  let covered = false;
  const bw = baseCanvas?.width ?? CELL_W;
  const bh = baseCanvas?.height ?? CELL_H;
  const fit = Math.min(CELL_W / bw, CELL_H / bh);
  const fw = bw * fit;
  const fh = bh * fit;

  const { cols, w, h } = gridLayout(picked.length);
  gridCanvas!.width = w;
  gridCanvas!.height = h;
  gridCtx!.fillStyle = '#000';
  gridCtx!.fillRect(0, 0, w, h);

  for (let i = 0; i < picked.length; i++) {
    let bmp: ImageBitmap | null = null;
    try {
      bmp = await createImageBitmap(picked[i].jpeg);
      const col = i % cols;
      const row = Math.floor(i / cols);
      gridCtx!.drawImage(bmp, col * CELL_W, row * CELL_H, CELL_W, CELL_H);
      if (drawCovers(gridCtx!, plan, picked[i].at, col * CELL_W + (CELL_W - fw) / 2, row * CELL_H + (CELL_H - fh) / 2, fw, fh))
        covered = true;
    } catch {
      /* leave the cell black */
    } finally {
      bmp?.close();
    }
  }

  // With a split grid the now image is the newest moment and the tick's.
  const newestAt = nowSample.at;
  smallCanvas!.width = Math.round(w * PREV_GRID_SCALE);
  smallCanvas!.height = Math.round(h * PREV_GRID_SCALE);
  smallCtx!.drawImage(gridCanvas!, 0, 0, smallCanvas!.width, smallCanvas!.height);
  // 261213d: the now image from the big copy when it is of the same moment
  // (convertToBlob snapshots the canvas when called), else the cell itself.
  // 261213e: cut from the base canvas now, only for a look that sends it.
  const nowFresh = split && baseAt && Math.abs(baseAt - newestAt) <= NOW_MAX_SKEW_MS && cutNow();
  if (nowFresh && drawCovers(nowCtx!, plan, newestAt, 0, 0, nowCanvas!.width, nowCanvas!.height, nowRect)) covered = true;
  // The now image is the cell itself: covered on a copy when it needs it.
  let coveredCell: Blob | null = null;
  if (split && !nowFresh && plan?.cover.length) coveredCell = await coverCell(nowSample.jpeg, plan, newestAt, fw, fh);
  if (coveredCell) covered = true;
  const [blob, small, bigNow] = await Promise.all([
    gridCanvas!.convertToBlob({ type: 'image/jpeg', quality: GRID_QUALITY }),
    smallCanvas!.convertToBlob({ type: 'image/jpeg', quality: GRID_QUALITY }),
    nowFresh ? nowCanvas!.convertToBlob({ type: 'image/jpeg', quality: NOW_QUALITY }).catch(() => null) : null,
  ]);
  const nowBlob = split ? (bigNow ?? coveredCell ?? nowSample.jpeg) : null;
  // The crops of the boxes to ask about; one not cut yet is waited for
  // briefly (it is cut on the next source frame), then cut from the base.
  const asks: Array<{ id: number; crop: string }> = [];
  if (plan?.ask.length) {
    const until = Date.now() + POPUP_CROP_WAIT_MS;
    while (plan.ask.some((b) => !popupCrops.has(b.id)) && Date.now() < until) await sleep(30);
    // The newest few (the tick allows eight; a look rarely has more than one).
    for (const b of plan.ask.slice(-4)) {
      const crop = popupCrops.get(b.id) ?? (b.goneAt === null ? await cropFromBase(b) : null);
      if (crop) asks.push({ id: b.id, crop });
    }
  }
  return {
    dataUrl: `data:image/jpeg;base64,${await b64(blob)}`,
    smallUrl: `data:image/jpeg;base64,${await b64(small)}`,
    // 261213: the newest frame on its own, shown as a separate "right now"
    // image after the grid (261213d: bigger, and on event and opening looks).
    ...(nowBlob ? { nowUrl: `data:image/jpeg;base64,${await b64(nowBlob)}` } : {}),
    capturedAt: newestAt,
    ages: picked.map((s) => Math.round(newestAt - s.at) / 1000),
    dropped: Math.max(0, GRID_OFFSETS_S.length - all.length),
    ...(withPopups ? { popupWatch: ready ? ('ready' as const) : ('warming' as const) } : {}),
    ...(asks.length ? { popups: asks } : {}),
    ...(covered ? { covered } : {}),
  };
}

/** A cell JPEG with the covers drawn on it, or null when none applied. */
async function coverCell(jpeg: Blob, plan: PopupPlan, at: number, fw: number, fh: number): Promise<Blob | null> {
  let bmp: ImageBitmap | null = null;
  try {
    bmp = await createImageBitmap(jpeg);
    const c = new OffscreenCanvas(CELL_W, CELL_H);
    const ctx = c.getContext('2d', { alpha: false })!;
    ctx.drawImage(bmp, 0, 0, CELL_W, CELL_H);
    if (!drawCovers(ctx, plan, at, (CELL_W - fw) / 2, (CELL_H - fh) / 2, fw, fh)) return null;
    return await c.convertToBlob({ type: 'image/jpeg', quality: CELL_QUALITY });
  } catch {
    return null;
  } finally {
    bmp?.close();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function b64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  // Chunked: String.fromCharCode(...buf) blows the argument limit on a grid.
  const CH = 0x8000;
  for (let i = 0; i < buf.length; i += CH) bin += String.fromCharCode(...buf.subarray(i, i + CH));
  return btoa(bin);
}

// ── Message plumbing ──────────────────────────────────────────────────────

async function consume(readable: ReadableStream<VideoFrame>): Promise<void> {
  const reader = readable.getReader();
  running = true;
  while (running) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    if (!running) {
      value.close();
      break;
    }
    try {
      await onFrame(value);
    } catch {
      // Never let one bad frame kill the loop; the frame is already closed.
    }
  }
  try {
    reader.releaseLock();
  } catch {
    /* already released */
  }
}

self.onmessage = async (e: MessageEvent): Promise<void> => {
  const msg = e.data as
    | { type: 'start'; readable: ReadableStream<VideoFrame>; analysisFps?: number; mask?: NowRect }
    | { type: 'gain'; db: number }
    | {
        type: 'composite';
        requestId: string;
        anchorAt?: number | null;
        notBefore?: number | null;
        wantNow?: boolean;
        moment?: boolean;
        popups?: boolean;
      }
    | { type: 'pin' }
    | { type: 'pin-moment' }
    | { type: 'unpin' }
    | { type: 'hud-routine'; blocks: number[] }
    | { type: 'stop' };

  if (msg.type === 'start') {
    ensureCanvases();
    minFrameGapMs = msg.analysisFps && msg.analysisFps > 0 ? (1000 / msg.analysisFps) * 0.85 : 0;
    notifMask = msg.mask ?? null;
    void consume(msg.readable);
    return;
  }
  if (msg.type === 'gain') {
    currentGain = msg.db;
    return;
  }
  if (msg.type === 'composite') {
    let out: Awaited<ReturnType<typeof composite>> = null;
    try {
      out = await composite(
        msg.anchorAt ?? null,
        msg.notBefore ?? null,
        msg.wantNow === true,
        msg.moment === true,
        msg.popups === true,
      );
    } catch {
      out = null;
    }
    self.postMessage({ type: 'grid', requestId: msg.requestId, grid: out, framesSeen });
    return;
  }
  if (msg.type === 'pin') {
    pinned = ring.length ? ring[ring.length - 1] : null;
    return;
  }
  if (msg.type === 'unpin') {
    pinned = null;
    return;
  }
  // Replaced by the next held moment; kept through a follow-up's retries.
  if (msg.type === 'pin-moment') {
    momentPinned = ring.length ? ring[ring.length - 1] : null;
    return;
  }
  // 261213c: a HUD look at these regions found nothing worth saying.
  if (msg.type === 'hud-routine') {
    const now = Date.now();
    for (const b of msg.blocks) markHudRoutine(hud, b, now);
    return;
  }
  if (msg.type === 'stop') {
    running = false;
    pinned = null;
    momentPinned = null;
    resetHudState(hud);
    encodeCanvas = null;
    encodeCtx = null;
    smallCanvas = null;
    smallCtx = null;
    nowCanvas = null;
    nowCtx = null;
    baseCanvas = null;
    baseCtx = null;
    baseAt = 0;
    nowRect = FULL_RECT;
    notifMask = null;
    resetPopupWatch(popups);
    lastFine = null;
    cropQueue = [];
    popupCrops.clear();
    ring.length = 0;
    jolt.gainTrace.length = 0;
    jolt.thumbTrace.length = 0;
    jolt.colorTrace.length = 0;
  }
};

export {};
