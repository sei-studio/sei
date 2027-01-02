// Runs only the echo bench (scripts/echo-bench/bench.vitest.ts); the suite never picks it up.
import { defineConfig, mergeConfig } from 'vitest/config';
import base from '../../vitest.config';

export default mergeConfig(
  base,
  defineConfig({ test: { include: ['scripts/echo-bench/bench.vitest.ts'], exclude: [], testTimeout: 3_600_000 } }),
);
