import { describe, expect, it } from 'vitest';
import { NEW_FACE_OFF, orderRefusal, parseOffer } from './newFace';
import { isSeilinkRendererEvent, sanitizeSeilinkTrack, SEILINK_NEW_FACE_EVENT } from './seilinkTelemetry';

const ON = { on: true, subscribed: true, price_units: 500, uses_pct: 7, period_days: 3, enough: true, resets_at: '2027-01-04T00:00:00Z', person_left: 2 };

describe('the offer as sei-proxy answers it (270102)', () => {
  it('reads what the sheet needs', () => {
    expect(parseOffer(200, ON)).toEqual({
      answered: true, on: true, monthUsedUp: false, subscribed: true, priceUnits: 500, usesPct: 7, enough: true, resetsAt: '2027-01-04T00:00:00Z', mayOrder: true, nextAt: null,
    });
    expect(parseOffer(200, { ...ON, person_left: 0, person_next_at: '2027-01-05T00:00:00Z' })).toMatchObject({ mayOrder: false, nextAt: '2027-01-05T00:00:00Z' });
  });
  it('is off for an older proxy, a switched-off one and a broken answer', () => {
    expect(parseOffer(404, { error: 'not_found' })).toEqual({ ...NEW_FACE_OFF, answered: true });
    expect(parseOffer(200, { on: false, off_reason: 'off' })).toEqual({ ...NEW_FACE_OFF, answered: true });
    expect(parseOffer(200, null).on).toBe(false);
    // Could not be asked: looks like off, and is asked again.
    for (const s of [401, 429, 500, 503]) expect(parseOffer(s, null)).toEqual(NEW_FACE_OFF);
    expect(NEW_FACE_OFF.answered).toBe(false);
    // No price, no offer: nothing is sold without saying what it takes.
    expect(parseOffer(200, { ...ON, price_units: undefined }).on).toBe(false);
    expect(parseOffer(200, { ...ON, uses_pct: 'much' }).on).toBe(false);
    expect(parseOffer(200, { ...ON, on: false, off_reason: 'limit' })).toMatchObject({ on: false, monthUsedUp: true });
  });
  it('an unknown refusal is an error, not a limit', () => {
    expect(orderRefusal(429, { error: 'rate_limited' })).toBe('error');
    expect(orderRefusal(500, 'oops')).toBe('error');
    expect(orderRefusal(503, { error: 'try_later' })).toBe('try_later');
  });
});

describe('seilink_new_face from a window', () => {
  it('keeps closed values only', () => {
    expect(isSeilinkRendererEvent(SEILINK_NEW_FACE_EVENT)).toBe(true);
    const id = '3f2f1a34-9b2a-4d86-8f5e-2a1f0c9d7e11';
    expect(sanitizeSeilinkTrack(SEILINK_NEW_FACE_EVENT, { action: 'upgrade', state: 'plans', character_id: id, subscribed: false, uses_pct: 7, name: 'Sui' })).toEqual({
      action: 'upgrade', state: 'plans', character_id: id, subscribed: false, uses_pct: 7,
    });
    const junk = sanitizeSeilinkTrack(SEILINK_NEW_FACE_EVENT, { action: 'ready', state: 'a secret', subscribed: 'yes' });
    expect(junk).toMatchObject({ action: 'shown', subscribed: false, uses_pct: 0 });
    expect(JSON.stringify(junk)).not.toContain('secret');
  });
});
