/**
 * A hidden game (hiddenUntilAvailable, src/shared/games.ts) leaves no trace for
 * players: the chat and call prompts are byte for byte what they are without
 * its catalog row, and no plan is labeled with it. Written over whatever is
 * hidden today, so the next one is covered too. The picker's tiles:
 * src/renderer/src/lib/hiddenGames.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GameCatalogEntry } from '../../shared/games';

type Games = typeof import('../../shared/games');
const real = await vi.importActual<Games>('../../shared/games');
const HIDDEN = real.GAME_CATALOG.filter((g) => real.isGameHidden(g));

afterEach(() => {
  vi.doUnmock('../../shared/games');
  vi.resetModules();
});

/** Every static prompt text the catalog reaches, built from `catalog`. */
async function surfaces(catalog: GameCatalogEntry[]) {
  vi.resetModules();
  vi.doMock('../../shared/games', () => ({
    ...real,
    GAME_CATALOG: catalog,
    renderGamesDirective: (c: readonly GameCatalogEntry[] = catalog) => real.renderGamesDirective(c),
  }));
  const p = await import('./chatPrompts');
  const args = { persona: { source: 'A calm fox.', expanded: 'A calm fox.' }, name: 'Sui', preferredName: 'Alex', memory: '', summary: '', worldStatus: '' } as never as Parameters<typeof p.buildSystemBlocks>[0];
  return {
    chat: JSON.stringify(p.buildSystemBlocks(args)),
    call: JSON.stringify(p.buildSystemBlocks({ ...args, voiceCall: true })),
    tools: JSON.stringify([p.LAUNCH_TOOL, p.QUIT_TOOL, p.END_CALL_TOOL]),
  };
}

describe('hidden games', () => {
  it('has one to check (Terraria until its live checklist passes)', () => {
    expect(HIDDEN.map((g) => g.id)).toContain('terraria');
  });

  it('changes no byte of a prompt or a tool', async () => {
    const now = await surfaces(real.GAME_CATALOG);
    const never = await surfaces(real.GAME_CATALOG.filter((g) => !real.isGameHidden(g)));
    expect(now).toEqual(never);
    for (const g of HIDDEN) expect(now.chat + now.call + now.tools).not.toContain(g.name);
    // The opposite: one that is only not out yet is still named.
    expect(now.chat).toContain('Not out yet, mention only if asked: Focus.');
  });

  it('is back with one flip', async () => {
    const on = await surfaces(real.GAME_CATALOG.map((g) => (real.isGameHidden(g) ? { ...g, available: true } : g)));
    for (const g of HIDDEN) expect(on.chat).toContain(g.name);
  });

  it('is not the game of a plan', async () => {
    const { gameIdFromName } = await vi.importActual<typeof import('../../shared/homeNextStep')>('../../shared/homeNextStep');
    const { parsePlanGameField, PLAN_GAMES } = await import('../../bot/brain/nextStep.js');
    const { isGameId } = await import('../../shared/gameIpc');
    for (const g of real.GAME_CATALOG.filter((x) => isGameId(x.id))) {
      const want = real.isGameHidden(g) ? null : g.id;
      expect(gameIdFromName(g.name), g.id).toBe(want);
      expect(gameIdFromName(g.id), g.id).toBe(want);
      expect(parsePlanGameField(g.name), g.id).toBe(want);
      expect(Object.keys(PLAN_GAMES)).toContain(g.id);
    }
  });
});
