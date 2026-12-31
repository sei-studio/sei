/**
 * Renderer side of the model-unavailable answer (261221, T759). Main
 * recognises a provider saying the picked model is missing or retired
 * (src/bot/brain/llm/modelRefusal.js) and rethrows it tagged
 * `MODEL_NOT_FOUND[<kind>]: ...`; the renderer shows one translated line and
 * does not retry the turn on a call (a retry asks for the same model).
 */

/** Error code / tag of the answer. Mirrors MODEL_NOT_FOUND_CODE in modelRefusal.js. */
export const MODEL_NOT_FOUND_CODE = 'MODEL_NOT_FOUND';

/** llm:test token (Playtime's Test button) for the answer. */
export const MODEL_NOT_FOUND_TOKEN = 'model_not_found';

/** llm:test token for a model that refuses every request made with this key (OpenAI: an organisation it has not verified). */
export const MODEL_REFUSED_TOKEN = 'model_refused';

/** i18n key of the Playtime Test result line. */
export const MODEL_NOT_FOUND_TEST_COPY = "This model isn't available with your key. Pick another one.";

/** i18n key of the chat / call line. */
export const MODEL_UNAVAILABLE_COPY = "The model picked in Playtime isn't available. Pick another model there.";

/** True when the error (or its IPC-wrapped message) is a tagged model-unavailable answer. */
export function isModelUnavailableMessage(message: unknown): boolean {
  const msg =
    typeof message === 'string' ? message : String((message as { message?: unknown })?.message ?? message ?? '');
  return /MODEL_NOT_FOUND\[[a-z0-9-]{1,24}\]/.test(msg);
}
