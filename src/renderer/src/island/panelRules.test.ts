/** Panel rules (T845): what is a panel, where Back goes, Escape, and the pause. */
import { describe, expect, it } from 'vitest';
import type { View } from '../lib/stores/useUiStore';
import { escapeStep, hasRail, isForm, isPanel, nextBack, panelLayout, placeOf, scenePaused, SIDE_MIN_W, type Place } from './panelRules';

const at = (view: View, world = false): Place => ({ view, world });
const home = at({ kind: 'home' });
const world = at({ kind: 'home' }, true);
const chat = at({ kind: 'chat', characterId: 'a' });
const page = at({ kind: 'character', id: 'a' });
const settings = at({ kind: 'settings' });
const call = at({ kind: 'voice-call', characterId: 'a' });
const draw = at({ kind: 'draw', characterId: 'a' });

/** Walk a route from the bare town; returns the Back place at the end. */
function route(...places: Place[]): Place | null {
  let prev = home;
  let back: Place | null = null;
  for (const p of places) {
    back = nextBack(prev, back, p);
    prev = p;
  }
  return back;
}

describe('what is a panel', () => {
  it('home is the bare town, its World tab and every other view are panels', () => {
    expect(isPanel(placeOf({ view: { kind: 'home' }, homeTab: 'home' }))).toBe(false);
    expect(isPanel(placeOf({ view: { kind: 'home' }, homeTab: 'world' }))).toBe(true);
    expect(isPanel(placeOf({ view: { kind: 'settings' }, homeTab: 'home' }))).toBe(true);
    // A screen opened from World keeps the tab, but is itself, not World.
    expect(placeOf({ view: { kind: 'chat', characterId: 'a' }, homeTab: 'world' }).world).toBe(false);
  });
});

describe('layout', () => {
  it('chat stands beside the town only when there is room', () => {
    expect(panelLayout(chat.view, false, SIDE_MIN_W)).toBe('side');
    expect(panelLayout(chat.view, false, SIDE_MIN_W - 1)).toBe('window');
    expect(panelLayout(settings.view, false, 2000)).toBe('window');
  });
  it('rituals and a full-size game take the whole area', () => {
    expect(panelLayout({ kind: 'unique-reveal', characterId: 'a' }, false, 2000)).toBe('bare');
    expect(panelLayout({ kind: 'skin-setup' }, false, 2000)).toBe('bare');
    expect(panelLayout(chat.view, true, 2000)).toBe('bare');
  });
});

describe('the other companions at the side', () => {
  it('of a chat, without the rail of the app, and of the page before a call always', () => {
    const before: View = { kind: 'call', characterId: 'a' };
    expect([hasRail(chat.view, false, true), hasRail(chat.view, true, true), hasRail(chat.view, false, false)]).toEqual([true, false, false]);
    expect([hasRail(before, false, true), hasRail(before, true, true), hasRail(before, false, false)]).toEqual([true, true, false]);
    expect([hasRail(call.view, false, true), hasRail(settings.view, false, true)]).toEqual([false, false]);
  });
});

describe('back', () => {
  it.each(['arcade', 'portal'] as const)('choosing a game or a companion in the %s is no step', (kind) => {
    const first = at({ kind, characterId: 'a' }), other = at({ kind, characterId: 'b', game: 'chess' });
    expect(route(chat, first, other)).toEqual(chat);
    expect(route(first, other)).toEqual(route(first));
  });
  it('a panel opened from the town has no Back', () => {
    expect(route(chat)).toBeNull();
    expect(route(world)).toBeNull();
  });
  it('returns to the panel before, once', () => {
    expect(route(chat, page)).toEqual(chat);
    expect(route(chat, page, chat)).toBeNull();
    expect(route(world, page)).toEqual(world);
  });
  it('never stacks deeper than one', () => {
    expect(route(chat, page, settings)).toEqual(page);
  });
  it('closing forgets it', () => {
    expect(route(chat, page, home)).toBeNull();
    expect(route(chat, page, home, settings)).toBeNull();
  });
  it('a call or a game in between is passed through, never returned to', () => {
    expect(route(chat, call)).toEqual(chat);
    expect(route(page, call, chat)).toEqual(page);
    expect(route(chat, draw, chat)).toBeNull();
    expect(route(call, settings)).toBeNull();
  });
  it('never returns to a finished creation', () => {
    expect(route(at({ kind: 'add-character' }), page)).toBeNull();
    expect(route(at({ kind: 'awaken' }), at({ kind: 'unique-reveal', characterId: 'a' }), page)).toBeNull();
  });
  it('the same screen again changes nothing', () => {
    expect(route(chat, page, at({ kind: 'character', id: 'a' }))).toEqual(chat);
    expect(route(settings, chat, at({ kind: 'chat', characterId: 'b' }))).toEqual(settings);
  });
  it('another companion on the same page is no step', () => {
    expect(route(chat, at({ kind: 'chat', characterId: 'b' }))).toBeNull();
    expect(route(at({ kind: 'call', characterId: 'a' }), at({ kind: 'call', characterId: 'b' }), call)).toBeNull();
    expect(route(page, at({ kind: 'character', id: 'b' }))).toEqual(page);
  });
});

describe('escape', () => {
  const base = { blocked: false, typing: false, unsaved: false, panel: true, bare: false, back: false, box: false };
  it('goes back, then closes', () => {
    expect(escapeStep({ ...base, back: true })).toBe('back');
    expect(escapeStep(base)).toBe('close');
  });
  it('a dialog, or a full-size surface, keeps the key', () => {
    expect(escapeStep({ ...base, blocked: true, back: true })).toBe('none');
    expect(escapeStep({ ...base, bare: true })).toBe('none');
  });
  it('typed text is left alone: the first press only leaves the field', () => {
    expect(escapeStep({ ...base, typing: true })).toBe('blur');
  });
  it('never closes a screen that holds unsaved input', () => {
    expect(escapeStep({ ...base, unsaved: true })).toBe('none');
    expect(escapeStep({ ...base, unsaved: true, back: true })).toBe('none');
    expect(escapeStep({ ...base, unsaved: true, typing: true })).toBe('blur');
    expect(isForm({ kind: 'add-character' })).toBe(true);
    expect(isForm({ kind: 'settings' })).toBe(false);
  });
  it('on the bare town it closes the open box and nothing else', () => {
    expect(escapeStep({ ...base, panel: false, box: true })).toBe('close-box');
    expect(escapeStep({ ...base, panel: false })).toBe('none');
  });
});

describe('pause', () => {
  const live = { covered: false, windowShown: true, gameRunning: false, sharing: false };
  it('draws only when somebody can see it and nothing else needs the machine', () => {
    expect(scenePaused(live)).toBe(false);
    expect(scenePaused({ ...live, covered: true })).toBe(true);
    expect(scenePaused({ ...live, windowShown: false })).toBe(true);
    expect(scenePaused({ ...live, gameRunning: true })).toBe(true);
    expect(scenePaused({ ...live, sharing: true })).toBe(true);
  });
});
