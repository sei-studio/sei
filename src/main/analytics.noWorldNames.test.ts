/**
 * 270102: the privacy page says analytics never receive world names, chats or
 * other content. These tests look at what reaches the PostHog client, with the
 * kind of text a player's machine really produces.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  process.env.SEI_ANALYTICS_DEV = '1';
});
const { captureSpy } = vi.hoisted(() => ({ captureSpy: vi.fn() }));

vi.mock('electron', () => ({ app: { getVersion: () => '9.9.9' } }));
vi.mock('./auth/deviceId', () => ({ getDeviceId: async () => 'device-raw-0000' }));
vi.mock('posthog-node', () => ({
  PostHog: class {
    capture = captureSpy;
    alias = vi.fn();
    identify = vi.fn();
    shutdown = vi.fn(async () => {});
  },
}));
vi.mock('./configStore', () => ({
  loadConfig: vi.fn(async () => ({})),
  updateConfig: vi.fn(async (fn: (c: Record<string, unknown>) => Record<string, unknown>) =>
    fn({ analytics_install_id: 'install-0000', analytics_opt_out: false }),
  ),
}));
vi.mock('./apiKeyStore', () => ({
  getAiBackendKind: vi.fn(async () => 'local'),
  onAiBackendKindChanged: vi.fn(),
}));

import { capture, captureDiagnostic, initAnalytics } from './analytics';
import { buildSummonDiagnostic, type SummonFailureInfo } from './diagnostics';
import { crashCause } from './crashCause';
import { createCrashReporter } from './crashReporting';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LanState } from '../shared/ipc';

const sent = (): Record<string, unknown> => {
  expect(captureSpy).toHaveBeenCalledTimes(1);
  return (captureSpy.mock.calls[0][0] as { properties: Record<string, unknown> }).properties;
};

beforeAll(async () => {
  await initAnalytics();
});
beforeEach(() => captureSpy.mockClear());

/** A world / farm / save name and the player who made it. */
const NAMES: ReadonlyArray<{ what: string; world: string; player: string; companion: string }> = [
  { what: 'spaces', world: 'Our Cozy Island 2', player: 'Jane Doe', companion: 'Luna Rose' },
  { what: 'Japanese', world: '\u3072\u307f\u3064\u306e\u5cf6', player: '\u3055\u304f\u3089', companion: '\u6708\u5b50' },
  { what: 'Cyrillic', world: '\u041c\u043e\u0439 \u043c\u0438\u0440', player: '\u0410\u043d\u043d\u0430', companion: '\u041b\u0443\u043d\u0430' },
  { what: 'accents and an emoji', world: 'Caf\u00e9 \u00c9toile \u{1f33b}', player: 'Zo\u00eb', companion: '\u00c9lo\u00efse' },
  { what: 'an ordinary word', world: 'Connect', player: 'Error', companion: 'Summon' },
  { what: 'two letters', world: 'qz', player: 'xj', companion: 'vk' },
];

const STACK = [
  '[sei-bot uncaughtException] TypeError: items.map is not a function in "WORLD" for PLAYER',
  '    at PLAYER (C:\\Users\\PLAYER\\AppData\\Local\\Sei\\resources\\app.asar.unpacked\\src\\bot\\adapter\\minecraft\\behaviors\\armor.js:120:14)',
  '    at Item.get enchants (C:\\Users\\PLAYER\\AppData\\Local\\Sei\\resources\\app.asar.unpacked\\node_modules\\prismarine-item\\index.js:88:9)',
  '    at C:\\Users\\PLAYER\\WORLD\\notes.js:1:1',
  '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)',
];

function output(n: (typeof NAMES)[number]): string {
  return [
    `minecraft join target {"host":"192.168.1.23","port":55555,"motd":"${n.player} - ${n.world}"}, starting "${n.companion}"`,
    `stardew join target {"farm":"${n.world}","farmer":"${n.player}"}, starting "${n.companion}"`,
    `dontstarve join target {"cluster":"${n.world}","server":"play.example-host.net:10999"}`,
    `<${n.player}> come to ${n.world}`,
    `heard ${n.player}: my mail is someone@example.com`,
    `Saves/${n.world}_123456789/SaveGameInfo`,
    `key sk-proj-AbCdEfGh1234567890IjKlMnOp`,
    ...STACK.map((l) => l.replaceAll('WORLD', n.world).replaceAll('PLAYER', n.player)),
  ].join('\n');
}

