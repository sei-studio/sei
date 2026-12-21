/**
 * The renderer side of the free on-device voice (261221, T753; contract in
 * shared/deviceVoice.ts, decision in main/voice/deviceVoice.ts).
 *
 * A call or "Read replies aloud" with no voice to speak with asks main to
 * start the Fast voice pack download, shows one quiet line while it runs,
 * and follows the pack-state pushes to say when it is ready (or why it
 * could not download). Lines keep showing as text meanwhile; the voice
 * itself needs nothing here, main's TTS picks the pack up on the next line.
 * A language no free voice speaks (only en and zh have one) gets its own
 * line instead of a download.
 */
import type { DeviceVoiceStatus, DeviceVoiceTrigger } from '@shared/deviceVoice';
import { t } from '../i18n';
import { sei } from '../ipcClient';

export type DeviceVoiceOutcome = { kind: 'ready' } | { kind: 'failed'; errorClass: string };

/** No progress or outcome push for this long: the download is treated as stalled. */
export const DEVICE_VOICE_QUIET_MS = 90_000;
/** After 100% the pack is unpacked with no pushes (tens of seconds on a slow PC). */
export const DEVICE_VOICE_UNPACK_QUIET_MS = 180_000;

/**
 * One pack-state push for the awaited pack → whether it ends the wait.
 * 'absent' counts as a failure only after the download was seen running
 * (main's state stays 'absent' for a moment before it starts).
 */
export function packWaitStep(
  sawDownloading: boolean,
  state: 'absent' | 'downloading' | 'ready' | undefined,
): 'ready' | 'failed' | null {
  if (state === 'ready') return 'ready';
  if (state === 'absent' && sawDownloading) return 'failed';
  return null;
}

/** The failure line for a download error class (main packDownloadErrorClass). */
export function deviceVoiceFailureNotice(errorClass: string | undefined): string {
  switch (errorClass) {
    case 'network':
    case 'stall':
    case 'http_4xx':
    case 'http_5xx':
      return t("[the free on-device voice couldn't download, check your connection]");
    case 'disk_full':
      return t("[the free on-device voice couldn't download, not enough disk space]");
    case 'disk_permission':
      return t("[the free on-device voice couldn't be saved to disk]");
    default:
      return t("[the free on-device voice couldn't download, try again later]");
  }
}

/** No Fast voice speaks this language (en and zh only). */
export function deviceVoiceUnsupportedNotice(): string {
  return t("[there's no free on-device voice for this language yet, add an ElevenLabs key in Playtime]");
}

function unsupported(s: DeviceVoiceStatus | null | undefined): boolean {
  return s?.state === 'not_needed' && s.reason === 'unsupported_language';
}

/** Call copy for an ensure answer; null = nothing to say now. The
 * unsupported-language line waits for a line that could not be voiced
 * (useVoiceStore), so it is not here. */
export function deviceVoiceCallNotice(s: DeviceVoiceStatus | null | undefined): string | null {
  if (s?.state === 'downloading') return t('[downloading a free on-device voice, replies show as text until it is ready]');
  if (s?.state === 'failed') return deviceVoiceFailureNotice(s.errorClass);
  return null;
}

/** Read-aloud copy for an ensure answer; null = keep the usual notice. */
export function deviceVoiceReadAloudNotice(s: DeviceVoiceStatus | null | undefined): string | null {
  if (s?.state === 'downloading') {
    return t('[downloading a free on-device voice, replies will be read aloud once it is ready]');
  }
  if (s?.state === 'failed') return deviceVoiceFailureNotice(s.errorClass);
  if (unsupported(s)) return deviceVoiceUnsupportedNotice();
  return null;
}

/** Copy once the wait ends (call and read-aloud alike). */
export function deviceVoiceOutcomeNotice(outcome: DeviceVoiceOutcome): string {
  return outcome.kind === 'ready' ? t('[on-device voice ready]') : deviceVoiceFailureNotice(outcome.errorClass);
}

