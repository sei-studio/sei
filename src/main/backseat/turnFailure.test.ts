import { describe, expect, it } from 'vitest';
import {
  classifyTurnFailure,
  emptyNoticeDue,
  failNoticeDue,
  newFailNoticeState,
  noteTurnSpoke,
  type TurnBackend,
} from './turnFailure';
import { BACKSEAT_FAIL_COPY, BACKSEAT_FAIL_REASONS, isBackseatFailReason } from '../../shared/backseatFailure';

const CLOUD: TurnBackend = { cloud: true, kind: 'anthropic' };
const OLLAMA: TurnBackend = { cloud: false, kind: 'ollama' };
const OPENROUTER: TurnBackend = { cloud: false, kind: 'openrouter' };
const OPENAI: TurnBackend = { cloud: false, kind: 'openai' };
const GEMINI: TurnBackend = { cloud: false, kind: 'gemini' };

const err = (message: string, extra: Record<string, unknown> = {}): Error => Object.assign(new Error(message), extra);

describe('classifyTurnFailure (T730)', () => {
  it('no key saved is a hard no_api_key', () => {
    expect(
      classifyTurnFailure(err('LOCAL_NO_API_KEY: Local mode is on but no API key is saved.'), OPENAI),
    ).toEqual({ reason: 'no_api_key', hard: true });
  });

  it('a refused key is a hard auth', () => {
    expect(classifyTurnFailure(err('openai API 401: {"error":{"code":"invalid_api_key"}}'), OPENAI)).toEqual({
      reason: 'auth',
      hard: true,
    });
    expect(classifyTurnFailure(err('gemini API 400: API key not valid. Please pass a valid API key.'), GEMINI)).toEqual({
      reason: 'auth',
      hard: true,
    });
  });

  it('T823: a 403 that is not about the key is not "refused", and a dead account is', () => {
    expect(classifyTurnFailure(err('OWN_KEY_FAILED[openai:not_found]: openai API 403: {"error":{"message":"The model `x` is blocked at the project level."}}'), OPENAI)?.reason).toBe('model_missing');
    expect(classifyTurnFailure(err('OWN_KEY_FAILED[openai:web_page]: openai API 403: <!DOCTYPE html>'), OPENAI)?.reason).toBe('provider_error');
    expect(classifyTurnFailure(err('OWN_KEY_FAILED[anthropic:refused]: 400 This organization has been disabled.'), OPENAI)).toEqual({ reason: 'auth', hard: true });
  });

  it('a Gemini per-minute limit is a passing error, not an empty account', () => {
    expect(classifyTurnFailure(err('OWN_KEY_FAILED[gemini:rate_limited]: gemini API 429: {"error":{"message":"You exceeded your current quota, please check your plan and billing details."}}'), GEMINI)).toEqual({ reason: 'provider_error', hard: false });
  });

  it('a model that cannot take images is a hard no_vision, ahead of the 404/400 class', () => {
    expect(
      classifyTurnFailure(err('openrouter API 404: {"error":{"message":"No endpoints found that support image input"}}'), OPENROUTER),
    ).toEqual({ reason: 'no_vision', hard: true });
    expect(
      classifyTurnFailure(err('openai API 400: Invalid content type. image_url is only supported by certain models.'), OPENAI),
    ).toEqual({ reason: 'no_vision', hard: true });
    expect(
      classifyTurnFailure(err('ollama API 500: {"error":"this model is missing data required for image input"}'), OLLAMA),
    ).toEqual({ reason: 'no_vision', hard: true });
    expect(
      classifyTurnFailure(err('deepseek API 422: Failed to deserialize: unknown variant `image_url`, expected `text`'), OPENAI),
    ).toEqual({ reason: 'no_vision', hard: true });
  });

  it('a missing model is hard, with the Ollama wording on Ollama', () => {
    expect(classifyTurnFailure(err('openai API 404: The model `gpt-9` does not exist'), OPENAI)).toEqual({
      reason: 'model_missing',
      hard: true,
    });
    expect(classifyTurnFailure(err('openrouter API 404: Not Found'), OPENROUTER)).toEqual({
      reason: 'model_missing',
      hard: true,
    });
    expect(classifyTurnFailure(err('OLLAMA_MODEL_MISSING: model "llava" not found, try pulling it first'), OLLAMA)).toEqual({
      reason: 'ollama_model_missing',
      hard: true,
    });
  });

  it('Ollama not running is a hard ollama_unreachable', () => {
    const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    expect(classifyTurnFailure(refused, OLLAMA)).toEqual({ reason: 'ollama_unreachable', hard: true });
    expect(classifyTurnFailure(err('OLLAMA_UNREACHABLE: could not reach Ollama'), OLLAMA)).toEqual({
      reason: 'ollama_unreachable',
      hard: true,
    });
  });

  it('timeouts and other provider errors are soft', () => {
    expect(classifyTurnFailure(err('LLM_TIMEOUT: ollama took longer than 120000ms', { code: 'LLM_TIMEOUT' }), OLLAMA)).toEqual({
      reason: 'slow',
      hard: false,
    });
    expect(classifyTurnFailure(err('openai API 500: internal error'), OPENAI)).toEqual({ reason: 'provider_error', hard: false });
  });

  it('leaves alone what something else already tells the player', () => {
    // aborts (barge-in, supersede)
    expect(classifyTurnFailure(Object.assign(new Error('aborted'), { name: 'AbortError' }), OPENAI)).toBeNull();
    // T727: own key out of quota has its own line
    expect(classifyTurnFailure(err('BYOK_QUOTA[gemini]: check your plan and billing details'), GEMINI)).toBeNull();
    // the cloud credit wall has its popup
    expect(classifyTurnFailure(err('402 {"error":"credits depleted"}', { status: 402 }), CLOUD)).toBeNull();
    // the ChatGPT plan latches its terminal codes and shows its own dialog
    expect(
      classifyTurnFailure(err('CHATGPT_USAGE_LIMIT: ChatGPT plan usage limit reached'), { cloud: false, kind: 'chatgpt' }),
    ).toBeNull();
  });

  it('on Sei cloud every failure is soft: connection or generic', () => {
    expect(classifyTurnFailure(err('Connection error.', { cause: { code: 'ENOTFOUND' } }), CLOUD)).toEqual({
      reason: 'offline',
      hard: false,
    });
    expect(classifyTurnFailure(err('500 {"type":"error"}', { status: 500 }), CLOUD)).toEqual({
      reason: 'cloud_error',
      hard: false,
    });
    // A 401 on cloud is a session problem the app handles, not the player's key.
    expect(classifyTurnFailure(err('401 unauthorized', { status: 401 }), CLOUD)?.hard).toBe(false);
  });
});

