/**
 * A watchdog for the main process during voice calls (261226, T804).
 *
 * Main's JS thread is also Chromium's browser UI thread. When it blocks,
 * Windows shows "not responding", and nothing in main can record it: timers,
 * the session heartbeat and Electron's own `unresponsive` event all need that
 * thread. So a worker thread watches from outside. Main bumps a counter in
 * shared memory every BEAT_MS; the worker looks at it every TICK_MS and keeps a
 * small file current. The next launch reads the file (readWatchFile) and says
 * whether main had stopped, for how long, or whether the whole machine was
 * starved (the worker itself ran late).
 *
 * How the block is counted: every tick on which the counter did not move adds
 * the time since the last tick, capped at MAX_TICK_CREDIT_MS. Counting ticks
 * instead of comparing clocks keeps a laptop's sleep (both threads stop
 * together, for hours) from reading as an hours-long block.
 *
 * The worker's code is a string run with `eval: true`: it needs no bundle entry
 * and no path inside app.asar. It is plain CommonJS with node builtins only,
 * and is tested as shipped (mainWatchdog.test.ts blocks a real thread).
 * Runs only while a call is open.
 */
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

export const MAIN_WATCH_FILE = 'main-watch.json';

const BEAT_MS = 250;
const TICK_MS = 500;
/** The most one tick can add to a block (see the sleep note above). */
const MAX_TICK_CREDIT_MS = 2_000;
/** Shorter gaps than this are ordinary work, not a stall. */
const STALL_FLOOR_MS = 1_000;

/** What the worker keeps on disk. Times are ms; `at` and `call_at` are epoch. */
export interface MainWatch {
  v: 1;
  session_id: string;
  /** When the watched call began: ties the file to one call. */
  call_at: number;
  /** The worker's last write: the process was alive then. */
  at: number;
  /** How long main had been blocked at that write; 0 = it was running. */
  block_ms: number;
  /** The longest block seen in this call, that one included. */
  max_block_ms: number;
  /** The most the worker's own timer ran late: the machine was starved. */
  late_ms: number;
}

const WORKER_SOURCE = `
const { workerData } = require('node:worker_threads');
const fs = require('node:fs');
const { file, sessionId, callAt, shared, tickMs, creditMs, floorMs } = workerData;
const cell = new Int32Array(shared);
const started = Date.now();
let lastBeat = Atomics.load(cell, 0);
let lastTick = started;
let lastWrite = 0;
let block = 0;
let maxBlock = 0;
let late = 0;
function write(now) {
  lastWrite = now;
  const shown = block >= floorMs ? Math.round(block) : 0;
  const body = JSON.stringify({ v: 1, session_id: sessionId, call_at: callAt, at: now,
    block_ms: shown, max_block_ms: Math.round(maxBlock), late_ms: Math.round(late) });
  const tmp = file + '.tmp';
  try {
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, file);
  } catch {
    try { fs.writeFileSync(file, body); } catch {}
  }
}
const timer = setInterval(() => {
  if (Atomics.load(cell, 1) === 1) { clearInterval(timer); return; }
  const now = Date.now();
  const gap = Math.max(0, now - lastTick);
  lastTick = now;
  late = Math.max(late, gap - tickMs);
  const beat = Atomics.load(cell, 0);
  const wasBlocked = block >= floorMs;
  if (beat === lastBeat) {
    block += Math.min(gap, creditMs);
    if (block >= floorMs) maxBlock = Math.max(maxBlock, block);
  } else {
    block = 0;
    lastBeat = beat;
  }
  const isBlocked = block >= floorMs;
  // Every second for the call's first minute and during a stall (the first
  // minute of one), then every 10 s: enough to date the end of the process.
  const every = isBlocked ? (block < 60000 ? 1000 : 10000) : (now - started < 60000 ? 1000 : 10000);
  if (isBlocked !== wasBlocked || now - lastWrite >= every) write(now);
}, tickMs);
write(started);
`;

export interface MainWatchdog {
  stop(): void;
}

/** Start watching. Never throws; a worker that cannot start just leaves no file. */
export function startMainWatchdog(opts: { file: string; sessionId: string; callAt: number }): MainWatchdog {
  const shared = new SharedArrayBuffer(8);
  const cell = new Int32Array(shared);
  try {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      // Inherited loader flags (tests, dev) have nothing to do here.
      execArgv: [],
      workerData: {
        file: opts.file,
        sessionId: opts.sessionId,
        callAt: opts.callAt,
        shared,
        tickMs: TICK_MS,
        creditMs: MAX_TICK_CREDIT_MS,
        floorMs: STALL_FLOOR_MS,
      },
    });
    // Unhandled, a worker's error would surface as main's uncaughtException.
    worker.on('error', (err: unknown) => {
      console.warn(`[sei] main watchdog stopped: ${(err as Error)?.message}`);
    });
    worker.unref();
  } catch (err) {
    console.warn(`[sei] main watchdog did not start: ${(err as Error).message}`);
    return { stop: () => {} };
  }
  const beat = setInterval(() => Atomics.add(cell, 0, 1), BEAT_MS);
  beat.unref?.();
  return {
    // Asked to end, not terminated: it exits by itself within one tick.
    stop() {
      clearInterval(beat);
      Atomics.store(cell, 1, 1);
    },
  };
}

/** The previous launch's watch file, or null when absent, torn or foreign. */
export function readWatchFile(file: string): MainWatch | null {
  try {
    const w = JSON.parse(readFileSync(file, 'utf8')) as Partial<MainWatch> | null;
    if (!w || w.v !== 1 || typeof w.session_id !== 'string') return null;
    const nums = [w.call_at, w.at, w.block_ms, w.max_block_ms, w.late_ms];
    if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
    return w as MainWatch;
  } catch {
    return null;
  }
}
