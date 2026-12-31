// Runs only the live check of the quest book against a Minecraft server (scripts/quest-deeds-live.vitest.ts); the suite never picks it up.
import { defineConfig, mergeConfig } from 'vitest/config';
import base from '../vitest.config';

export default mergeConfig(base, defineConfig({ test: { include: ['scripts/quest-deeds-live.vitest.ts'], exclude: [], testTimeout: 600_000, hookTimeout: 300_000 } }));
