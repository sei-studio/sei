/**
 * The Backseat row in the Suggest-a-game form (261226, T803): a typed game we
 * do not have gets "Your companion can watch you play it" and a button that
 * starts it, while the player is still typing. 261231 (T886): a game of
 * shared/watchGames.ts is named in it.
 *
 * No DOM here, so the form is server-rendered with three stand-ins: effects
 * run during the render (the hint events and flags live in them), store hooks
 * read the current state instead of the initial one, and Button / ModalShell
 * hand their props over so a click and a submit can be driven.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const track = vi.fn();
const feedbackSubmit = vi.fn(async (_args: Record<string, unknown>) => ({
  ok: true,
  usage_reset: false,
  already_claimed: false,
}));

(globalThis as unknown as { window: unknown }).window = {
  sei: { track, feedbackSubmit },
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  // The debounce: the text is seeded as a restored draft, which is settled.
  setTimeout: () => 0,
  clearTimeout: () => undefined,
};

vi.mock('react', async (orig) => {
  const real = await orig<typeof import('react')>();
  return { ...real, useEffect: (fn: () => unknown) => void fn() };
});
// zustand calls React.useSyncExternalStore on the shared module object.
const cjsReact = ((await vi.importActual<{ default: typeof React }>('react')).default);
vi.spyOn(cjsReact, 'useSyncExternalStore').mockImplementation(((_sub: unknown, get: () => unknown) =>
  get()) as never);

type ButtonProps = { children?: React.ReactNode; onClick?: () => void; disabled?: boolean; type?: 'button' | 'submit' };
let buttons: ButtonProps[] = [];
vi.mock('./Button', () => ({
  Button: (p: ButtonProps) => {
    buttons.push(p);
    return <button type={p.type} disabled={p.disabled}>{p.children}</button>;
  },
}));
let shellChildren: React.ReactNode = null;
vi.mock('./ModalShell', () => ({
  ModalShell: (p: { children: React.ReactNode }) => {
    shellChildren = p.children;
    return <div>{p.children}</div>;
  },
  ModalFooter: (p: { children: React.ReactNode }) => <div>{p.children}</div>,
}));

const { SuggestGameForm } = await import('./GamesPickerModal');
const { FeedbackModal } = await import('./FeedbackModal');
const { setFeedbackDraft, clearFeedbackDraft } = await import('../lib/feedbackDraft');
const { useUiStore } = await import('../lib/stores/useUiStore');
const { useBackseatStore } = await import('../lib/stores/useBackseatStore');
const { useDataStore } = await import('../lib/stores/useDataStore');
const { DICTIONARIES } = await import('../lib/i18n');

const LINE = 'Your companion can watch you play it';
const NAMED = 'Your companion can watch you play {game}';
const CTA = 'Share your screen';
const SUGGEST = 'modal:Suggest a game';
const C = 'c1';

function render(text: string): string {
  buttons = [];
  setFeedbackDraft(SUGGEST, text);
  const html = renderToStaticMarkup(
    <SuggestGameForm characterId={C} onClose={() => undefined} onKnownGame={() => undefined} />,
  );
  clearFeedbackDraft(SUGGEST);
  return html;
}

function click(label: string): void {
  const b = buttons.find((x) => x.children === label);
  if (!b?.onClick) throw new Error(`no button ${label}`);
  b.onClick();
}

async function submit(): Promise<Record<string, unknown>> {
  const form = React.Children.toArray(shellChildren).find(
    (c): c is React.ReactElement<{ onSubmit: (e: unknown) => Promise<void> }> =>
      React.isValidElement(c) && c.type === 'form',
  );
  if (!form) throw new Error('no form');
  await form.props.onSubmit({ preventDefault: () => undefined });
  return feedbackSubmit.mock.calls[0][0];
}

beforeEach(() => {
  track.mockClear();
  feedbackSubmit.mockClear();
  useUiStore.setState({ modal: { kind: 'games-picker', characterId: C }, llmVision: 'yes', llmModel: null });
  useBackseatStore.setState({ active: {}, sharingFor: null, watch: null });
  useDataStore.setState({ summons: {} });
});

describe('Suggest a game: the Backseat row', () => {
  it('shows for a game we do not have, and submit stays on', () => {
    const html = render('Apex Legends');
    expect(html).toContain(LINE);
    expect(html).toContain(CTA);
    expect(html).toMatch(/<button type="submit">/);
    expect(track.mock.calls).toEqual([['suggest_game_hint_shown', { game: 'backseat_any' }]]);
  });

  it('a known game wins', () => {
    const html = render('Roblox Forsaken');
    expect(html).toContain('Roblox already works in Sei');
    expect(html).not.toContain(LINE);
    expect(track.mock.calls).toEqual([['suggest_game_hint_shown', { game: 'roblox' }]]);
  });

  it.each([
    ['cs2', 'Counter-Strike 2', 'counter-strike-2'],
    ['pls add valhiem :)', 'Valheim', 'valheim'],
    ["QUEENS DOMAIN", "Queen&#x27;s Domain", 'queens-domain'],
  ])('names a game that has a page: %s', async (text, name, id) => {
    const html = render(text);
    expect(html).toContain(`>Your companion can watch you play ${name}<`);
    expect(html).not.toContain(LINE);
    expect(html).toContain(CTA);
    expect(track.mock.calls).toEqual([['suggest_game_hint_shown', { game: id, named: true }]]);
    track.mockClear();
    click(CTA);
    expect(useUiStore.getState().modal).toEqual({ kind: 'share-screen', characterId: C });
    expect(track.mock.calls).toEqual([['suggest_game_hint_clicked', { game: id, has_query: false, named: true }]]);
    expect(await submit()).toMatchObject({ gameHintShown: false, backseatHintShown: true });
  });

  it('a game we have wins over one that has a page', () => {
    expect(render('valheim or minecraft')).toContain('Minecraft already works in Sei');
  });

  it('says nothing to "game" alone', () => {
    for (const s of ['game', 'Games', ' GAMES! ', 'game?']) {
      const html = render(s);
      expect(html, s).not.toContain('Your companion can watch');
      expect(html, s).not.toContain(CTA);
    }
    expect(track).not.toHaveBeenCalled();
    for (const s of ['board games', 'gamecube', 'Game Dev Tycoon']) expect(render(s), s).toContain(LINE);
  });

  it('needs three characters, not counting spaces', () => {
    for (const s of ['', 'ab', ' a  b ', '\n\n\n']) expect(render(s), JSON.stringify(s)).not.toContain(LINE);
    expect(track).not.toHaveBeenCalled();
    expect(render('a b c')).toContain(LINE);
  });

  it('is not in the general feedback form', () => {
    setFeedbackDraft('modal:Submit feedback', 'Apex Legends');
    const html = renderToStaticMarkup(<FeedbackModal onClose={() => undefined} />);
    clearFeedbackDraft('modal:Submit feedback');
    expect(html).toContain('Apex Legends');
    expect(html).not.toContain(LINE);
    expect(track).not.toHaveBeenCalled();
  });

  it('is not shown while this companion is already in Backseat, or waiting for a window', () => {
    useBackseatStore.setState({ active: { [C]: true } });
    expect(render('Apex Legends')).not.toContain(LINE);
    useBackseatStore.setState({
      active: {},
      watch: { characterId: C, game: { gameId: 'roblox' }, resumed: false, stalled: false } as never,
    });
    expect(render('Apex Legends')).not.toContain(LINE);
    expect(track).not.toHaveBeenCalled();
    // Someone else's session does not hide it.
    useBackseatStore.setState({ active: { other: true }, watch: null });
    expect(render('Apex Legends')).toContain(LINE);
  });

  it('a model that cannot see images gets the reason and a disabled button, not counted', async () => {
    useUiStore.setState({ llmVision: 'no', llmModel: 'text-only' });
    const html = render('Apex Legends');
    expect(html).toContain('Your current model (text-only) does not support vision.');
    expect(html).not.toContain(LINE);
    expect(html).toContain(`<button type="button" disabled="">${CTA}</button>`);
    expect(track).not.toHaveBeenCalled();
    expect((await submit()).backseatHintShown).toBe(false);
    // A game with a page gets the same reason.
    const named = render('Valheim');
    expect(named).toContain('does not support vision.');
    expect(named).not.toContain('Your companion can watch');
    expect(track).not.toHaveBeenCalled();
  });

  it('the button replaces the picker with the share-screen picker', () => {
    render('Apex Legends');
    track.mockClear();
    click(CTA);
    expect(useUiStore.getState().modal).toEqual({ kind: 'share-screen', characterId: C });
    expect(track.mock.calls).toEqual([
      ['suggest_game_hint_clicked', { game: 'backseat_any', has_query: false }],
    ]);
  });

  it('the button asks first when another game is running', () => {
    useDataStore.setState({ summons: { [C]: { kind: 'online', characterId: C } as never } });
    render('Apex Legends');
    click(CTA);
    expect(useUiStore.getState().modal).toMatchObject({
      kind: 'cross-launch',
      characterId: C,
      fromId: 'minecraft',
      toName: 'Screen share',
    });
  });

  it('submit reports the two hints apart, and events never carry the text', async () => {
    render('Apex Legends');
    expect(await submit()).toEqual({
      body: 'Apex Legends',
      form: 'suggest_game',
      gameHintShown: false,
      backseatHintShown: true,
    });
    expect(JSON.stringify(track.mock.calls)).not.toContain('Apex Legends');

    feedbackSubmit.mockClear();
    render('Roblox');
    expect(await submit()).toMatchObject({ gameHintShown: true, backseatHintShown: false });

    feedbackSubmit.mockClear();
    render('ab');
    expect(await submit()).toMatchObject({ gameHintShown: false, backseatHintShown: false });
  });

  it('is translated everywhere, with no dash or exclamation mark', () => {
    for (const key of [LINE, NAMED, CTA]) {
      expect(key).not.toMatch(/[—–!]/);
      for (const [lang, dict] of Object.entries(DICTIONARIES)) {
        if (!dict || lang === 'en') continue;
        expect(dict[key], `${lang}: ${key}`).toBeTruthy();
        expect(dict[key]).not.toMatch(/[—–!！]/);
        if (key === NAMED) expect(dict[key], lang).toContain('{game}');
      }
    }
  });
});
