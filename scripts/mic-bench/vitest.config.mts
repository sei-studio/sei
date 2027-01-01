// Runs only the mic bench; the suite never picks it up.
import { defineConfig, mergeConfig } from 'vitest/config';
import base from '../../vitest.config';

export default mergeConfig(
  base,
  defineConfig({ test: { include: ['scripts/mic-bench/bench.vitest.ts'], exclude: [], testTimeout: 3_600_000 } }),
);
