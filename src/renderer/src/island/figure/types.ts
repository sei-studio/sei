/** Shared types of the figure drawing. */
import type { Layer } from './grid';

export type RGB = [number, number, number];
/** The drawn sides; 's' is drawn facing right and mirrored for left. */
export type Side = 'f' | 's' | 'b';
export type Dir = 'f' | 'l' | 'r' | 'b';
export type PoseKind = 'stand' | 'idle' | 'walk' | 'sit' | 'carry' | 'hands' | 'hold' | 'sithold';

export interface Pose {
  kind: PoseKind;
  f: number;
  /** The whole body moves down by this many pixels. */
  bob: number;
  sway: number;
  la: number;
  lb: number;
  aa: number;
  ab: number;
  sa: [number, number];
  sb: [number, number];
  ha: [number, number];
  hb: [number, number];
  sit: boolean;
  carry: boolean;
  /** Arms as for the box, without it. */
  bare?: boolean;
  /** The near hand in front with something small, or both together in the lap. */
  hold?: boolean;
  lap?: boolean;
  /** Those hands this many pixels higher. */
  up?: number;
  blink: boolean;
  ph?: number;
}

/** Which material each group of characters in a painted part becomes. */
export interface Mats {
  main: string;
  sec: string;
  met: string;
  gls: string;
}

/** Everything about one figure, ready to draw. Numbers are flags unless said otherwise. */
export interface Spec {
  /** Colours by material, '#rrggbb'. */
  c: Record<string, string | undefined>;
  /** Extra height, in pixels; negative is taller. */
  h?: number;
  masc?: boolean;
  age?: string;
  build?: string;
  mouth?: string;
  eyes?: string;
  head_type?: string;
  brows?: boolean;
  beard?: string;
  hair?: string | null;
  hairBack?: string | null;
  hairMix?: string;
  halfLoose?: number;
  shortTie?: number;
  ears?: string | null;
  hatEars?: number;
  noears?: number;
  horns?: string | null;
  tail?: string;
  tailRings?: number;
  wings?: string;
  hat?: string;
  deco?: string[];
  glasses?: string;
  faceItem?: string;
  neckItem?: string;
  hoodDown?: boolean;
  top?: string;
  sleeve?: string;
  sleeveMat?: string;
  neck?: string;
  print?: string;
  wide?: number;
  belt?: number;
  bib?: number;
  check?: number;
  varsity?: number;
  collarTie?: boolean;
  gloves?: number;
  bottom?: string;
  hem?: number | boolean;
  ownSkirt?: number;
  trousers?: number;
  legwear?: number;
  shoes?: string;
  cape?: string;
  apron?: string;
  held?: string;
  freckles?: number;
  plaster?: number;
  blush?: number;
  // not a person
  head?: string | null;
  whole?: string;
  boxy?: boolean;
  skull?: number;
  marking?: string;
  mane?: number;
  noHorn?: boolean;
}

export type Expression = 'neutral' | 'happy' | 'sleepy' | 'sad' | 'surprised' | 'shy';

/** What every part of the drawing gets to see. */
export interface Ctx {
  spec: Spec;
  d: Side;
  left: boolean;
  P: Pose;
  face: Expression;
}

/** How a layer is put on what lies below it. */
export interface PutOptions {
  line?: number | null;
  shade?: boolean;
  lineMat?: string | null;
  only?: string[] | null;
}
export type Put = Layer | { l: Layer; o?: PutOptions } | null | undefined;

/** Tones per material: 0 outline, 1 deep, 2 shadow, 3 base, 4 light, 5 shine, 6 soft inner line. */
export type Palette = Record<string, RGB[]>;
/** One drawn cell, RGBA. */
export interface Cell {
  px: Uint8Array;
  w: number;
  h: number;
}
