/**
 * Which look the quest book has (T904): these two and mark.ts are all there is to swap. Another one takes the same props (parts.ts) and never
 * touches the data (model.ts), the words (texts.ts) or where a quest leads (go.ts).
 */
export { NextBook as Book } from './next/NextBook';
export { PlateTitles as TitleWall } from './plates/PlateTitles';
