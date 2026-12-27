// Runs only the own-key probe (scripts/own-key-picked-probe.vitest.ts); the suite never picks it up.
import { defineConfig, mergeConfig } from 'vitest/config';
import base from '../vitest.config';

export default mergeConfig(base, defineConfig({ test: { include: ['scripts/own-key-picked-probe.vitest.ts'], exclude: [] } }));