describe('failNoticeDue (T730)', () => {
  it('tells a hard reason on the first failure, once per session', () => {
    const st = newFailNoticeState();
    const v = { reason: 'no_api_key' as const, hard: true };
    expect(failNoticeDue(st, v, false)).toBe('no_api_key');
    expect(failNoticeDue(st, v, false)).toBeNull();
  });

  it('tells it again when the player spoke into the failure', () => {
    const st = newFailNoticeState();
    const v = { reason: 'auth' as const, hard: true };
    expect(failNoticeDue(st, v, false)).toBe('auth');
    expect(failNoticeDue(st, v, true)).toBe('auth');
  });

  it('a soft reason waits for the second failure in a row', () => {
    const st = newFailNoticeState();
    const v = { reason: 'slow' as const, hard: false };
    expect(failNoticeDue(st, v, false)).toBeNull();
    expect(failNoticeDue(st, v, false)).toBe('slow');
    expect(failNoticeDue(st, v, false)).toBeNull();
  });

  it('a line in between resets the streak (a blip stays quiet)', () => {
    const st = newFailNoticeState();
    const v = { reason: 'cloud_error' as const, hard: false };
    expect(failNoticeDue(st, v, false)).toBeNull();
    noteTurnSpoke(st);
    expect(failNoticeDue(st, v, false)).toBeNull();
    expect(failNoticeDue(st, v, false)).toBe('cloud_error');
  });

  it('a failure handled elsewhere still counts toward the streak but says nothing', () => {
    const st = newFailNoticeState();
    expect(failNoticeDue(st, null, false)).toBeNull();
    expect(st.failStreak).toBe(1);
  });
});

describe('emptyNoticeDue (T730)', () => {
  it('two empty looks before any line on an own model tell the player once', () => {
    const st = newFailNoticeState();
    expect(emptyNoticeDue(st, OLLAMA, false)).toBeNull();
    expect(emptyNoticeDue(st, OLLAMA, false)).toBe('empty');
    expect(emptyNoticeDue(st, OLLAMA, false)).toBeNull();
    expect(st.emptyTotal).toBe(3);
  });

  it('never on Sei cloud, and never once she has spoken', () => {
    const cloud = newFailNoticeState();
    emptyNoticeDue(cloud, CLOUD, false);
    expect(emptyNoticeDue(cloud, CLOUD, false)).toBeNull();
    const spoke = newFailNoticeState();
    emptyNoticeDue(spoke, OLLAMA, true);
    expect(emptyNoticeDue(spoke, OLLAMA, true)).toBeNull();
  });
});

describe('backseat failure copy', () => {
  it('has one line per reason, notice style (one line, no em dash)', () => {
    for (const r of BACKSEAT_FAIL_REASONS) {
      expect(isBackseatFailReason(r)).toBe(true);
      const line = BACKSEAT_FAIL_COPY[r];
      expect(line.length).toBeGreaterThan(10);
      expect(line).not.toMatch(/[—\n]/);
    }
    expect(isBackseatFailReason('nope')).toBe(false);
  });
});
