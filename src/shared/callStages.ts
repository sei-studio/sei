/**
 * The steps of starting a voice call, as breadcrumbs (261226, T804).
 *
 * A Windows user reported that every call froze the PC until "Sei is not
 * responding". Nothing we collected could say which step it froze in: a frozen
 * main process sends nothing, and events younger than the analytics flush
 * (10 s) die with it. So each step is written to the session marker on disk
 * as it happens (main/callTrail.ts) and the NEXT launch reports them on
 * `app_unclean_exit`.
 *
 * A closed vocabulary, so a value can never carry user content or a device
 * name. Steps that can hang come in pairs (`x` before, `x_ready` after): a
 * trail that ends in an unpaired step names the suspect.
 */
export const CALL_STAGES = [
  /** Main recorded the dial. Always first. */
  'dial',
  /** Main started the greeting turn / its lines are back (or it failed). */
  'greet',
  'greet_ready',
  /** The avatar overlay window was already open at the dial. */
  'overlay_up',
  /** The avatar overlay window: about to be created / created / on screen. */
  'overlay_open',
  'overlay_ready',
  'overlay_shown',
  /** The caption window, same three steps. */
  'caption_open',
  'caption_ready',
  'caption_shown',
  /** The on-device speech runtime (a synchronous native library load in main). */
  'local_voice_load',
  'local_voice_ready',
  /** This call boots a speech recognition model on the machine. Renderer. */
  'stt_local',
  /** The microphone (with echo cancellation): asked for / open. Renderer. */
  'mic_open',
  'mic_ready',
  /** 270101 (T912): it would not open, and the call goes on without it. Renderer. */
  'mic_none',
  /** Dictation is up: local model loaded (if any) and audio graph running. */
  'stt_ready',
  /** The call connected / the companion's first line is audible. */
  'live',
  'first_audio',
  /** Share picker enumerated windows (thumbnails) / finished. */
  'share_list',
  'share_list_ready',
  /** Screen capture: asked for / streaming. Renderer. */
  'share_capture',
  'share_capture_ready',
] as const;

export type CallStage = (typeof CALL_STAGES)[number];

/** What each finishing step finishes. A begun step without it is pending. */
export const CALL_STAGE_PAIRS: Partial<Record<CallStage, CallStage>> = {
  greet_ready: 'greet',
  overlay_ready: 'overlay_open',
  caption_ready: 'caption_open',
  local_voice_ready: 'local_voice_load',
  mic_ready: 'mic_open',
  stt_ready: 'stt_local',
  share_list_ready: 'share_list',
  share_capture_ready: 'share_capture',
};

const KNOWN: ReadonlySet<string> = new Set(CALL_STAGES);

export function isCallStage(v: unknown): v is CallStage {
  return typeof v === 'string' && KNOWN.has(v);
}

/** The steps the renderer may report; the rest are main's own. */
export const RENDERER_CALL_STAGES = [
  'stt_local',
  'mic_open',
  'mic_ready',
  'mic_none',
  'stt_ready',
  'live',
  'first_audio',
  'share_capture',
  'share_capture_ready',
] as const satisfies readonly CallStage[];

export type RendererCallStage = (typeof RENDERER_CALL_STAGES)[number];