/** True when main said no free voice speaks this language. */
export function deviceVoiceUnsupported(s: DeviceVoiceStatus | null | undefined): boolean {
  return unsupported(s);
}

export interface DeviceVoiceRequest {
  /** Main's answer; null when the bridge is missing or the ask failed. */
  status: DeviceVoiceStatus | null;
  /** Stop listening for the outcome. */
  cancel(): void;
}

type PackStates = Record<string, { state: 'absent' | 'downloading' | 'ready'; pct?: number }>;

/**
 * Ask main for the on-device voice and, when it is downloading, report the
 * outcome once. The push listener goes up BEFORE the ask, so a fast download
 * (or a fast failure) cannot slip past it. A failure asks main for its error
 * class; no push for DEVICE_VOICE_QUIET_MS ends the wait as a 'stall'.
 * `characterId`: the companion who will speak (her language decides).
 */
export async function requestDeviceVoice(
  trigger: DeviceVoiceTrigger,
  onOutcome: (outcome: DeviceVoiceOutcome) => void,
  opts: { characterId?: string } = {},
): Promise<DeviceVoiceRequest> {
  let packId: string | null = null;
  let sawDownloading = false;
  let done = false;
  let off: (() => void) | null = null;
  let quiet: ReturnType<typeof setTimeout> | null = null;
  let lastPct = -1;
  const cancel = (): void => {
    done = true;
    if (quiet !== null) clearTimeout(quiet);
    quiet = null;
    off?.();
    off = null;
  };
  const finish = (outcome: DeviceVoiceOutcome): void => {
    if (done) return;
    cancel();
    onOutcome(outcome);
  };
  const armQuiet = (): void => {
    if (quiet !== null) clearTimeout(quiet);
    quiet = setTimeout(
      () => {
        try {
          sei.track('device_voice_setup', { stage: 'stalled', trigger, pack: packId, pct: lastPct });
        } catch {
          /* analytics never blocks the notice */
        }
        finish({ kind: 'failed', errorClass: 'stall' });
      },
      lastPct >= 100 ? DEVICE_VOICE_UNPACK_QUIET_MS : DEVICE_VOICE_QUIET_MS,
    );
  };
  const failed = (): void => {
    // Main keeps the class of a failure for a minute (DEVICE_VOICE_RETRY_MS).
    void Promise.resolve()
      .then(() => sei.voiceDeviceVoiceStatus?.({ characterId: opts.characterId }))
      .then((st) => (st?.state === 'failed' ? st.errorClass : 'other'))
      .catch(() => 'other')
      .then((errorClass) => finish({ kind: 'failed', errorClass }));
  };
  /** Pushes that land before main answers (packId still unknown). */
  const early: PackStates[] = [];
  const consume = (packs: PackStates): void => {
    if (done || !packId) return;
    const entry = packs[packId];
    if (entry?.state === 'downloading') {
      sawDownloading = true;
      const pct = entry.pct ?? 0;
      if (pct !== lastPct) {
        lastPct = pct;
        armQuiet();
      }
    }
    const step = packWaitStep(sawDownloading, entry?.state);
    if (step === 'ready') finish({ kind: 'ready' });
    else if (step === 'failed') {
      if (quiet !== null) clearTimeout(quiet);
      quiet = null;
      off?.();
      off = null;
      failed();
    }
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
    status =
      (await sei.voiceDeviceVoiceEnsure?.({
        trigger,
        ...(opts.characterId ? { characterId: opts.characterId } : {}),
      })) ?? null;
  } catch {
    status = null;
  }
  if (status?.state !== 'downloading') {
    cancel();
    return { status, cancel };
  }
  packId = status.packId;
  lastPct = status.pct;
  // A pack that started downloading before this ask counts as running.
  if (!status.started) sawDownloading = true;
  armQuiet();
  for (const packs of early.splice(0)) consume(packs);
  return { status, cancel };
}
