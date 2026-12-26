/**
 * Leave a breadcrumb for one step of a call start (261226, T804). Main writes it
 * to disk, so a freeze or a crash right after still says how far the call got
 * (main/callTrail.ts). Fire-and-forget: it never delays or fails the call.
 */
import type { RendererCallStage } from '@shared/callStages';
import { sei } from '../ipcClient';

export function callStage(stage: RendererCallStage): void {
  try {
    sei.voiceCallStage?.(stage);
  } catch {
    /* an older preload, or none */
  }
}
