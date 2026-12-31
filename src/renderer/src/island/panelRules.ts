/**
 * Panel rules (T845), pure. The router is still useUiStore.view: a view other
 * than home (or Home's World tab) is a panel over the island, and navigating
 * home closes it. These functions say how that panel sits, what its Back
 * button returns to, and when the town stops drawing.
 *
 * The three page layouts are not picked yet, so where a panel sits is one
 * table here plus `data-layout` in Island.module.css.
 */
import type { HomeTab, View } from '../lib/stores/useUiStore';

/** One place the player can be. `world` only means something for Home. */
export interface Place {
  view: View;
  world: boolean;
}

/**
 * window  over the town, which is covered and paused
 * side    beside the town, which stays live
 * bare    the whole content area, no panel frame (rituals, a game in full size)
 */
export type PanelLayout = 'window' | 'side' | 'bare';

/** Screens need about this much width (the app's own minimum minus the rail). */
export const SIDE_PANEL_MIN_W = 926;
/** Below this content width a side panel would leave no usable town. */
export const SIDE_MIN_W = 1360;

const BARE_VIEWS: ReadonlySet<View['kind']> = new Set<View['kind']>(['skin-setup', 'unique-reveal']);
const SIDE_VIEWS: ReadonlySet<View['kind']> = new Set<View['kind']>(['chat']);
/** Back may return here: screens that open the same way again at any time. */
const RETURN_VIEWS: ReadonlySet<View['kind']> = new Set<View['kind']>([
  'chat',
  'character',
  'awaken',
  'settings',
  'credits',
  'arcade',
  'portal',
]);
/** Passing through these keeps the older Back place (call, game, receipt). */
const PASSING_VIEWS: ReadonlySet<View['kind']> = new Set<View['kind']>(['call', 'voice-call', 'draw', 'receipt']);
/** Pages with the other companions at their side: switching there is not a step to go back over. */
const RAIL_VIEWS: ReadonlySet<View['kind']> = new Set<View['kind']>(['chat', 'call']);
export const RAIL_W = 64;
/** What is chosen on these pages is part of the view, and choosing is no step either. */
const PLACE_VIEWS: ReadonlySet<View['kind']> = new Set<View['kind']>(['arcade', 'portal']);

export function placeOf(s: { view: View; homeTab: HomeTab }): Place {
  return { view: s.view, world: s.view.kind === 'home' && s.homeTab === 'world' };
}

/** True when a screen is open over the island. */
export function isPanel(p: Place): boolean {
  return p.view.kind !== 'home' || p.world;
}

export function panelLayout(view: View, gameFullscreen: boolean, width: number): PanelLayout {
  if (gameFullscreen || BARE_VIEWS.has(view.kind)) return 'bare';
  if (SIDE_VIEWS.has(view.kind) && width >= SIDE_MIN_W) return 'side';
  return 'window';
}

/** Does the page show the other companions at its side? The app's own rail does that for the chat, but its faces never lead to a call. */
export function hasRail(view: View, appRail: boolean, others: boolean): boolean {
  return others && RAIL_VIEWS.has(view.kind) && !(appRail && view.kind === 'chat');
}

/** A screen that is one form: what was typed or picked is gone when it closes. */
export function isForm(view: View): boolean {
  return view.kind === 'add-character';
}

function viewKey(v: View): string {
  if (PLACE_VIEWS.has(v.kind)) return v.kind;
  const id = 'characterId' in v ? v.characterId : 'id' in v ? v.id : '';
  return `${v.kind}:${id ?? ''}`;
}

export function samePlace(a: Place, b: Place): boolean {
  return viewKey(a.view) === viewKey(b.view) && a.world === b.world;
}

/** The Back place after moving from `prev` to `next`. Never more than one deep. */
export function nextBack(prev: Place, back: Place | null, next: Place): Place | null {
  if (!isPanel(next)) return null;
  if (samePlace(prev, next)) return back;
  if (back && samePlace(back, next)) return null;
  if (!isPanel(prev)) return null;
  if (prev.view.kind === next.view.kind && RAIL_VIEWS.has(next.view.kind)) return back;
  if (prev.world || RETURN_VIEWS.has(prev.view.kind)) return prev;
  return PASSING_VIEWS.has(prev.view.kind) ? back : null;
}

export interface PauseInputs {
  /** A panel is open and the town is behind it (window or bare). */
  covered: boolean;
  /** The app window is on screen (not minimized, not hidden). */
  windowShown: boolean;
  gameRunning: boolean;
  sharing: boolean;
}

export function scenePaused(s: PauseInputs): boolean {
  return s.covered || !s.windowShown || s.gameRunning || s.sharing;
}

/** What Escape does on the island, once nothing above it wanted the key. */
export type EscapeStep = 'none' | 'blur' | 'close-box' | 'back' | 'close';

export function escapeStep(s: {
  /** A dialog, popover or full-size game was open when the key went down. */
  blocked: boolean;
  /** The focused text field has text in it. */
  typing: boolean;
  /** The screen holds input that closing it would lose. */
  unsaved: boolean;
  panel: boolean;
  bare: boolean;
  back: boolean;
  box: boolean;
}): EscapeStep {
  if (s.blocked || s.bare) return 'none';
  if (s.typing) return 'blur';
  if (!s.panel) return s.box ? 'close-box' : 'none';
  if (s.unsaved) return 'none';
  return s.back ? 'back' : 'close';
}
