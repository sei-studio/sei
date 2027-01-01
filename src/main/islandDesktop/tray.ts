/**
 * The small picture beside the clock while the island is on the desktop
 * (T904). The island has nothing to press, and on Windows Sei may have no
 * window then: this is how the player gets back to both.
 */
import { app, Menu, nativeImage, Tray } from 'electron';
import path from 'node:path';
import type { UiLanguage } from '../../shared/uiLanguage';

export const TRAY_TEXT: Record<UiLanguage, { island: string; open: string; quit: string }> = {
  en: { island: 'Show island on desktop', open: 'Open Sei', quit: 'Quit Sei' },
  zh: { island: '在桌面显示岛屿', open: '打开 Sei', quit: '退出 Sei' },
  ja: { island: 'デスクトップに島を表示', open: 'Seiを開く', quit: 'Seiを終了' },
  ru: { island: 'Показывать остров на рабочем столе', open: 'Открыть Sei', quit: 'Выйти из Sei' },
  'pt-BR': { island: 'Mostrar a ilha na área de trabalho', open: 'Abrir o Sei', quit: 'Sair do Sei' },
  es: { island: 'Mostrar la isla en el escritorio', open: 'Abrir Sei', quit: 'Salir de Sei' },
  it: { island: "Mostra l'isola sul desktop", open: 'Apri Sei', quit: 'Esci da Sei' },
};

export interface TrayActions {
  off(): void;
  open(): void;
  quit(): void;
}

let tray: Tray | null = null;
let shownIn: UiLanguage | null = null;

export function showTray(language: UiLanguage, on: TrayActions): void {
  if (tray && shownIn === language) return;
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
  shownIn = language;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: t.open, click: () => on.open() },
      { label: t.island, type: 'checkbox', checked: true, click: () => on.off() },
      { type: 'separator' },
      { label: t.quit, click: () => on.quit() },
    ]),
  );
}

export function hideTray(): void {
  tray?.destroy();
  tray = null;
  shownIn = null;
}
