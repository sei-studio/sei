/** What one source tells about how a companion looks. Everything is optional: a source says only what it knows. */
import type { Look } from '../figure/look';

export type HairLength = 'none' | 'short' | 'chin' | 'long';

export interface Seen extends Look {
  /** Only the length is known (a picture); `hair` names the style. */
  hairLength?: HairLength;
  /** A mouth that only counts when nothing better is known. */
  mouthGuess?: Look['mouth'];
  /** The hair stands out in points. */
  spiky?: boolean;
  /** Not a person, or not one with a face to go by. */
  faceless?: boolean;
}

/** An RGBA picture. */
export interface Picture {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}
