/**
 * The resting face of a companion from what is written about them. A face named in the text counts most, then the words for their temper.
 * A smile on somebody serious is worse than none on somebody cheerful: whoever is called both gets no answer here.
 */
import type { Look } from '../figure/look';

export type Mouth = NonNullable<Look['mouth']>;

/** How much is read, for the reason in words.ts. */
const MOST = 12_000;

/** Before the word, in the same sentence: then it says the opposite, or tells of a rare moment. */
const NOT = /\b(no|not|never|without|rare|rarely|seldom|hardly|barely|once|less|nothing|neither|nor|instead of|beneath|under|underneath|behind|used to)\b|n't\b/;
/** The different words of the text that are meant the way they stand there. */
function meant(text: string, what: RegExp): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(what)) if (!NOT.test(text.slice(Math.max(0, m.index - 48), m.index).split(/[.;:!?\n]/).at(-1)!)) out.add(m[0]);
  return out;
}

const FACE = '(?:face|expression|stare|look|gaze|demeanou?r)';
const NEVER = /\b(?:never|rarely|seldom|hardly(?: ever)?|barely|almost never|doesn't|does not|don't|do not) (?:ever |really |often )?(?:smiles?|smiling|grins?)\b/;
const STERN = new RegExp(`\\b(?:stern|stony|severe|grim|icy|cold|hard|harsh|sour|grumpy|serious|intimidating) ${FACE}\\b|\\bstone-?faced\\b|\\b(?:permanent|perpetual|constant|resting|habitual|usual|trademark) (?:scowl|frown|glare)\\b|\\balways (?:scowling|frowning|glaring)\\b`, 'g');
const BLANK = new RegExp(`\\b(?:flat|blank|neutral|unreadable|impassive|expressionless|deadpan|empty|calm|composed|bored|tired) ${FACE}\\b|\\bexpressionless\\b|\\bpoker face\\b`, 'g');
const GRIN = /\b(?:cocky|wide|toothy|easy|lopsided|crooked|mischievous|permanent|perpetual|constant|boyish|fanged|big|cheeky|trademark) grin\b|\bgrins (?:easily|often|a lot|constantly|all the time)\b|\b(?:always|constantly|forever) grinning\b/g;
const SMILE = /\b(?:always|constantly|forever) smil(?:ing|es)\b|\b(?:constant|easy|ready|warm|gentle|bright|sunny|perpetual|permanent|soft|polite|pleasant|cheerful|friendly|serene|kind|quick|trademark|sweet) smile\b|\b(?:warm|cheerful|friendly|gentle|bright|sunny|playful|mischievous|smiling) (?:face|expression)\b|\bsmiles? (?:easily|often|a lot|constantly|all the time)\b/g;

/** Tempers that show on a face at rest. A word with other uses only counts where it stands for a person. */
const HARD = /\b(?:stoic|stern|brooding|fierce|aloof|grim|gruff|harsh|grumpy|surly|sullen|severe|ruthless|intimidating|humou?rless|emotionless|stony|blunt|cold-hearted|cold-blooded|unsmiling|bitter)\b|\b(?:cold|icy)(?=[,.;]| and\b| but\b| exterior\b| towards?\b|$)/g;
/** These do not make a face stern, but they are no reason to smile. */
const DRY = /\b(?:dry|dry-witted|deadpan|sardonic|sarcastic|melanchol(?:y|ic)|gloomy|weary|monotone|serious|solemn|reserved|distant|detached|curt|terse|timid|anxious|depressed|cynical|existential|dread|lazy|bored)\b/g;
const GLAD = /\b(?:cheerful|cheery|sunny|bubbly|playful|gentle|friendly|upbeat|optimistic|energetic|enthusiastic|goofy|silly|easygoing|motherly|affectionate|jovial|jolly|lively|mischievous|cocky|carefree|cheeky|joyful|excitable|good-natured|good-humou?red|kindhearted|kind-hearted|warmhearted|warm-hearted|encouraging)\b|\bwarm(?=[,.;]| and\b| but\b| presence\b| personality\b| person\b|$)|\bkind(?=[,.;]| and\b| but\b| soul\b| person\b|$)/g;

/** A face named in the text. */
function named(t: string): Mouth | undefined {
  if (NEVER.test(t)) return 'stern';
  if (meant(t, STERN).size) return 'stern';
  if (meant(t, BLANK).size) return 'neutral';
  if (meant(t, GRIN).size) return 'grin';
  return meant(t, SMILE).size ? 'smile' : undefined;
}

export interface Told {
  /** What the text says about their face. */
  mouth?: Mouth;
  /** Too little to go against a portrait. */
  mouthGuess?: Mouth;
}

/**
 * `short` is about the person in a few words, so one word is enough. `long` is a whole card with all their moods in it: there a face has to
 * be named that fits the rest, or several hard words stand and not one glad one.
 */
export function restingFace(short: string, long = ''): Told {
  const plain = (t: string): string => t.slice(0, MOST).toLowerCase().replaceAll('\u2019', "'"),
    s = plain(short),
    l = plain(long),
    face = named(s),
    hard = meant(s, HARD).size,
    glad = meant(s, GLAD).size;
  if (face) return { mouth: face };
  if (hard && !glad) return { mouth: 'stern' };
  if (glad && !hard && !meant(s, DRY).size) return { mouth: 'smile' };
  const hardAll = hard + meant(l, HARD).size,
    gladAll = glad + meant(l, GLAD).size,
    later = named(l);
  if (later === 'neutral') return { mouth: hardAll > 1 && !gladAll ? 'stern' : 'neutral' };
  if (later && !(later === 'stern' ? gladAll : hardAll)) return { mouth: later };
  return hardAll > 1 && !gladAll ? { mouthGuess: 'stern' } : {};
}
