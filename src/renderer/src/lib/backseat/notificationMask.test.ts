import { describe, expect, it } from 'vitest';
import { FALLBACK_DISPLAY, MAX_ZONE_FRACTION, maskPixels, notificationMaskRect, WIN_ZONE } from './notificationMask';

describe('notificationMaskRect', () => {
  it('covers nothing on a window share (the capture is the window alone)', () => {
    expect(notificationMaskRect('win32', 'window:1234:0', { width: 1920, height: 1080, primary: true })).toBeNull();
    expect(notificationMaskRect('darwin', 'window:77:0', { width: 1512, height: 982 })).toBeNull();
  });

  it('Windows: the bottom-right corner above the taskbar of the primary display', () => {
    const r = notificationMaskRect('win32', 'screen:0:0', { width: 1920, height: 1080, primary: true })!;
    expect(r.x1).toBe(1);
    expect(r.y1).toBe(1);
    expect(r.x0).toBeCloseTo(1 - 410 / 1920, 5);
    expect(r.y0).toBeCloseTo(1 - 560 / 1080, 5);
  });

  it('Windows: toasts only show on the primary display, so a second one is left alone', () => {
    expect(notificationMaskRect('win32', 'screen:1:0', { width: 1920, height: 1080, primary: false })).toBeNull();
  });

  it('macOS: the top-right corner, a smaller backstop', () => {
    const r = notificationMaskRect('darwin', 'screen:1:0', { width: 1512, height: 982, primary: true })!;
    expect(r.y0).toBe(0);
    expect(r.x1).toBe(1);
    expect(r.x0).toBeCloseTo(1 - 400 / 1512, 5);
    expect(r.y1).toBeCloseTo(150 / 982, 5);
  });

  it('an unknown display uses the fallback size', () => {
    const r = notificationMaskRect('win32', 'screen:0:0', null)!;
    expect(r.x0).toBeCloseTo(1 - WIN_ZONE.width / FALLBACK_DISPLAY.width, 5);
    expect(notificationMaskRect('win32', 'screen:0:0', { width: 0, height: 0 })).toEqual(r);
  });

  it('never more than the cap of either side on a small or zoomed display', () => {
    const r = notificationMaskRect('win32', 'screen:0:0', { width: 800, height: 600, primary: true })!;
    expect(1 - r.x0).toBeCloseTo(MAX_ZONE_FRACTION.width, 5);
    expect(1 - r.y0).toBeCloseTo(MAX_ZONE_FRACTION.height, 5);
  });

  it('no fixed corner elsewhere', () => {
    expect(notificationMaskRect('linux', 'screen:0:0', { width: 1920, height: 1080 })).toBeNull();
  });
});

describe('maskPixels', () => {
  it('rounds outward and stays inside the surface', () => {
    expect(maskPixels({ x0: 0.7865, y0: 0.4814, x1: 1, y1: 1 }, 800, 450)).toEqual({ x: 629, y: 216, w: 171, h: 234 });
    expect(maskPixels({ x0: -0.1, y0: 0, x1: 1.2, y1: 0.5 }, 100, 100)).toEqual({ x: 0, y: 0, w: 100, h: 50 });
  });
});
