import { describe, expect, it } from 'vitest';
import { crashFrames, reportableErrorClass, systemErrorCode } from './errorFacts';

describe('systemErrorCode', () => {
  it('names a known system error and nothing else', () => {
    expect(systemErrorCode('connect ECONNREFUSED 192.168.1.23:25565')).toBe('ECONNREFUSED');
    expect(systemErrorCode("EBUSY: resource busy, open 'C:\\Users\\Jane Doe\\x'")).toBe('EBUSY');
    expect(systemErrorCode('ELEANOR joined EVERGREEN')).toBeNull();
    expect(systemErrorCode('')).toBeNull();
  });
});

describe('reportableErrorClass', () => {
  it('lets known classes through, and no other capitals', () => {
    for (const c of ['BOT_CRASH', 'LAN_NOT_OPEN', 'SUMMON_USERNAME_CONFLICT', 'ENOSPC']) expect(reportableErrorClass(c)).toBe(c);
    for (const c of ['STEVE', 'MY_WORLD', 'WORLD', '', 'undefined']) expect(reportableErrorClass(c)).toBe('OTHER');
  });
});

describe('crashFrames', () => {
  const MAC = '/Applications/Sei.app/Contents/Resources/app.asar.unpacked';

  it('names the files of the app, innermost first, on Mac and as a file URL', () => {
    const tail = [
      '[sei-bot unhandledRejection] Error: two lines',
      'of message about Our Cozy Island',
      `    at Bot.wear (file://${MAC}/src/bot/adapter/minecraft/armor.js:10:5)`,
      `    at async file://${MAC}/src/bot/index.js:900:3`,
      `    at emit (${MAC}/node_modules/@scope/pkg/node_modules/inner-dep/lib/deep/x.cjs:7:1)`,
    ].join('\n');
    expect(crashFrames(tail)).toBe('src/bot/adapter/minecraft/armor.js:10,src/bot/index.js:900,inner-dep/x.cjs:7');
    expect(crashFrames(`x\n    at f (${MAC}/node_modules/@scope/pkg/a.js:1:2)`)).toBe('@scope/pkg/a.js:1');
  });

  it("takes the stack of the bot's own crash line, not one that was handled before or after", () => {
    const tail = [
      'Error: handled', `    at a (${MAC}/src/bot/early.js:1:1)`,
      '[sei-bot uncaughtException] TypeError: bad', `    at b (${MAC}/src/bot/real.js:2:2)`,
      'closing', `    at c (${MAC}/src/bot/late.js:3:3)`,
    ].join('\n');
    expect(crashFrames(tail)).toBe('src/bot/real.js:2');
  });

  it('leaves out every file outside the app, and anything a path could carry', () => {
    const tail = [
      '[sei-bot uncaughtException] Error: x',
      '    at Our Cozy Island (C:\\Users\\Jane Doe\\Saves\\island.js:1:1)',
      '    at f (/Users/jane/src/bot/Our Cozy Island/x.js:1:1)',
      '    at g (/Users/jane/src/bot/\u3072\u307f\u3064/x.js:1:1)',
      '    at node:internal/process/task_queues:105:5',
      '    at <anonymous>',
    ].join('\n');
    expect(crashFrames(tail)).toBeNull();
  });

  it('a crash without a stack has no frames', () => {
    expect(crashFrames('')).toBeNull();
    expect(crashFrames('FATAL ERROR: heap out of memory')).toBeNull();
    expect(crashFrames(`Error: old\n    at a (${MAC}/src/bot/old.js:1:1)\n[sei-bot uncaughtException] Error: x`)).toBeNull();
  });

  it('stays short', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `    at f (${MAC}/src/bot/file${i}.js:${i + 1}:1)`);
    expect(crashFrames(['[sei-bot x] Error: y', ...lines].join('\n'))!.split(',')).toHaveLength(6);
  });
});
