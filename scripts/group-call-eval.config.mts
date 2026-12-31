// Runs only the group call eval (scripts/group-call-eval.vitest.ts); the suite never picks it up.
import { defineConfig, mergeConfig } from 'vitest/config';
import base from '../vitest.config';

export default mergeConfig(base, defineConfig({ test: { include: ['scripts/group-call-eval.vitest.ts'], exclude: [] } }));
