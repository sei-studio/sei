/** 261220: game help on any Backseat share that could be a game (gameHelp.ts). */
import { describe, expect, it } from 'vitest';
import { backseatExtraStable, backseatWebTools, renderGameHelpBlock, shareHelpFor } from './gameHelp';

describe('shareHelpFor', () => {
  it('a listed game title gets the lookup and its proper name', () => {
    expect(shareHelpFor('Path of Exile', { tile: false })).toEqual({ canLookUp: true, gameName: 'Path of Exile' });
    expect(shareHelpFor('Cyberpunk 2077 (C) 2020 by CD Projekt RED', { tile: false })).toEqual({
      canLookUp: true,
      gameName: 'Cyberpunk 2077',
    });
  });

  it('an unlisted window or a whole screen gets the lookup with no name', () => {
    expect(shareHelpFor('Hollow Pines Demo', { tile: false })).toEqual({ canLookUp: true, gameName: null });
    expect(shareHelpFor('Entire screen', { tile: false })).toEqual({ canLookUp: true, gameName: null });
  });

  it('a video or a browser share gets nothing, unless it came from a game tile', () => {
    expect(shareHelpFor('Lofi beats - YouTube', { tile: false }).canLookUp).toBe(false);
    expect(shareHelpFor('Roblox - Google Chrome', { tile: false }).canLookUp).toBe(false);
    expect(shareHelpFor('Roblox - Google Chrome', { tile: true }).canLookUp).toBe(true);
  });
});

describe('renderGameHelpBlock', () => {
  it('names the game only when there is one, and asks for the real answer', () => {
    const named = renderGameHelpBlock({ gameName: 'Terraria', canSearch: true });
    expect(named).toContain('The window they shared is Terraria.');
    expect(named).toContain('HELPING WITH THE GAME.');
    expect(named).toContain('WHEN THEY KEEP FAILING.');
    expect(renderGameHelpBlock({ gameName: null, canSearch: true })).not.toContain('THE GAME. The window');
  });

  it('talks about searching only when a search exists', () => {
    expect(renderGameHelpBlock({ gameName: null, canSearch: true })).toMatch(/search for it first/);
    const offline = renderGameHelpBlock({ gameName: null, canSearch: false });
    expect(offline).not.toMatch(/search/i);
    // Saying it is unsure holds either way.
    expect(offline).toMatch(/tell them you are not sure/);
  });

  it('is plain prose for the model: no em dashes, no quoted example lines', () => {
    const b = renderGameHelpBlock({ gameName: 'Minecraft', canSearch: true });
    expect(b).not.toContain('—');
    expect(b).not.toMatch(/"/);
  });
});

describe('backseatExtraStable', () => {
  const contract = 'CONTRACT';
  it('keeps a video or browser share byte-identical to the contract', () => {
    expect(backseatExtraStable({ contract, sourceName: 'Netflix', tileBlock: null, canSearch: false })).toBe(contract);
  });

  it('appends the help block after a tile block, without naming the game twice', () => {
    const s = backseatExtraStable({ contract, sourceName: 'Roblox', tileBlock: 'TILE', canSearch: true });
    expect(s.startsWith('CONTRACT\n\nTILE\n\nHELPING WITH THE GAME.')).toBe(true);
  });

  it('is the same text every look of a session (it sits in the cached prefix)', () => {
    const a = backseatExtraStable({ contract, sourceName: 'Terraria', tileBlock: null, canSearch: true });
    const b = backseatExtraStable({ contract, sourceName: 'Terraria', tileBlock: null, canSearch: true });
    expect(a).toBe(b);
  });
});

describe('backseatWebTools', () => {
  it('is our client search + visit, one frozen array', () => {
    expect(backseatWebTools().map((t) => (t as { name: string }).name)).toEqual(['search', 'visit']);
    expect(backseatWebTools()).toBe(backseatWebTools());
  });
});
