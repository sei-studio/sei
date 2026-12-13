/**
 * 261213 (T684): one DST play session across world-closed rejoins and
 * pauses (playSpan.ts): one bot_session_ended, one play row, and no row for a
 * short session whose bodies never talked.
 */
import { describe, expect, it } from 'vitest';
import { SILENT_ROW_MIN_MS, createPlaySpans, sumLives } from './playSpan';

function clock(t = 1_000_000) {
  return { now: () => t, advance: (ms: number) => { t += ms; }, at: () => t };
}
const sess = (run: string, linkActive: boolean, pausedMs = 0, pauses = 0) =>
  ({ type: 'dst-session', run, linkActive, pausedMs, pauses });

describe('createPlaySpans', () => {
  it('a plain session: duration, zero rejoins, its pause counters', () => {
    const c = clock();
    const spans = createPlaySpans({ now: c.now });
    const at = c.at();
    spans.open('a');
    spans.note('a', sess('r1', true, 20_000, 1));
    c.advance(120_000);
    const end = spans.close('a', at, { respawns: 1, deaths: 1 });
    expect(end.activeMs).toBe(120_000);
    expect(end.props).toEqual({ rejoins: 0, world_closed_count: 0, paused_ms: 20_000, pauses: 1, link_silent: false });
    expect(end.lives).toEqual({ respawns: 1, deaths: 1 });
    expect(end.skipRow).toBe(false);
  });

  it('spans a world-closed rejoin: waits are not playtime, counters and lives sum over the bots', () => {
    const c = clock();
    const spans = createPlaySpans({ now: c.now });
    const at = c.at();
    spans.open('a');
    spans.note('a', sess('r1', true, 5_000, 1));
    c.advance(60_000);
    spans.waitWorld('a', { respawns: 1, deaths: 2, last_death_cause: 'spider', catchups: 1 });
    expect(spans.waiting('a')).toBe(true);
    spans.waitWorld('a'); // a second waiting push for the same wait counts once
    c.advance(30_000);
    expect(spans.resume('a')).toBe(true);
    expect(spans.resume('a')).toBe(false);
    spans.note('a', sess('r2', false, 0, 0));
    spans.note('a', sess('r2', true, 3_000, 1));
    c.advance(40_000);
    const end = spans.close('a', at, { respawns: 0, deaths: 1, last_death_cause: 'hunger' });
    expect(end.activeMs).toBe(100_000);
    expect(end.props).toEqual({ rejoins: 1, world_closed_count: 1, paused_ms: 8_000, pauses: 2, link_silent: false });
    expect(end.lives).toEqual({ respawns: 1, deaths: 3, last_death_cause: 'hunger', catchups: 1 });
  });

  it('a span that ends inside a wait counts playtime up to the wait', () => {
    const c = clock();
    const spans = createPlaySpans({ now: c.now });
    const at = c.at();
    spans.open('a');
    spans.note('a', sess('r1', true));
    c.advance(50_000);
    spans.waitWorld('a', { respawns: 0, deaths: 0 });
    c.advance(600_000); // the wait gave up, or the player pressed Stop
    const end = spans.close('a', at, { respawns: 0, deaths: 0 });
    expect(end.activeMs).toBe(50_000);
    expect(end.props.world_closed_count).toBe(1);
    expect(end.props.rejoins).toBe(0);
  });

  it('a short span whose bodies never talked writes no row; a long one does', () => {
    const c = clock();
    const spans = createPlaySpans({ now: c.now });
    let at = c.at();
    spans.open('a');
    spans.note('a', sess('r1', false));
    c.advance(12_000);
    let end = spans.close('a', at);
    expect(end.props.link_silent).toBe(true);
    expect(end.skipRow).toBe(true);

    at = c.at();
    spans.open('a');
    spans.note('a', sess('r2', false));
    c.advance(SILENT_ROW_MIN_MS + 1);
    end = spans.close('a', at);
    expect(end.skipRow).toBe(false);
  });

  it('no dst-session reports (Minecraft, or a bot that never spawned): no pause props, a row', () => {
    const c = clock();
    const spans = createPlaySpans({ now: c.now });
    const at = c.at();
    spans.open('a');
    c.advance(5_000);
    const end = spans.close('a', at);
    expect(end.props).toEqual({ rejoins: 0, world_closed_count: 0 });
    expect(end.skipRow).toBe(false);
  });

  it('ignores invalid reports and reports for a character with no span', () => {
    const spans = createPlaySpans();
    spans.note('x', sess('r1', true));
    spans.open('a');
    spans.note('a', { type: 'dst-session', run: '', linkActive: true, pausedMs: -1, pauses: 0 });
    expect(spans.close('a', Date.now()).props.paused_ms).toBeUndefined();
  });

  it('sumLives', () => {
    expect(sumLives(null, null)).toBeNull();
    expect(sumLives(null, { respawns: 1, deaths: 1 })).toEqual({ respawns: 1, deaths: 1 });
    expect(sumLives({ respawns: 1, deaths: 1, migrations: 2 }, { respawns: 0, deaths: 0 })).toEqual({ respawns: 1, deaths: 1, migrations: 2 });
  });
});
