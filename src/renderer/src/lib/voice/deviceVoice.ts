/**
 * The renderer side of the free on-device voice (261221, T753; contract in
 * shared/deviceVoice.ts, decision in main/voice/deviceVoice.ts).
 *
 * A call or "Read replies aloud" with no voice to speak with asks main to
 * start the Fast voice pack download, shows one quiet line while it runs,
 * and follows the pack-state pushes to say when it is ready (or that it
 * could not download). Lines keep showing as text meanwhile; the voice
 * itself needs nothing here, main's TTS picks the pack up on the next line.
 */
import type { DeviceVoiceStatus, DeviceVoiceTrigger } from '@shared/deviceVoice';
import { t } from '../i18n';
import { sei } from '../ipcClient';

export type DeviceVoiceOutcome = 'ready' | 'failed';

/**
 * One pack-state push for the awaited pack → the outcome, if it ends the
 * wait. 'absent' counts as a failure only after the download was seen
 * running (main's state stays 'absent' for a moment before it starts).
 */
export function packWaitStep(
  sawDownloading: boolean,
  state: 'absent' | 'downloading' | 'ready' | undefined,
): DeviceVoiceOutcome | null {
  if (state === 'ready') return 'ready';
  if (state === 'absent' && sawDownloading) return 'failed';
  return null;
}

/** Call copy for an ensure answer; null = nothing to say. */
export function deviceVoiceCallNotice(s: DeviceVoiceStatus | null | undefined): string | null {
  if (s?.state === 'downloading') return t('[downloading a free on-device voice, replies show as text until it is ready]');
  if (s?.state === 'failed') return t("[the free on-device voice couldn't download, check your connection]");
  return null;
}

/** Read-aloud copy for an ensure answer; null = keep the usual notice. */
export function deviceVoiceReadAloudNotice(s: DeviceVoiceStatus | null | undefined): string | null {
  if (s?.state === 'downloading') {
    return t('[downloading a free on-device voice, replies will be read aloud once it is ready]');
  }
  if (s?.state === 'failed') return t("[the free on-device voice couldn't download, check your connection]");
  return null;
}

/** Copy once the wait ends (call and read-aloud alike). */
export function deviceVoiceOutcomeNotice(outcome: DeviceVoiceOutcome): string {
  return outcome === 'ready'
    ? t('[on-device voice ready]')
    : t("[the free on-device voice couldn't download, check your connection]");
}

export interface DeviceVoiceRequest {
  /** Main's answer; null when the bridge is missing or the ask failed. */
  status: DeviceVoiceStatus | null;
  /** Stop listening for the outcome. */
  cancel(): void;
}

/**
 * Ask main for the on-device voice and, when it is downloading, report the
 * outcome once. The push listener goes up BEFORE the ask, so a fast download
 * (or a fast failure) cannot slip past it.
 */
export async function requestDeviceVoice(
  trigger: DeviceVoiceTrigger,
  onOutcome: (outcome: DeviceVoiceOutcome) => void,
): Promise<DeviceVoiceRequest> {
  let packId: string | null = null;
  let sawDownloading = false;
  let done = false;
  let off: (() => void) | null = null;
  const cancel = (): void => {
    done = true;
    off?.();
    off = null;
  };
  /** Pushes that land before main answers (packId still unknown). */
  const early: Array<Record<string, { state: 'absent' | 'downloading' | 'ready' }>> = [];
  const consume = (packs: Record<string, { state: 'absent' | 'downloading' | 'ready' }>): void => {
    if (done || !packId) return;
    const state = packs[packId]?.state;
    if (state === 'downloading') sawDownloading = true;
    const outcome = packWaitStep(sawDownloading, state);
    if (!outcome) return;
    cancel();
    onOutcome(outcome);
  };
  try {
    const unsub: unknown = sei.onSpeechPackState?.((push) => {
      if (packId) consume(push.packs);
      else early.push(push.packs);
    });
    // Only a real unsubscribe: cancel() must never throw (callers `void` it).
    off = typeof unsub === 'function' ? (unsub as () => void) : null;
  } catch {
    off = null;
  }
  let status: DeviceVoiceStatus | null = null;
  try {
    status = (await sei.voiceDeviceVoiceEnsure?.({ trigger })) ?? null;
  } catch {
    status = null;
  }
  if (status?.state !== 'downloading') {
    cancel();
    return { status, cancel };
  }
  packId = status.packId;
  // A pack that started downloading before this ask counts as running.
  if (!status.started) sawDownloading = true;
  for (const packs of early.splice(0)) consume(packs);
  return { status, cancel };
}
