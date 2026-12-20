/**
 * The notification corner of a whole-screen share (261220, T742b). Pure, so it
 * runs in vitest. Since round 2 (T742 r2a) the corner is not covered on every
 * frame: the popup watch (popupWatch.ts) covers only a box that newly appeared
 * in it, on her own looks, while it is on screen, so HUD text the game keeps in
 * the corner stays readable and the player's own questions see the toast.
 *
 * Why: a neutral test on 261220 found the companion reading private popups
 * (a DM, a text from family, a rent message) aloud in about half of the runs.
 * The prompt already says not to. This keeps the most common source of them
 * from reaching the model at all.
 *
 * What the capture paths do (Chromium 142 / Electron 39 source):
 *   - A WINDOW share is the window's own pixels on both systems (Windows
 *     Graphics Capture; ScreenCaptureKit's desktop-independent window), so OS
 *     toasts drawn over the game are never in it. Overlays drawn INTO the
 *     game's frames (Steam, the legacy Discord overlay, in-game whispers) are,
 *     and the privacy glance in main (privacyGlance.ts) is for those.
 *   - A WHOLE-SCREEN share has everything. Windows toasts (Discord, Phone Link
 *     texts, mail, Steam chat) sit bottom right above the taskbar, on the
 *     primary display, and cannot be moved without third-party tools. macOS
 *     banners sit top right under the menu bar; macOS hides them by default
 *     while the display is captured ("Allow notifications when mirroring or
 *     sharing the display" is off), so its corner is smaller, a backstop for
 *     players who turned that on.
 *   - No app can turn Focus / Do Not Disturb on for the player (Windows gates
 *     it behind a Limited Access Feature; macOS has no API), so covering the
 *     corner is the part Sei can do itself.
 *
 * Round 1 covered the whole corner on every frame and lost whatever the game
 * draws there (an ammo counter, a quest tracker); round 2 covers only new boxes.
 */

import type { NowRect } from './nowFrame';

/** The shared display, in logical (DIP) pixels, from main's source list. */
export interface MaskDisplay {
  width: number;
  height: number;
  /** Windows shows toasts on the primary display only. */
  primary?: boolean;
}

/**
 * Windows 11 toast: about 364 logical px wide (the hero image width), 12-16 px
 * from the right edge, stacked upward from just above the 48 px taskbar (or
 * the screen bottom when a fullscreen game hides it). Up to three show at
 * once; 560 px covers the taskbar plus two to three ordinary toasts.
 */
export const WIN_ZONE = { width: 410, height: 560 } as const;
/** macOS banner: about 346x78 pt, top right, under a 24-38 pt menu bar. One
 *  banner and a little more (see the header for why only a backstop). */
export const MAC_ZONE = { width: 400, height: 150 } as const;
/** Never more than this share of either side, on a small or zoomed display. */
export const MAX_ZONE_FRACTION = { width: 0.4, height: 0.6 } as const;
/** When main could not say which display it is: a 1080p laptop at 125%, the
 *  most common Windows setup and a bigger corner than 1080p at 100%. */
export const FALLBACK_DISPLAY: MaskDisplay = { width: 1536, height: 864 };
/** Mid grey: never read as a letterbox bar (contentRect wants <= 16) and
 *  plainly a cover, not a dark part of the game. */
export const MASK_FILL = '#404040';

/**
 * The corner to cover on this share, as fractions of the frame, or null when
 * there is nothing to cover: a window share, a Windows display that is not
 * the primary one, or a platform with no fixed notification corner.
 */
export function notificationMaskRect(
  platform: string,
  sourceId: string,
  display: MaskDisplay | null | undefined,
): NowRect | null {
  if (!sourceId.startsWith('screen:')) return null;
  const d = display && display.width > 0 && display.height > 0 ? display : FALLBACK_DISPLAY;
  const frac = (px: number, side: number, max: number): number => Math.min(max, px / side);
  if (platform === 'win32') {
    if (display && display.primary === false) return null;
    const w = frac(WIN_ZONE.width, d.width, MAX_ZONE_FRACTION.width);
    const h = frac(WIN_ZONE.height, d.height, MAX_ZONE_FRACTION.height);
    return { x0: 1 - w, y0: 1 - h, x1: 1, y1: 1 };
  }
  if (platform === 'darwin') {
    const w = frac(MAC_ZONE.width, d.width, MAX_ZONE_FRACTION.width);
    const h = frac(MAC_ZONE.height, d.height, MAX_ZONE_FRACTION.height);
    return { x0: 1 - w, y0: 0, x1: 1, y1: h };
  }
  return null;
}

/** The mask in pixels of a w x h surface, rounded outward so no sliver of the
 *  corner is left at the edges. */
export function maskPixels(rect: NowRect, w: number, h: number): { x: number; y: number; w: number; h: number } {
  const x0 = Math.max(0, Math.floor(rect.x0 * w));
  const y0 = Math.max(0, Math.floor(rect.y0 * h));
  const x1 = Math.min(w, Math.ceil(rect.x1 * w));
  const y1 = Math.min(h, Math.ceil(rect.y1 * h));
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}
