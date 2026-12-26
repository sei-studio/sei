// Runs only the call-conduct probe (scripts/call-conduct/probe.vitest.ts); the suite never picks it up.
import { defineConfig, mergeConfig } from 'vitest/config';
import base from '../../vitest.config';

// PROBE_HOUR sets the LOCAL hour the companion's clock shows (the "[now: ...]"
// note and the message stamps) by picking a whole-hour zone. Read once by the
// forked worker at start, so one run has one hour.
if (process.env.PROBE_HOUR) {
  let off = Number(process.env.PROBE_HOUR) - new Date().getUTCHours();
  if (off > 14) off -= 24;
  if (off < -12) off += 24;
  process.env.TZ = `Etc/GMT${off > 0 ? '-' : '+'}${Math.abs(off)}`; // Etc signs are reversed
}

export default mergeConfig(base, defineConfig({
  test: { include: [process.env.PROBE_SURFACE === 'ingame' ? 'scripts/call-conduct/ingame.vitest.ts' : 'scripts/call-conduct/probe.vitest.ts'], exclude: [], pool: 'forks' },
}));
