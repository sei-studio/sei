/** 261226 (T804): a call's steps reach the marker, and the next launch's unclean exit. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, powerMonitor: {} }));

import { beginCallTrail, connectCallTrail, endCallTrail, noteCallStage, TRAIL_MAX, type CallTrail } from './callTrail';
import { createCrashReporter } from './crashReporting';
import { clearAllCalls, closeAllCallsFromMain, setCallActive } from './voice/callState';

let saved: Array<CallTrail | null>;
let stops: number;
let watched: number[];
let clock: number;
function connect(save: (t: CallTrail | null) => void = (t) => void saved.push(t)): void {
  connectCallTrail({
    save,
    watch: (at) => {
      watched.push(at);
      return { stop: () => void stops++ };
    },
    now: () => clock,
  });
}

beforeEach(() => {
  saved = [];
  watched = [];
  stops = 0;
  clock = 1_000;
});
afterEach(() => {
  clearAllCalls();
  connectCallTrail(null);
});

describe('callTrail', () => {
  it('saves each step as it happens and clears when the last call ends', () => {
    connect();
    setCallActive('a', true);
    clock = 1_040;
    noteCallStage('mic_open');
    setCallActive('b', true); // a group join keeps the trail
    expect(saved.at(-1)).toEqual({ at: 1_000, steps: [['dial', 0], ['mic_open', 40]] });
    expect(watched).toEqual([1_000]);
    setCallActive('a', false);
    expect(stops).toBe(0);
    setCallActive('b', false);
    expect(saved.at(-1)).toBeNull();
    expect(stops).toBe(1);
  });

  it('every way main drops calls ends it', () => {
    connect();
    for (const end of [closeAllCallsFromMain, clearAllCalls]) {
      setCallActive('a', true);
      end();
      expect(saved.at(-1)).toBeNull();
    }
    expect(stops).toBe(2);
  });

  it('ignores steps outside a call, keeps the newest, and caps its writes', () => {
    connect();
    noteCallStage('share_list');
    expect(saved).toEqual([]);
    beginCallTrail();
    for (let i = 0; i < 500; i++) noteCallStage(i % 2 ? 'share_list' : 'share_list_ready');
    expect(saved.length).toBe(201);
    const steps = saved.at(-1)!.steps;
    expect(steps.length).toBe(TRAIL_MAX);
    expect(steps[0]).toEqual(['dial', 0]);
    endCallTrail();
  });

  it('a failing marker or watchdog never reaches the call', () => {
    connectCallTrail({
      save: () => {
        throw new Error('disk');
      },
      watch: () => {
        throw new Error('no thread');
      },
    });
    expect(() => {
      setCallActive('a', true);
      noteCallStage('greet');
      setCallActive('a', false);
    }).not.toThrow();
  });
});

describe('app_unclean_exit', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'sei-trail-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function launch(sessionId: string): { events: Array<[string, Record<string, unknown>]>; noteCall: (t: CallTrail | null) => void } {
    const events: Array<[string, Record<string, unknown>]> = [];
    const r = createCrashReporter({
      crashDir: path.join(dir, 'crash'),
      markerFile: path.join(dir, 'session.json'),
      watchFile: path.join(dir, 'main-watch.json'),
      version: '0.7.5',
      channel: 'stable',
      packaged: true,
      sessionId,
      now: () => clock,
      capture: (e, p) => void events.push([e, p]),
    });
    return { events, noteCall: r.noteCall };
  }
  const watch = (over: Record<string, unknown> = {}): void =>
    writeFileSync(
      path.join(dir, 'main-watch.json'),
      JSON.stringify({ v: 1, session_id: 's1', call_at: 1_000, at: 26_000, block_ms: 22_500, max_block_ms: 22_500, late_ms: 12, ...over }),
    );

  it('names the step and the block', () => {
    const first = launch('s1');
    connect((t) => t && first.noteCall(t));
    setCallActive('a', true);
    clock = 1_015;
    noteCallStage('overlay_open');
    watch();
    const { events } = launch('s2');
    expect(events[0][0]).toBe('app_unclean_exit');
    expect(events[0][1]).toMatchObject({
      prev_exit: 'unclean',
      prev_call_stage: 'overlay_open',
      prev_call_stage_ms: 15,
      prev_call_trail: 'dial:0 overlay_open:15',
      prev_call_pending: 'overlay_open',
      prev_main_watched: true,
      prev_call_alive_ms: 25_000,
      prev_main_block_ms: 22_500,
      prev_main_block_max_ms: 22_500,
      prev_watchdog_late_ms: 12,
    });
  });

  it('a long trail keeps its END within the analytics string cap', () => {
    const first = launch('s1');
    const steps: CallTrail['steps'] = [
      ['dial', 0], ['overlay_up', 5], ['greet', 9], ['caption_open', 20], ['stt_local', 900], ['mic_open', 901],
      ['caption_ready', 950], ['caption_shown', 1100], ['mic_ready', 1300], ['greet_ready', 2500], ['stt_ready', 3300],
      ['live', 3310], ['local_voice_load', 3400], ['local_voice_ready', 9100], ['first_audio', 9900],
      ['share_list', 20100], ['share_list_ready', 20900], ['share_capture', 25100],
    ];
    first.noteCall({ at: 1_000, steps });
    const props = launch('s2').events[0][1];
    const text = props.prev_call_trail as string;
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text.startsWith('dial:0 ')).toBe(true);
    expect(text.endsWith('share_list_ready:20900 share_capture:25100')).toBe(true);
    expect(props.prev_call_pending).toBe('share_capture');
  });

  it('a watch file from another session or call is not used', () => {
    for (const over of [{ session_id: 'old' }, { call_at: 5 }]) {
      const first = launch('s1');
      clock = 1_000;
      first.noteCall({ at: 1_000, steps: [['dial', 0]] });
      watch(over);
      const props = launch('s2').events[0][1];
      expect(props).toMatchObject({ prev_call_stage: 'dial', prev_call_pending: 'none', prev_main_watched: false });
      expect(props).not.toHaveProperty('prev_main_block_ms');
    }
  });

  it('no open call adds nothing, and unknown steps never leave the machine', () => {
    const first = launch('s1');
    first.noteCall(null);
    watch();
    expect(Object.keys(launch('s2').events[0][1]).filter((k) => /call|block|watch/.test(k))).toEqual([]);

    const third = launch('s3');
    third.noteCall({ at: 1_000, steps: [['dial', 0], ['Realtek Mic' as never, 5]] });
    expect(launch('s4').events[0][1]).toMatchObject({ prev_call_trail: 'dial:0' });
  });
});
