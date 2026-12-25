/**
 * Backseat voice reply latency harness (261225, T796, O5). OFF by default:
 *
 *   SEI_LATENCY_HARNESS=1 npx vitest run src/main/backseat/backseatLatency.harness.test.ts
 *
 * A player's spoken line through the REAL Backseat turn (handleTick ->
 * runTurn, sentence streaming, the first line's push and its reply_latency
 * stamps) and the REAL renderer reply clock + main sanitizer, on real timers,
 * against a stub model that streams a fixed reply with FIXED delays: time to
 * first token and a token pace. Stores, prompts and the character are the
 * same in-memory stubs as backseatService.replyTiming.test.ts, so what this
 * measures is main's own share of the wait around the model:
 *   - tick received -> LLM request   (turn setup: reads, prompt, images)
 *   - model's sentence done -> line pushed (sentence split, row write, push)
 * The renderer side (grid composite, screen-audio flush, IPC, TTS, playback)
 * is not run here: the harness stamps those stages with fixed stand-ins
 * (HARNESS_FRAMES_MS, HARNESS_FLUSH_MS, HARNESS_TTS_MS) so the printed event
 * has the shape a real one has. No network, no vendor calls, no cost.
 */
import { describe, it, expect, vi } from 'vitest';
import type { BackseatTick } from '../../shared/backseatIpc';
import type { ChatMessage, SpokenLineContext } from '../../shared/ipc';

const ENABLED = process.env.SEI_LATENCY_HARNESS === '1';
const LLM_TTFT_MS = Number(process.env.HARNESS_LLM_TTFT_MS ?? 700);
const TOKEN_GAP_MS = Number(process.env.HARNESS_TOKEN_GAP_MS ?? 15);
const FRAMES_MS = Number(process.env.HARNESS_FRAMES_MS ?? 60);
const FLUSH_MS = Number(process.env.HARNESS_FLUSH_MS ?? 400);
const TTS_MS = Number(process.env.HARNESS_TTS_MS ?? 250);
const RUNS = Number(process.env.HARNESS_RUNS ?? 15);

const h = vi.hoisted(() => ({
  pushed: [] as Array<{ m: ChatMessage; speech?: SpokenLineContext; at: number }>,
  reply: '',
  /** When the model's stub finished the first sentence (after its period). */
  sentenceDoneAt: 0,
}));

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/tmp' } }));
vi.mock('../analytics', () => ({ capture: () => {}, captureSurfaceError: () => {}, surfaceErrorClass: () => 'x' }));
vi.mock('../paths', () => ({ paths: { memoryDir: () => '/nonexistent/sei-test-memory' } }));
vi.mock('../configStore', () => ({ loadConfig: async () => ({}) }));
vi.mock('../characterStore', () => ({
  getCharacter: async () => ({ name: 'Sui', persona: { expanded: 'Sui persona' }, metadata: {} }),
}));
vi.mock('../chat/sdk', () => ({ CHAT_TIMEOUT_MS: 30_000 }));
vi.mock('../llm', () => ({
  activeLlmVision: async () => 'yes',
  buildLlmProvider: async () => ({
    kind: 'anthropic',
    model: 'test',
    streaming: true,
    call: async (p: { onTextDelta?: (d: string) => void; onFirstToken?: () => void }) => {
      await sleep(LLM_TTFT_MS);
      if (p.onTextDelta) {
        p.onFirstToken?.();
        const firstEnd = h.reply.indexOf('. ') + 2;
        for (let i = 0; i < h.reply.length; i += 4) {
          const piece = h.reply.slice(i, i + 4);
          // The sentence stream needs the char after the period to close it.
          if (h.sentenceDoneAt === 0 && i + 4 >= firstEnd) h.sentenceDoneAt = Date.now();
          p.onTextDelta(piece);
          await sleep(TOKEN_GAP_MS);
        }
      }
      return {
        content: [{ type: 'text', text: h.reply }],
        usage: { input_tokens: 1800, cache_read_input_tokens: 9000, output_tokens: 40 },
        stopReason: 'end_turn',
      };
    },
  }),
}));
vi.mock('../chat/chatPrompts', () => ({
  buildSystemBlocks: () => [],
  markMessageCached: () => {},
  clockTailNote: () => '[now: test]',
  REMEMBER_TOOL: { name: 'remember', description: '', input_schema: { type: 'object', properties: {} } },
}));
vi.mock('../chat/chatService', () => ({
  toMessages: () => [],
  isSilenceFiller: (t: string) => t.trim() === '(silence)',
  splitReply: (t: string) => t.split('\n').map((x) => x.trim()).filter(Boolean),
}));
vi.mock('../chat/noteLeak', () => ({ isNoteLeak: () => false, stripThoughtTags: (t: string) => t }));
vi.mock('../chat/continuity', () => ({ readChatContext: async () => ({ summary: '', history: [] }), foldIfDue: async () => {} }));
vi.mock('../chat/playSummary', () => ({ playSummaryText: () => '' }));
vi.mock('../knowledge/knowledgeStore', () => ({ readKnowledgeForPrompt: async () => '' }));
vi.mock('../../bot/brain/memory/memoryLog.js', () => ({ appendMemory: async () => {}, humanizeMemoryStamps: (t: string) => t }));
vi.mock('../chat/chatStore', () => ({ appendMessage: async () => {} }));
vi.mock('./backseatLog', () => ({
  createBackseatLog: async () => ({ line: () => {}, close: async () => {} }),
  NULL_BACKSEAT_LOG: { line: () => {}, close: async () => {} },
}));

