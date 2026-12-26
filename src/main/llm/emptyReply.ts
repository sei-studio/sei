/**
 * 261226 (T815): an own-key model answered with nothing because the token
 * limit ran out, almost always on hidden thinking. The adapters ask once more
 * with more room (bot/brain/llm/thinkingBudget.js); this says how that went,
 * in the local log and as one analytics event, so the class is countable (it
 * used to look exactly like a companion choosing silence). Numbers and closed
 * labels only: never the prompt, the reply or the raw model id.
 */
import { loadAnalytics } from '../lazyAnalytics';
import { modelFamily } from '../analyticsContext';

/** One stuck model must not flood: at most this many events per app run. */
const MAX_EVENTS = 20;
let sent = 0;

export function reportEmptyAtLimit(
  kind: string,
  model: string,
  maxTokens: number,
  e: { recovered: boolean; room: number },
): void {
  console.warn(
    `[sei] ${kind} ${model}: empty reply at the token limit (visible budget ${maxTokens}); ` +
      (e.room > 0 ? `second try with ${e.room} more tokens ${e.recovered ? 'answered' : 'did not help'}` : 'no larger limit left to try'),
  );
  if (sent >= MAX_EVENTS) return;
  sent += 1;
  void loadAnalytics()
    .then(({ capture }) =>
      capture('llm_empty_at_limit', {
        provider_kind: kind,
        empty_model_family: modelFamily(model),
        max_tokens: maxTokens,
        room: e.room,
        recovered: e.recovered,
      }),
    )
    .catch(() => {});
}
