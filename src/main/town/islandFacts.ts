/**
 * What the choice of their day (shared/townDay.ts) has to know about the island and about each of them (T845): what is really there, so
 * nobody waters a plant that does not exist, and what somebody likes and can do. All of it from what the app has already.
 */
import { DEFAULT_CHARACTER_UUIDS } from '../../shared/defaultCharacters';
import { hash, isDone, isPlanted, PARTS, plantOf, stageOf, TAGS, tasteOf, thingName, type Growth, type Kind } from '../../shared/grow';
import type { DayFact, Traits } from '../../shared/townDay';

/** Days of the island something counts as new, or as done lately. */
const LATELY = 3;
const bare = (thing: string): string => thing.replace(/^an? /, '');

/** `ids`: everybody who lives there now. */
export function factsNow(g: Growth, ids: readonly string[]): DayFact[] {
  const out: DayFact[] = [];
  const age = g.clock.age;
  for (const [spot, p] of Object.entries(g.ground)) {
    const plant = isPlanted(p) ? plantOf(p.plant) : undefined;
    // On the other lands nobody walks yet.
    if (!isPlanted(p) || !plant || !spot.startsWith('home:')) continue;
    out.push({ need: 'plant', name: plant.id, spot });
    const stage = stageOf(plant, age - p.since);
    if (stage > 0 && age - p.since - plant.stages[stage].day <= LATELY) out.push({ need: 'grown', name: plant.id, spot, fresh: true });
  }
  if (g.board.some((q) => q && isDone(q))) out.push({ need: 'quest', fresh: true });
  if ((g.finds.ore ?? 0) > 0) out.push({ need: 'find:ore', ...(g.last.world !== undefined && age - g.last.world <= LATELY ? { fresh: true } : {}) });
  for (const who of ids) {
    const home = g.homes[who];
    const has = [...Object.values(home?.slots ?? {}), ...(home?.yard ?? [])].filter((p) => PARTS.has(p.part));
    const fresh = has.filter((p) => p.by !== 'start' && age - p.since <= LATELY).sort((a, b) => b.since - a.since)[0];
    if (fresh) out.push({ need: 'home', who, name: bare(thingName(fresh.part, fresh.find)), fresh: true });
    for (const part of ['mailbox', 'cat']) if (has.some((p) => p.part === part)) out.push({ need: `part:${part}`, who });
    const did = (kind: Kind): boolean => (g.bonds[who]?.lately ?? []).some((l) => l.kind === kind && age - l.age <= LATELY);
    for (const kind of ['chess', 'draw'] as const) if (did(kind)) out.push({ need: `more:${kind}`, who, fresh: true });
  }
  return out;
}

/** Bodies without arms (renderer island/figure/spec.ts); an owl and a dragon have some once they wear something. */
const NO_ARMS: ReadonlySet<string> = new Set(['penguin', 'chick', 'ghost', 'slime', 'crab', 'fish']);
const WINGS: ReadonlySet<string> = new Set(['owl', 'dragon']);
/** Their figures are painted, whatever else is saved for them. */
const PAINTED: ReadonlySet<string> = new Set([DEFAULT_CHARACTER_UUIDS.sui, DEFAULT_CHARACTER_UUIDS.lyra]);
const CALM = /\b(calm\w*|quiet\w*|gentle|shy|soft|sleepy|lazy|patient|relax\w*|serious|reserved|stoic|dreamy)\b/g;
const LIVELY = /\b(lively|loud|energetic|playful|cheerful|bubbly|excit\w*|hyper\w*|bold|mischiev\w*|sporty|outgoing|chaotic|enthusias\w*)\b/g;

/** `look`: null while nobody has looked at their picture yet; then nothing is chosen that this body may not be able to do. */
export function traitsOf(id: string, o: { look: Record<string, unknown> | null; about: string }): Traits {
  // Asked with every turn, and nearly always the same.
  const key = `${JSON.stringify(o.look)} ${o.about}`;
  let was = known.get(id);
  if (was?.key !== key) known.set(id, (was = { key, traits: work(id, o) }));
  return was.traits;
}
const known = new Map<string, { key: string; traits: Traits }>();
function work(id: string, o: { look: Record<string, unknown> | null; about: string }): Traits {
  const being = (o.look?.being ?? {}) as Record<string, unknown>;
  const species = typeof being.species === 'string' ? being.species : '';
  const taste = tasteOf(id, o);
  const likes: string[] = [...TAGS].sort((a, b) => taste[b] - taste[a]).slice(0, 3).filter((t) => taste[t] > 0);
  const text = o.about.toLowerCase();
  const n = (re: RegExp): number => new Set(text.match(re) ?? []).size;
  const mouth = o.look?.mouth === 'grin' ? 1 : o.look?.mouth === 'stern' || o.look?.mouth === 'neutral' ? -1 : 0;
  likes.push((n(LIVELY) - n(CALM) || mouth || hash(id, 'mood') - 0.5) > 0 ? 'lively' : 'calm');
  return {
    likes,
    kind: being.kind === 'robot' ? 'robot' : species === 'ghost' ? 'ghost' : species ? 'animal' : 'person',
    arms: o.look !== null && !PAINTED.has(id) && !NO_ARMS.has(species) && !(WINGS.has(species) && !o.look.top),
  };
}