import { endBackseat, handleTick, initBackseatService, startBackseat } from './backseatService';
import { createVoiceReplyClock, type VoiceReplySample } from '../../renderer/src/lib/voice/replyClock';
import { replyLatencyProps, sanitizeRendererReplyLatency } from '../replyLatency';

const CH = 'sui';
/** A grid-sized base64 body (about a 140 KB JPEG). */
const GRID = 'A'.repeat(190_000);

function pct(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))];
}

describe.skipIf(!ENABLED)('backseat voice reply latency harness', () => {
  it(`measures main's share of a streamed Backseat answer (${RUNS} runs)`, async () => {
    initBackseatService({
      pushChatMessage: (_c, m, speech) => {
        h.pushed.push({ m, speech, at: Date.now() });
      },
      pushState: () => {},
      pushLine: () => {},
      requestClip: () => {},
      isCallActive: () => true,
    });
    h.reply = 'Hello there.';
    await startBackseat(CH, 'window:1:0', 'Game', 'voice');
    await sleep(LLM_TTFT_MS + 400);

    const setup: number[] = [];
    const push: number[] = [];
    const total: number[] = [];
    let payload: Record<string, unknown> | null = null;
    for (let run = 0; run < RUNS; run++) {
      h.pushed.length = 0;
      h.sentenceDoneAt = 0;
      h.reply = '<seen>a knight on a bridge, two archers, shield cracked</seen> Hold that shield up. Then push left when they reload.';
      const samples: VoiceReplySample[] = [];
      const clock = createVoiceReplyClock({
        now: () => performance.now(),
        report: (s) => samples.push(s),
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
      });
      const seq = run + 1;
      clock.utterance(seq, 'backseat', Date.now() - 1200);
      // Renderer stand-ins: the composite, then the screen-audio flush.
      await sleep(FRAMES_MS);
      clock.stage(seq, 'frames_ms');
      await sleep(Math.max(0, FLUSH_MS - FRAMES_MS));
      clock.stage(seq, 'tick_sent_ms');
      clock.screenFlush(seq, 'timeout', FLUSH_MS);
      const tick: BackseatTick = {
        characterId: CH,
        kind: 'user',
        text: 'what do I do',
        mic: { ttsGapMs: null },
        grid: `data:image/jpeg;base64,${GRID}`,
        capturedAt: Date.now(),
        frameAges: [0],
      };
      const turn = handleTick(tick);
      // The first line reaches the renderer: queued for TTS, audible later.
      for (let i = 0; i < 400 && !h.pushed.some((p) => p.m.role === 'companion'); i++) await sleep(5);
      const first = h.pushed.find((p) => p.m.role === 'companion')!;
      const t = first.speech!.replyTiming!;
      const firstAudio = clock.lineQueued(t);
      await sleep(TTS_MS);
      firstAudio?.();
      await sleep(40);
      clock.audible();
      expect(await turn).toBe('spoke');
      setup.push(t.llmStartAt! - t.tickAt!);
      push.push(t.lineSentAt! - h.sentenceDoneAt);
      const s = samples[0];
      total.push(s.ms);
      const props = replyLatencyProps(sanitizeRendererReplyLatency({ ...s })!);
      if (run === 1 && props) payload = props; // the second run: a warm one
      await sleep(50);
    }
    await endBackseat(CH);
    const row = (name: string, xs: number[]): string => `${name.padEnd(34)} p50 ${pct(xs, 0.5)} ms  p90 ${pct(xs, 0.9)} ms`;
    console.log(
      [
        `backseat harness: TTFT ${LLM_TTFT_MS} ms, token gap ${TOKEN_GAP_MS} ms, frames ${FRAMES_MS}, flush ${FLUSH_MS}, TTS ${TTS_MS}, ${RUNS} runs`,
        row('tick received -> LLM request', setup),
        row('sentence done -> line pushed', push),
        row('dispatch -> audible (ms)', total),
        `sample event (run 2): ${JSON.stringify(payload)}`,
      ].join('\n'),
    );
    expect(payload).not.toBeNull();
  }, 120_000);
});