function failure(n: (typeof NAMES)[number], over: Partial<SummonFailureInfo> = {}): SummonFailureInfo {
  const tail = output(n);
  return {
    characterId: 'c1',
    phase: 'mid_session',
    errorClass: 'BOT_CRASH',
    errorMessage: `Bot process exited unexpectedly (code 1). Its last output was:\n${tail}`,
    exitCode: 1,
    stderrTail: tail,
    stdoutTail: tail,
    durationMs: 1234,
    backend: 'local',
    crash: crashCause({ facts: { name: 'TypeError', kind: 'code_error' }, tail, exitCode: 1, marks: {}, live: true }),
    ...over,
  };
}

const lanOf = (n: (typeof NAMES)[number]): LanState => ({
  kind: 'open',
  port: 55555,
  motd: `${n.player} - ${n.world}`,
  lastSeenAt: 1,
  host: { client: 'fabric', forgeModCount: null },
  versionName: `${n.world} 1.21.4`,
  protocol: 769,
});

/** Whole words: 'Error' as a player name is not the 'TypeError' of a crash class. */
function expectNone(props: Record<string, unknown>, words: string[]): void {
  for (const [k, v] of Object.entries(props)) {
    for (const w of words) {
      expect(`${k}=${String(v)}`).not.toMatch(new RegExp(`(?<![\\p{L}\\p{N}])${w.replaceAll('.', '[.]')}(?![\\p{L}\\p{N}])`, 'u'));
    }
  }
}

describe('summon_failed carries no text from the player machine', () => {
  for (const n of NAMES) {
    for (const game of ['minecraft', 'stardew', 'dontstarve']) {
      it(`${game}, names with ${n.what}`, () => {
        captureDiagnostic('summon_failed', {
          character_id: 'c1',
          ...buildSummonDiagnostic(failure(n, { game }), { lan: lanOf(n), signedIn: false, packaged: true }),
        });
        const p = sent();
        expectNone(p, [n.world, n.player, n.companion, '192.168', 'example', 'sk-proj', 'Users', 'AppData', 'SaveGameInfo']);
        for (const k of ['error_message', 'stderr_tail', 'stdout_tail']) expect(p).not.toHaveProperty(k);
        // What finds the fault is still there.
        expect(p).toMatchObject({
          error_class: 'BOT_CRASH',
          crash_code: 'code_error',
          crash_class: 'TypeError',
          crash_stage: 'in_world',
          crash_frames: 'src/bot/adapter/minecraft/behaviors/armor.js:120,prismarine-item/index.js:88',
          mc_version: '1.21.4',
        });
      });
    }
  }

  it('an error class is from the list: a message that starts with a name in capitals is not one', () => {
    captureDiagnostic(
      'summon_failed',
      buildSummonDiagnostic(failure(NAMES[0], { errorClass: 'MY_WORLD', reclassifiedFrom: 'JANE_DOE' }), {
        lan: null,
        signedIn: false,
        packaged: true,
      }),
    );
    expect(sent()).toMatchObject({ error_class: 'OTHER', reclassified_from: 'OTHER' });
  });

  it('a failure that is not a crash keeps the system error code', () => {
    const info = failure(NAMES[0], {
      phase: 'connect',
      errorClass: 'LAN_NOT_OPEN',
      errorMessage: 'connect ECONNREFUSED 192.168.1.23:25565',
      crash: undefined,
    });
    captureDiagnostic('summon_failed', buildSummonDiagnostic(info, { lan: null, signedIn: false, packaged: true }));
    expect(sent()).toMatchObject({ error_class: 'LAN_NOT_OPEN', error_code: 'ECONNREFUSED' });
  });
});

