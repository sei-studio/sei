/**
 * The small picture beside the clock while the island is on the desktop
 * (T904). The island has nothing to press, and on Windows Sei may have no
 * window then: this is how the player gets back to both.
 */
import { app, Menu, nativeImage, Tray } from 'electron';
import path from 'node:path';
import type { UiLanguage } from '../../shared/uiLanguage';
import { TRAY_TEXT } from './words';

export interface TrayActions {
  off(): void;
  open(): void;
  /** Restarts into the update that is ready. */
  update(): void;
  quit(): void;
}

let tray: Tray | null = null;
let shownAs = '';

/** `update`: one is downloaded and waits for a restart. */
export function showTray(language: UiLanguage, update: boolean, on: TrayActions): void {
  const as = `${language} ${update}`;
  if (tray && shownAs === as) return;
  const t = TRAY_TEXT[language];
  if (!tray) {
    const file = app.isPackaged ? path.join(process.resourcesPath, 'window-icon.png') : path.join(app.getAppPath(), 'build', 'window-icon.png');
    const whole = nativeImage.createFromPath(file),
      icon = nativeImage.createEmpty();
    // One for plain and one for sharp screens.
    for (const scaleFactor of [1, 2]) icon.addRepresentation({ scaleFactor, dataURL: whole.resize({ width: 16 * scaleFactor, height: 16 * scaleFactor, quality: 'best' }).toDataURL() });
    tray = new Tray(icon);
    tray.setToolTip('Sei');
    // Windows: a click on the picture opens Sei, the other button the menu. A Mac shows the menu for both.
    if (process.platform === 'win32') tray.on('click', () => on.open());
  }
  shownAs = as;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: t.open, click: () => on.open() },
      { label: t.island, type: 'checkbox', checked: true, click: () => on.off() },
      { type: 'separator' },
      ...(update ? [{ label: t.update, click: () => on.update() }] : []),
      { label: t.quit, click: () => on.quit() },
    ]),
  );
}

export function hideTray(): void {
  tray?.destroy();
  tray = null;
  shownAs = '';
}
