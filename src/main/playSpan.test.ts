/**
 * 261213 (T684): one DST play session across world-closed rejoins and
 * pauses (playSpan.ts): one bot_session_ended, one play row, and no row for a
 * short session whose bodies never talked.
 */
import { describe, expect, it } from 'vitest';
import { SILENT_ROW_MIN_MS, createPlaySpans, sumLives, waitingSpanEnd } from './playSpan';
import { isSessionFailure, sessionEndProps } from './sessionEnd';
import type { BotStatus } from '../shared/ipc';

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

describe('waitingSpanEnd (261213, QA bug 1)', () => {
  const end = (status: BotStatus, waiting = true) => waitingSpanEnd(waiting, sessionEndProps(status));
  const err = (error: string) => ({ kind: 'error', error, message: 'x', characterId: 'a', game: 'dontstarve' }) as BotStatus;

  it('a world that never reopened, the backoff stop and a stop during the wait all end as world_closed, not failed', () => {
    expect(end(err('GAME_WORLD_NOT_OPEN'))).toEqual({ reason: 'world_closed', rejoin_wait: true, wait_end: 'GAME_WORLD_NOT_OPEN' });
    expect(end(err('DST_WORLD_PAUSED'))).toEqual({ reason: 'world_closed', rejoin_wait: true, wait_end: 'DST_WORLD_PAUSED' });
    expect(end({ kind: 'idle', characterId: 'a', endReason: 'user_stop' } as BotStatus)).toEqual({ reason: 'world_closed', rejoin_wait: true, wait_end: 'user_stop' });
  });

  it('not waiting, or an app quit / account switch: the status decides', () => {
    expect(end(err('GAME_WORLD_NOT_OPEN'), false)).toBeNull();
    expect(waitingSpanEnd(true, { reason: 'app_quit' })).toBeNull();
    expect(waitingSpanEnd(true, { reason: 'account_switch' })).toBeNull();
    // Outside a wait an error still counts as a failure.
    expect(isSessionFailure(err('GAME_WORLD_NOT_OPEN'))).toBe(true);
  });

  it('the span ended in the wait counts its time to the start of the wait', () => {
    let t = 1_000;
    const spans = createPlaySpans({ now: () => t });
    spans.open('a');
    t += 90_000;
    spans.waitWorld('a');
    t += 600_000; // the wait gives up 10 min later
    expect(spans.waiting('a')).toBe(true);
    expect(spans.close('a', 1_000).activeMs).toBe(90_000);
  });
});
