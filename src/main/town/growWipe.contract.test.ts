/**
 * T845, pinned at the source: the last days with a companion are counted while they are still in the party and their transcript is there. After
 * the list is changed or the folder is gone there is nothing left to count.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const ipc = readFileSync(path.resolve(__dirname, '../ipc.ts'), 'utf8');
/** The body of one handler, without comments. */
const handler = (channel: string): string => {
  const from = ipc.indexOf(`ipcMain.handle(IpcChannel.chars.${channel},`);
  expect(from).toBeGreaterThan(0);
  return ipc.slice(from, ipc.indexOf('ipcMain.handle(', from + 20)).replace(/^\s*\/\/.*$/gm, '');
};
const COUNT = 'await growBeforeWipe();';

it('removing a World companion counts first, then changes the list and the disk', () => {
  const body = handler('removeFromLibrary');
  expect(body.indexOf(COUNT)).toBeGreaterThan(0);
  for (const step of ['updateConfig(', 'unlink(', 'rm(']) expect(body.indexOf(COUNT)).toBeLessThan(body.indexOf(step));
});
it('so does taking a default companion off the list, deleting one, and a memory reset', () => {
  const body = handler('delete');
  const [painted, own] = [body.slice(body.indexOf('char.is_default')), body.slice(body.lastIndexOf(COUNT))];
  expect(painted.indexOf(COUNT)).toBeLessThan(painted.indexOf('updateConfig('));
  expect(own.indexOf('deleteCharacter(id)')).toBeGreaterThan(0);
  const reset = handler('resetMemory');
  expect(reset.indexOf(COUNT)).toBeGreaterThan(0);
  expect(reset.indexOf(COUNT)).toBeLessThan(reset.indexOf('resetMemoryForCharacter('));
});
