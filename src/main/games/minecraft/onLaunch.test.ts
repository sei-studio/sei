/**
 * 261227 lazy skins: a Minecraft launch starts the companion's skin in the
 * background. Nothing in the module makes the launch wait for it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ ensure: vi.fn() }));
vi.mock('electron', () => ({ app: { isPackaged: false } }));
vi.mock('../../lanWatcher', () => ({ watchLan: vi.fn() }));
vi.mock('../../skinGeneration', () => ({ ensureMinecraftSkin: h.ensure }));

import { createMinecraftGameModule } from './index';

const ID = '550e8400-e29b-41d4-a716-446655440000';

beforeEach(() => {
  h.ensure.mockReset();
});

describe('minecraft onLaunch', () => {
  it('has no awaited step before the bot starts', () => {
    expect(createMinecraftGameModule().prepareJoin).toBeUndefined();
  });

  it('starts the skin step for the launching character and returns at once', async () => {
    h.ensure.mockReturnValue(new Promise(() => {}));
    expect(createMinecraftGameModule().onLaunch!({ characterId: ID })).toBeUndefined();
    await vi.waitFor(() => expect(h.ensure).toHaveBeenCalledWith(ID));
  });

  it('swallows a failing skin step', async () => {
    h.ensure.mockRejectedValue(new Error('boom'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    createMinecraftGameModule().onLaunch!({ characterId: ID });
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    warn.mockRestore();
  });
});
