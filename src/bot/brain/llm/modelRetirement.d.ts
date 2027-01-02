/** Types for modelRetirement.js (the bot is plain JS; main and the renderer import it). */
export interface RetirementContext {
  /** The address the request goes to; leave out for the provider's own. */
  baseURL?: string | null;
  /** Test seam, epoch ms. */
  now?: number;
}
export const GEMINI_REPLACEMENT_MODEL: string;
export const ANTHROPIC_REPLACEMENT_MODEL: string;
export function isRetiredModel(kind: string | null | undefined, model: string | null | undefined, ctx?: RetirementContext): boolean;
export function resolveRetiredModel(
  kind: string | null | undefined,
  model: string,
  ctx?: RetirementContext,
): { model: string; retiredFrom: string | null };
export function mapRetiredModel(
  kind: string | null | undefined,
  model: string,
  log?: (line: string) => void,
  ctx?: RetirementContext,
): string;
export function _resetRetiredModelLogForTests(): void;
