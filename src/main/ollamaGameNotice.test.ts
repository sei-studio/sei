// 261231 (T891): the bot says the player's Ollama model cannot keep up; main
// checks it, tells a slow one once, and counts it.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOllamaGameNotice } from './ollamaGameNotice';

let dir: string;
let show: ReturnType<typeof vi.fn>;
let capture: ReturnType<typeof vi.fn>;
let windowOpen: boolean;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'sei-ollama-notice-'));
  show = vi.fn();
  capture = vi.fn();
  windowOpen = true;
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const make = () =>
  createOllamaGameNotice({ file: () => path.join(dir, 'ollama-notice.json'), canShow: () => windowOpen, show: show as never, capture: capture as never });
const slow = (model = 'qwen3:8b', base_url = 'http://localhost:11434') => ({ type: 'ollama-notice', reason: 'slow', model, base_url, seconds: 55 });

describe('ollama game notice', () => {
  it('tells a slow model once, also after a restart', async () => {
    const a = make();
    await a.note('c1', slow());
    await a.note('c1', slow());
    await make().note('c2', slow());
    expect(show.mock.calls).toEqual([['c1', { reason: 'slow', seconds: 55 }]]);
  });

  it('two companions find it at the same time: once', async () => {
    const a = make();
    await Promise.all([a.note('c1', slow()), a.note('c2', slow())]);
    expect(show).toHaveBeenCalledTimes(1);
  });

  it('another model, or the same one on another computer, is told', async () => {
    const a = make();
    await a.note('c1', slow());
    await a.note('c1', slow('llama3.1:8b'));
    await a.note('c1', slow('llama3.1:8b', 'http://192.168.1.5:11434'));
    expect(show).toHaveBeenCalledTimes(3);
  });

  it('she answered: passed on, not counted', async () => {
    await make().note('c1', { type: 'ollama-notice', reason: 'answered' });
    expect(show.mock.calls).toEqual([['c1', { reason: 'answered' }]]);
    expect(capture).not.toHaveBeenCalled();
  });

  it('no window to show it in: told the next time', async () => {
    const a = make();
    windowOpen = false;
    await a.note('c1', slow());
    windowOpen = true;
    await a.note('c1', slow());
    expect(show).toHaveBeenCalledTimes(1);
  });

  it('an unfinished line does not use up the slow one', async () => {
    const a = make();
    const unfinished = { type: 'ollama-notice', reason: 'unfinished', model: 'qwen3:8b', base_url: 'http://localhost:11434' };
    await a.note('c1', unfinished);
    await a.note('c1', unfinished);
    await a.note('c1', slow());
    expect(show.mock.calls.map((c) => c[1].reason)).toEqual(['unfinished', 'unfinished', 'slow']);
  });

  it('analytics gets the reason and seconds, never the model or address', async () => {
    await make().note('c1', slow('my-secret-model'));
    expect(capture.mock.calls).toEqual([['ollama_game_notice', { character_id: 'c1', reason: 'slow', seconds: 55 }]]);
    expect(await readFile(path.join(dir, 'ollama-notice.json'), 'utf8')).toContain('my-secret-model');
  });

  it('drops anything malformed', async () => {
    const a = make();
    for (const raw of [null, {}, { ...slow(), reason: 'whatever' }, { ...slow(), model: 7 }, { ...slow(), base_url: '' }]) await a.note('c1', raw);
    expect(show).not.toHaveBeenCalled();
    await a.note('c1', { ...slow(), seconds: 'many' });
    expect(show).toHaveBeenCalledWith('c1', { reason: 'slow' });
  });
});
