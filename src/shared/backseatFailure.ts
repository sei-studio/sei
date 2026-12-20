/**
 * Why a Backseat look failed, as the player is told it (261220, T730).
 *
 * 30 days of packaged sessions to 261220: 14% of Backseat sessions never got
 * a first companion line, 42% on players' own API keys and 29% on Ollama
 * against 12% on Sei cloud. Outside capture failures and quick quits, the
 * biggest class was a model turn failing EVERY time for a reason only the
 * player can fix (no key saved, key rejected, model not found, Ollama not
 * running, a model that cannot take images) and the share staying silent:
 * a failed backseat turn reached the analytics and the session log, and
 * nothing the player could see. Only the cloud credit wall and (T727) an
 * own key out of quota said anything.
 *
 * Main classifies a failed turn into one of these reasons
 * (main/backseat/turnFailure.ts) and pushes it as a transient notice row; the
 * renderer turns the reason into one translated line for the call and the
 * chat thread. Closed set on purpose: the reason crosses IPC, the copy does
 * not.
 */

export type BackseatFailReason =
  /** Own-key mode with no key saved (LOCAL_NO_API_KEY). */
  | 'no_api_key'
  /** The provider refused the key (401/403, "invalid api key"). */
  | 'auth'
  /** The model picked in Playtime does not exist at the provider (404, model_not_found). */
  | 'model_missing'
  /** Ollama is not running, or not at the address in Settings. */
  | 'ollama_unreachable'
  /** Ollama answered, but does not have the picked model. */
  | 'ollama_model_missing'
  /** The model refused the screenshot: it cannot take images. */
  | 'no_vision'
  /** The player's own model keeps running out of time. */
  | 'slow'
  /** The player's own provider keeps failing for some other reason. */
  | 'provider_error'
  /** Sei cloud cannot be reached (connection). */
  | 'offline'
  /** Sei cloud keeps failing for some other reason. */
  | 'cloud_error'
  /** The player's own model keeps answering with nothing at all. */
  | 'empty';

export const BACKSEAT_FAIL_REASONS: readonly BackseatFailReason[] = [
  'no_api_key',
  'auth',
  'model_missing',
  'ollama_unreachable',
  'ollama_model_missing',
  'no_vision',
  'slow',
  'provider_error',
  'offline',
  'cloud_error',
  'empty',
];

export function isBackseatFailReason(v: unknown): v is BackseatFailReason {
  return typeof v === 'string' && (BACKSEAT_FAIL_REASONS as readonly string[]).includes(v);
}

/**
 * The line for each reason (i18n keys; every one is in the dictionaries).
 * Notice style: one short line that says what to do. `offline` reuses the
 * app's existing connection line.
 */
export const BACKSEAT_FAIL_COPY: Record<BackseatFailReason, string> = {
  no_api_key: "Your companion can't see your screen: no API key is saved. Add one in Playtime, or switch to Sei.",
  auth: "Your API key was rejected, so your companion can't see your screen. Check the key in Playtime.",
  model_missing: "The model picked in Playtime wasn't found, so your companion can't see your screen. Pick another model there.",
  ollama_unreachable: "Sei can't reach Ollama. Start the Ollama app, then share your screen again.",
  ollama_model_missing: "Ollama doesn't have the model picked in Playtime. Download it in Ollama, or pick another model there.",
  no_vision: "Your current model can't see images, so it can't watch your screen. Pick a model with vision in Playtime.",
  slow: 'Your model is taking too long to answer. Pick a faster model in Playtime, or try again.',
  provider_error: 'Your AI provider keeps returning errors, so your companion is quiet. Try again, or pick another model in Playtime.',
  offline: "Can't reach Sei right now. Check your connection and try again.",
  cloud_error: "Your companion couldn't answer just now. Stop sharing and try again in a moment.",
  empty: 'Your model keeps sending back empty answers. Pick another model in Playtime.',
};
