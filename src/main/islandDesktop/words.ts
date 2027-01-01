/** What the system shows of the island on the desktop (T904): the menu beside the clock, one notice, one question. In all seven languages. */
import type { UiLanguage } from '../../shared/uiLanguage';

export const TRAY_TEXT: Record<UiLanguage, { island: string; open: string; update: string; quit: string }> = {
  en: { island: 'Show island on desktop', open: 'Open Sei', update: 'Restart to update', quit: 'Quit Sei' },
  zh: { island: '在桌面显示岛屿', open: '打开 Sei', update: '重启以更新', quit: '退出 Sei' },
  ja: { island: 'デスクトップに島を表示', open: 'Seiを開く', update: '再起動して更新', quit: 'Seiを終了' },
  ru: { island: 'Показывать остров на рабочем столе', open: 'Открыть Sei', update: 'Перезапустить и обновить', quit: 'Выйти из Sei' },
  'pt-BR': { island: 'Mostrar a ilha na área de trabalho', open: 'Abrir o Sei', update: 'Reiniciar para atualizar', quit: 'Sair do Sei' },
  es: { island: 'Mostrar la isla en el escritorio', open: 'Abrir Sei', update: 'Reiniciar para actualizar', quit: 'Salir de Sei' },
  it: { island: "Mostra l'isola sul desktop", open: 'Apri Sei', update: 'Riavvia per aggiornare', quit: 'Esci da Sei' },
};

/** Once, when the window is closed for the first time with the island on. */
export const NOTICE_TEXT: Record<UiLanguage, { title: string; body: string }> = {
  en: { title: 'Sei is still running', body: 'It stays open for the island on your desktop. To switch the island off, use the Sei icon next to the clock.' },
  zh: { title: 'Sei 仍在运行', body: '为了桌面上的岛屿，Sei 会继续运行。想关掉岛屿，请使用时钟旁边的 Sei 图标。' },
  ja: { title: 'Seiは動き続けています', body: 'デスクトップの島を表示するためです。島を消すには、時計の横にあるSeiのアイコンを使ってください。' },
  ru: { title: 'Sei продолжает работать', body: 'Sei остаётся открытым ради острова на рабочем столе. Убрать остров можно через значок Sei рядом с часами.' },
  'pt-BR': { title: 'O Sei continua aberto', body: 'Ele fica aberto por causa da ilha na área de trabalho. Para tirar a ilha, use o ícone do Sei ao lado do relógio.' },
  es: { title: 'Sei sigue abierto', body: 'Sigue abierto por la isla en el escritorio. Para quitar la isla, usa el icono de Sei junto al reloj.' },
  it: { title: 'Sei è ancora aperto', body: "Resta aperto per l'isola sul desktop. Per togliere l'isola, usa l'icona di Sei accanto all'orologio." },
};

/** Before a restart from that menu that would end something. The words of the "Update Sei" button's question. */
export const RESTART_TEXT: Record<UiLanguage, { title: string; body: string; yes: string; no: string }> = {
  en: { title: 'Restart to update?', body: 'Sei closes and reopens to finish the update, which ends what your companions are doing right now.', yes: 'Restart and update', no: 'Not now' },
  zh: { title: '要重启来更新吗？', body: 'Sei 会关闭并重新打开来完成更新，你的伙伴正在做的事会因此中断。', yes: '重启并更新', no: '暂时不用' },
  ja: { title: '再起動して更新しますか？', body: 'アップデートを完了するためにSeiが終了して再び開くので、コンパニオンが今していることは中断されます。', yes: '再起動して更新', no: 'あとで' },
  ru: { title: 'Перезапустить для обновления?', body: 'Sei закроется и откроется снова, чтобы завершить обновление, так что компаньоны прервут свои дела.', yes: 'Перезапустить и обновить', no: 'Не сейчас' },
  'pt-BR': { title: 'Reiniciar para atualizar?', body: 'O Sei fecha e abre de novo para concluir a atualização, o que interrompe o que seus companions estão fazendo agora.', yes: 'Reiniciar e atualizar', no: 'Agora não' },
  es: { title: '¿Reiniciar para actualizar?', body: 'Sei se cierra y se vuelve a abrir para terminar la actualización, así que se interrumpirá lo que estén haciendo tus compis.', yes: 'Reiniciar y actualizar', no: 'Ahora no' },
  it: { title: 'Riavviare per aggiornare?', body: "Sei si chiude e si riapre per completare l'aggiornamento, terminando le attività attuali dei personaggi.", yes: 'Riavvia e aggiorna', no: 'Non ora' },
};