describe('app_error and app_crash carry no text from the player machine', () => {
  for (const n of NAMES) {
    it(`names with ${n.what}`, () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'sei-no-names-'));
      try {
        const reporter = createCrashReporter({
          crashDir: dir,
          markerFile: path.join(dir, 'session.json'),
          version: '9.9.9',
          channel: 'stable',
          packaged: true,
          sessionId: 's-1',
          capture,
        });
        captureSpy.mockClear();
        const err = new Error(`ENOENT: no such file, open 'C:\\Users\\${n.player}\\${n.world}.json' from ${n.companion}`);
        err.stack = `Error: ${err.message}\n    at ${n.player} (C:\\Users\\${n.player}\\AppData\\Local\\Sei\\resources\\app.asar\\dist\\main\\index.js:10:22)`;
        reporter.onRejection(err);
        reporter.onUncaught(err);
        reporter.onChildGone({ type: 'Utility', reason: 'crashed', exitCode: 1, name: `sei-bot-${n.companion}` });
        reporter.onRendererGone({ reason: 'crashed', exitCode: 1, page: 'index' });
        expect(captureSpy.mock.calls.length).toBeGreaterThan(1);
        for (const [arg] of captureSpy.mock.calls) {
          const { top_frame: frame, ...rest } = (arg as { properties: Record<string, unknown> }).properties;
          // 'Error' is also the class of this error, as it is for every player.
          expectNone({ ...rest, error_name: '' }, [n.world, n.player, n.companion, 'Users', 'AppData']);
          if (frame != null) expect(frame).toBe('index.js:10:22');
        }
        reporter.close('closed');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

describe('every event: a text value never leaves', () => {
  const TEXTS: ReadonlyArray<[string, string]> = [
    ['a LAN title', 'Jane Doe - Our Cozy Island 2'],
    ['a Japanese farm name', '\u3072\u307f\u3064\u306e\u5cf6'],
    ['one accented word', 'Caf\u00e9'],
    ['a chat line', 'come over here pls'],
    ['two lines', 'one\ntwo'],
    ['a Windows path', 'C:\\Users\\Jane\\Saves'],
    ['a Mac path', '/Users/jane/Library/save.dat'],
    ['a mail address', 'someone@example.com'],
    ['an address', '192.168.1.23'],
    ['an address with a port', '192.168.1.23:25565'],
    ['an IPv6 address', 'fe80::1ff:fe23:4567:890a'],
    ['a server', 'play.example-host.net'],
    ['a server with a port', 'play.example-host.net:25565'],
    ['a provider key', 'sk-proj-AbCdEfGh1234567890IjKlMnOp'],
    ['a long token', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'],
  ];
  for (const send of [capture, captureDiagnostic]) {
    for (const [what, text] of TEXTS) {
      it(`${send.name}: ${what}`, () => {
        send('some_event', { reason: text, count: 3 });
        const p = sent();
        expect(JSON.stringify(p)).not.toContain(JSON.stringify(text).slice(1, -1));
        // The event and the fact that something was there stay visible.
        expect(p).toMatchObject({ reason: 'text_removed', count: 3 });
      });
    }
  }

  it('a prop that is free text by its name is dropped, even when the text is one plain word', () => {
    capture('some_event', {
      error_message: 'Island', stderr_tail: 'Island', stdout_tail: 'Island', message: 'Island', motd: 'Island',
      world_name: 'Island', farm_name: 'Island', player_name: 'Island', username: 'Island', query: 'Island', kind: 'ok',
    });
    const p = sent();
    expect(JSON.stringify(p)).not.toContain('Island');
    expect(p.kind).toBe('ok');
  });

  it('leaves the codes we send as they are', () => {
    const codes = {
      character_id: '3f0e8a6c-1b52-4f7e-9a51-0c2f6b7d8e90',
      error_class: 'CLOUD_CREDITS_DEPLETED',
      mc_version: '1.21.4',
      launchers: 'curseforge,vanilla',
      verify_reasons: 'size+style',
      prev_started_at: '2027-01-02T03:04:05.678Z',
      prev_call_trail: 'dial:0 connect:312 live:1400',
      top_frame: 'index.js:10:22',
      model_id: 'openai/gpt-5-mini',
      service: 'network.mojom.NetworkService',
      drop_kick_code: 'invalid_player_movement',
      fabric_sync: 'n/a',
      percent: '<1',
      empty: '',
      crash_frames: 'src/bot/index.js:900,@scope/pkg/x.cjs:7',
      prev_call_pending: 'overlay_open mic_open',
    };
    capture('some_event', codes);
    const p = sent();
    expect(p).toMatchObject(codes);
  });
});
