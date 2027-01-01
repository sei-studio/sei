/** T915: why a bot process died, as closed-list values. */
import { describe, it, expect } from 'vitest';
import { crashCause, crashHeadline, crashStage } from './crashCause';
import { crashFacts } from '../bot/crashFacts.js';

const marks = { process_start: 1, modules_loaded: 2, init_received: 3, pack_loader_ready: 4 };

const ARMOR_TAIL = [
  '[sei] [sei/orch] usage 401 tokens',
  '[sei-bot unhandledRejection] TypeError: ((intermediate value) ?? []).some is not a function',
  '    at hasBindingCurse (file:///C:/Users/someone/app/src/bot/armor.js:86:33)',
  '    at Timeout.run [as _onTimeout] (file:///C:/Users/someone/app/src/bot/armor.js:187:9)',
  '    at listOnTimeout (node:internal/timers:605:17)',
].join('\n');

describe('crashCause from what the bot said', () => {
  const fromErr = (err: unknown, kind?: 'module_load' | 'config_parse' | 'persona_missing') =>
    crashCause({ facts: crashFacts(err, kind), marks });

  it('an errno wins over what was being done', () => {
    const busy = Object.assign(new Error("EBUSY: resource busy or locked, open 'C:\\Users\\someone\\x'"), { code: 'EBUSY' });
    expect(fromErr(busy, 'module_load')).toEqual({ crash_code: 'EBUSY', crash_class: 'Error', crash_stage: 'pack_loader_ready' });
    expect(fromErr(Object.assign(new Error('x'), { code: 'EADDRINUSE' })).crash_code).toBe('EADDRINUSE');
    expect(fromErr(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })).crash_code).toBe('ECONNREFUSED');
  });

  it('names a load failure, a config failure, a broken JSON file and a plain bug', () => {
    expect(fromErr(Object.assign(new Error('x'), { code: 'ERR_DLOPEN_FAILED' })).crash_code).toBe('module_load');
    expect(fromErr(new Error('x'), 'config_parse').crash_code).toBe('config_parse');
    expect(fromErr(null, 'persona_missing').crash_code).toBe('persona_missing');
    let json: unknown;
    try { JSON.parse('{"a":'); } catch (e) { json = e; }
    expect(fromErr(json)).toMatchObject({ crash_code: 'json_parse', crash_class: 'SyntaxError' });
    expect(fromErr(new TypeError('a.b is not a function'))).toMatchObject({ crash_code: 'code_error', crash_class: 'TypeError' });
  });

  it('lets nothing through that is not on the lists', () => {
    const out = crashCause({
      facts: { kind: 'C:/Users/someone', name: 'someone', code: 'C:\\Users\\someone\\secret.json' },
      marks: { 'my world name': 1, someone: 2 },
    });
    expect(out).toEqual({ crash_code: 'other', crash_class: 'other', crash_stage: 'start' });
    expect(crashCause({ facts: 'text' }).crash_code).toBe('no_error_output');
  });
});

describe('crashCause from a dead process', () => {
  it('reads the bot own crash line and ignores the log above it', () => {
    expect(crashHeadline(ARMOR_TAIL)).toBe('TypeError: ((intermediate value) ?? []).some is not a function');
    expect(crashCause({ tail: ARMOR_TAIL, exitCode: 1, live: true })).toEqual({
      crash_code: 'code_error', crash_class: 'TypeError', crash_stage: 'in_world',
    });
  });

  it('reads an import that failed before the handlers existed', () => {
    const tail = [
      'node:internal/modules/package_json_reader:301',
      "    throw new ERR_MODULE_NOT_FOUND(packageName, fileURLToPath(base), null);",
      '          ^',
      '',
      "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'x' imported from D:\\someone\\follow.js",
      '    at Object.getPackageJSONURL (node:internal/modules/package_json_reader:301:9)',
    ].join('\n');
    expect(crashCause({ tail, exitCode: 1 })).toEqual({ crash_code: 'module_load', crash_class: 'Error', crash_stage: 'start' });
  });

  it('finds the errno in the message', () => {
    const tail = '[sei-bot uncaughtException] Error: EPERM: operation not permitted, rename \'C:\\Users\\someone\\a\'\n    at x (y:1:1)';
    expect(crashCause({ tail, exitCode: 1, marks })).toMatchObject({ crash_code: 'EPERM', crash_class: 'Error' });
  });

  it('an error that was only logged is not the cause', () => {
    const tail = '[sei] memory write failed: Error: EBUSY: resource busy\n[sei] done';
    expect(crashCause({ tail, exitCode: 9, platform: 'linux' })).toEqual({
      crash_code: 'no_error_output', crash_class: 'none', crash_stage: 'start',
    });
  });

  it('out of memory and native crashes', () => {
    expect(crashCause({ tail: 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory', exitCode: 134 }).crash_code).toBe('out_of_memory');
    expect(crashCause({ exitCode: 0xc0000005, platform: 'win32' }).crash_code).toBe('native_crash');
    expect(crashCause({ exitCode: -1073741819, platform: 'win32' }).crash_code).toBe('native_crash');
    expect(crashCause({ exitCode: 4294930435, platform: 'win32' }).crash_code).toBe('native_crash');
    expect(crashCause({ exitCode: 1, platform: 'win32' }).crash_code).toBe('no_error_output');
    expect(crashCause({ exitCode: 11, platform: 'darwin' }).crash_code).toBe('native_crash');
  });
});

it('the stage is the furthest boot phase, or in_world', () => {
  expect(crashStage(undefined, false)).toBe('start');
  expect(crashStage(marks, false)).toBe('pack_loader_ready');
  expect(crashStage(marks, true)).toBe('in_world');
});
