/**
 * The two text sizes of the island home (T845), and its plain letters.
 *
 * The app's pages set their font sizes in about ninety style files, from 9 to
 * 46 px. On the island every text has one of two sizes. In a build that offers
 * the island this plugin turns `font-size: 13px` into
 * `font-size: var(--isl-s, 13px)`, and from 18 px on into
 * `var(--isl-l, 18px)`. Capital letters by style and wide letter spacing,
 * which the island does not have either, get the same treatment. Only
 * src/island/look.css gives those names a value, so everywhere else, the
 * classic home first of all, what stands after the comma is used, as written.
 * Builds without the flag are not touched at all.
 *
 * A part that has to keep its own type sets them to `initial` (look.css).
 */

const PLAIN = /^(\d*\.?\d+)px$/;
/** From here on it is a title. */
const TITLE_PX = 18;
/** Bigger than any title: numbers and words that are a picture by themselves. */
const PICTURE_PX = 34;

/** The value `font-size` gets, or null when it stays as it is. */
export function islandFontSize(value) {
  const px = Number(PLAIN.exec(value.trim())?.[1]);
  if (!px || px > PICTURE_PX) return null;
  return `var(${px < TITLE_PX ? '--isl-s' : '--isl-l'}, ${px}px)`;
}

/** Letter spacing from here on is a style of its own. */
const WIDE_EM = 0.03;

export function islandSpacing(value) {
  const em = Number(/^(\d*\.?\d+)em$/.exec(value.trim())?.[1]);
  return em >= WIDE_EM ? `var(--isl-spacing, ${value})` : null;
}

/** PostCSS plugin. */
export function islandType() {
  return {
    postcssPlugin: 'sei-island-type',
    Declaration: {
      'font-size': (decl) => {
        const value = islandFontSize(decl.value);
        if (value) decl.value = value;
      },
      'letter-spacing': (decl) => {
        const value = islandSpacing(decl.value);
        if (value) decl.value = value;
      },
      'text-transform': (decl) => {
        if (decl.value === 'uppercase') decl.value = 'var(--isl-case, uppercase)';
      },
    },
  };
}
islandType.postcss = true;
