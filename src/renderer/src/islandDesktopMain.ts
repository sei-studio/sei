/** Entry of the island's desktop page (island-desktop.html, T904). Without React: it is a picture and nothing else. */
import { DesktopIsland } from './island/desktop/page';

const bridge = window.seiRoomHost;
if (bridge) new DesktopIsland(document.body, bridge).start();
