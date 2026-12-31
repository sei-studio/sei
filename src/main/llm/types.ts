/**
 * 260816 (china-compat W1): the main-process multi-provider LLM layer's shared
 * contract. TypeScript port of the bot's provider factory contract
 * (src/bot/brain/llm/index.js) plus what main's call sites need on top:
 * streaming text deltas, completed-content-block events, stop sequences,
 * forced tool_choice, and a SYNTHESIZED anthropic-shaped assistant content
 * array from every provider so the existing tool loops (chat, chess, Draw!)
 * can push `result.content` back into their messages verbatim.
 *
 * The Anthropic adapter passes every parameter through to the SDK untouched
 * (cache_control breakpoints included), so cloud-proxy and local-Anthropic
 * behavior is byte-identical to the pre-layer code. Non-Anthropic adapters
 * map the shapes and strip cache_control (block ORDER is preserved so
 * providers with implicit prefix caching still benefit).
 */
import type Anthropic from '@anthropic-ai/sdk';
import type { VisionVerdict } from '../../shared/llmCatalog';

export type LlmBackend = 'cloud-proxy' | 'local';

export interface LlmToolDef {
  name: string;
  description?: string;
  input_schema?: unknown;
}

export interface LlmMessage {
  role: 'user' | 'assistant';
  content: unknown;
}

export interface LlmToolUse {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

/** Normalized usage. Zeros/absent where a provider does not report a field. */
export interface LlmUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export interface LlmCallParams {
  /**
   * Requested model override (e.g. the Sonnet fold/compaction upgrade).
   * Honored ONLY by the Anthropic adapter; every other provider uses its
   * single configured model, so the invalid_model fallback machinery at the
   * fold/compaction sites is naturally a no-op off Anthropic.
   */
  model?: string;
  maxTokens: number;
  /** Anthropic-shaped: a plain string or text blocks (cache_control allowed). */
  system?: string | Anthropic.TextBlockParam[];
  tools?: LlmToolDef[];
  /** Forced tool call (chess profile). Mapped per provider; providers with no
   * support fall back to a strong prompt + JSON-parse of the text output. */
  toolChoice?: { type: 'tool'; name: string };
  /**
   * T829 (board games): the call is only worth making with its tools. A model
   * that turns out to have none fails it ("does not support tools") instead of
   * answering without them. Honored ONLY by the Ollama adapter, the one that
   * asks again without tools.
   */
  needsTools?: boolean;
  stopSequences?: string[];
  /** Anthropic-shaped messages. Non-Anthropic adapters map them. */
  messages: LlmMessage[];
  timeoutMs?: number;
  /**
   * 261023: SDK retries for this call (the Anthropic client defaults to 1,
   * and a timed-out request is retried, so a 30 s budget can stall for 60 s).
   * Honored ONLY by the Anthropic adapter; the others have no retry of their
   * own to turn off.
   */
  maxRetries?: number;
  signal?: AbortSignal;
  /**
   * Streaming text sink. Anthropic: SDK stream text_delta events (awaited, in
   * order). OpenAI-compat: SSE deltas. Gemini/Ollama (non-streaming v1): one
   * call with the whole text when the response lands.
   */
  onTextDelta?: (text: string) => void | Promise<void>;
  /**
   * 261231: the model wrote `text` and now starts a search that runs INSIDE
   * this response (Anthropic's web_search), so nothing more comes for seconds.
   * Awaited, in order with onTextDelta (which has delivered the same text
   * already). `at` is the search's place in the result's `content`. Only the
   * Anthropic adapter calls it, and only when there was text. Everywhere else
   * a search is a tool call: it ends the response, so the caller has the text
   * before it runs the lookup.
   */
  onBeforeSearch?: (text: string, at: number) => void | Promise<void>;
  /**
   * With onBeforeSearch: the connection was lost after a line was handed over,
   * and the request is made once more (this comes first). The new answer has
   * that line again, so pass it only if you can leave out what is already
   * shown. Without it such a request fails.
   */
  onAskAgain?: () => void;
  /**
   * Completed-content-block sink (the Draw! stroke reveal). Anthropic: the
   * SDK stream's contentBlock events, each block delivered exactly once.
   * Non-Anthropic: every synthesized block, delivered after the response
   * completes (per-hop reveal is the accepted degradation).
   */
  onContentBlock?: (block: Anthropic.Messages.ContentBlock) => void;
  /**
   * 261125 (O5 reply_latency): observation only, called when the first reply
   * text arrives on a streamed response (may fire again on a retried
   * request; callers keep the first). Never changes the transport: it fires
   * only where the call already streams (Anthropic and OpenAI-compat with an
   * onTextDelta sink, the ChatGPT plan always), and never for a
   * non-streaming response.
   */
  onFirstToken?: () => void;
  /**
   * T829 (board games): called for every piece of output as it is written, so
   * a caller can tell a slow local model from a stuck one. Honored ONLY by the
   * Ollama adapter, which then asks for a stream (the result is the same).
   */
  onProgress?: () => void;
  /**
   * 260925 (backseat act spike): extra top-level request fields merged into
   * the Anthropic request as is (e.g. `thinking`, `output_config`). Honored
   * ONLY by the Anthropic adapter and only when set, so every existing call
   * site sends exactly the request it sent before. Other providers ignore it.
   */
  anthropicExtra?: Record<string, unknown>;
}

export interface LlmResult {
  /** Anthropic-shaped assistant content blocks. Real for Anthropic;
   * synthesized (text block + tool_use blocks) for everyone else. Safe to
   * push back into `messages` as an assistant turn. */
  content: Anthropic.Messages.ContentBlock[];
  toolUses: LlmToolUse[];
  /** All text blocks joined ('' separator), trimmed. */
  text: string;
  usage: LlmUsage;
  /** Normalized: 'end_turn' | 'max_tokens' | 'tool_use' | 'stop_sequence',
   * or the provider's raw value when it maps to none of those. */
  stopReason: string | null;
  /** 261230 (T857): what the provider filed a refused answer under (its category name, never its text). */
  refusalCategory?: string;
  /** Refused, dropped and already counted (refusedTurn.ts): nothing in this result is hers. */
  refused?: true;
}

export interface LlmProvider {
  call(params: LlmCallParams): Promise<LlmResult>;
  backend: LlmBackend;
  /** Provider kind ('anthropic' covers both cloud-proxy and local BYOK). */
  kind: string;
  /** The configured default model. */
  model: string;
  vision: VisionVerdict;
  /** True when onTextDelta receives real incremental deltas. */
  streaming: boolean;
  /**
   * T829: true once the model has turned a request with tools down, so a
   * caller can stop asking for a tool call. Only Ollama models do that; absent
   * = the model takes tools.
   */
  toolsRefused?: () => boolean;
}
