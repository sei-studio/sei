/**
 * What the Settings microphone test shows for one reading of the microphone:
 * the level and the speech mark as a call would have them, the room's noise
 * floor included (dictation.ts) and, 270102 (T916), a quiet microphone turned
 * up (micGain.ts). It starts from what calls learned and saves nothing.
 */
import { openThresholdOf, voicedMsOf } from './dictation';
import { createMicGain, createQuietVoice, floorAfterGain, NOISE_FLOOR_START } from './micGain';

/** The call's own rate: a reading of 2048 samples is one of its frames. */
export const MIC_TEST_RATE = 16_000;

export function createMicTest(saved: number | null) {
  let scale = 1;
  let floor = NOISE_FLOOR_START;
  const micGain = createMicGain({ saved });
  let gain = 10 ** (micGain.db() / 20);
  const quietVoice = createQuietVoice();
  let frameAt = -Infinity;
  /** The microphone turned up by what is known now. */
  function applyGain(): void {
    const next = 10 ** (micGain.db() / 20);
    floor = floorAfterGain(floor, next / gain);
    gain = next;
  }
  return (buf: Float32Array, gateScale: number, now: number): { level: number; bar: number; raised: boolean } => {
    if (gateScale !== scale) {
      scale = gateScale;
      micGain.setGateScale(scale);
      applyGain();
    }
    let sum = 0;
    for (let i = 0; i < buf.length; i += 1) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    const ms = (buf.length / MIC_TEST_RATE) * 1000;
    // Readings come with every screen frame and overlap: the room and the
    // voice are judged once per frame of the call.
    if (now - frameAt >= ms) {
      frameAt = now;
      const quiet = micGain.unknown() ? quietVoice.note({ rms, ms, noiseFloor: floor, voicedMs: (b) => voicedMsOf(buf, b) }, now) : null;
      if (quiet && micGain.quietVoice(quiet)) applyGain();
      if (rms * gain < openThresholdOf(floor, gateScale)) floor = floor * 0.98 + rms * gain * 0.02;
    }
    return { level: rms * gain, bar: openThresholdOf(floor, gateScale), raised: gain > 1 };
  };
}
