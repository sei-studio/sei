/**
 * The tour of the island (T904). Sui walks from place to place, her portrait and her small figure are next to her words in every step, and
 * the rest of the town is darker. Nothing is locked: the town and every button work as always, and whatever is opened puts the tour away
 * until the town is back. So a step can always be left, whatever fails behind it. Steps: tourSteps.ts.
 */
import React, { useEffect, useRef } from 'react';
import type { Character } from '@shared/characterSchema';
import { DEFAULT_CHARACTER_UUIDS } from '@shared/defaultCharacters';
import { useT } from '../../lib/i18n';
import { TOUR_DONE, useIslandStore } from '../../lib/stores/useIslandStore';
import { useUiStore } from '../../lib/stores/useUiStore';
import { Face } from '../Face';
import { moveTo, useFollow, type Drawn, type Rect } from '../follow';
import { IslandIcon } from '../IslandIcon';
import { focusLost } from '../keys';
import { assetUrl } from '../scene/assets';
import type { IslandScene } from '../sceneFactory';
import { openTerminal, openWorld } from '../townActions';
import { boxLight, light, stepAfter, STEPS, tourSpot, tourStep, type TourStep } from './tourSteps';
import { trackPart } from './track';
import island from '../Island.module.css';
import styles from './Hud.module.css';

export const GUIDE = DEFAULT_CHARACTER_UUIDS.sui;

/** The step the player is in. `free`: nothing lies over the town, and it is awake. */
export function useTour(free: boolean): TourStep | null {
  const seen = useIslandStore((s) => s.seen);
  const noteSeen = useIslandStore((s) => s.noteSeen);
  const i = tourStep(seen);
  const step = i === null ? null : STEPS[i];
  const open = useOpen();
  const id = step?.id;
  // Begun is written down at once: from here on it only goes on.
  useEffect(() => {
    if (!free || !id) return;
    if (seen?.tour !== id) noteSeen((was) => ({ ...was, tour: id }));
    trackPart('tour', 'opened', { what: id });
  }, [free, id]);
  // The player did it instead of reading on.
  const did = step !== null && seen?.tour === step.id && open !== null && step.doneBy?.includes(open) === true;
  useEffect(() => {
    if (!did || i === null) return;
    trackPart('tour', 'used', { what: STEPS[i].id });
    noteSeen((was) => ({ ...was, tour: stepAfter(i) }));
  }, [did, i, noteSeen]);
  return step;
}

/** What the player opened last, by its kind. */
function useOpen(): string | null {
  const box = useIslandStore((s) => s.box?.kind ?? null);
  const view = useUiStore((s) => (s.view.kind === 'home' && s.homeTab !== 'world' ? null : s.view.kind));
  const modal = useUiStore((s) => s.modal?.kind ?? null);
  return modal ?? box ?? view;
}

type T = ReturnType<typeof useT>;
/** `here`: she lives here. If not, she shows the way, and the companions who do are the ones to talk to. */
function wordsOf(t: T, id: string, name: string, here: boolean): string {
  switch (id) {
    case 'hello':
      return t("Hi, I'm {name}! This whole island is yours. Come on, I'll show you around.", { name });
    case 'talk':
      return here ? t('You can write to us or call us, any time. Chat and Call are down here.') : t('You can write to everyone who lives here or call them, any time. Chat and Call are down here.');
    case 'terminal':
      return t('New companions arrive at the Terminal. Meet the ones other people made, or create your own!');
    case 'workshop':
      return t('Companions you made can look and sound different any time. You change that here, in the workshop.');
    case 'backseat':
      return here ? t('Press Call and turn on Backseat. Then I see your screen and talk along while you play!') : t('Press Call and turn on Backseat. Then your companion sees your screen and talks along while you play!');
    case 'play':
      return t('The Portal takes us into big games, like Minecraft. In the Arcade we play small ones right here.');
    case 'guild':
      return t('Last stop, the guild. The quests are here: what we could do next, and what we did already!');
    default:
      return t("That's the island! If you forget what a place is for, press the question mark up there.");
  }
}

export interface TourProps {
  step: TourStep;
  party: readonly Character[];
  partyFull: boolean;
  scene: IslandScene;
  drawn: Drawn;
}

export function Tour({ step, party, partyFull, scene, drawn }: TourProps): React.ReactElement {
  const t = useT();
  const noteSeen = useIslandStore((s) => s.noteSeen);
  const ref = useRef<HTMLElement | null>(null);
  const next = useRef<HTMLButtonElement | null>(null);
  const inner = useRef<SVGPathElement | null>(null);
  const outer = useRef<SVGPathElement | null>(null);
  const side = useRef<string | undefined>(undefined);
  // She may have left the party; the tour is hers all the same.
  const sui = party.find((c) => c.id === GUIDE);
  const name = sui?.name ?? 'Sui';
  const at = STEPS.indexOf(step);

  useEffect(() => {
    side.current = undefined;
    // Not out of a field the player is typing in.
    if (focusLost() || ref.current?.contains(document.activeElement)) next.current?.focus({ preventScroll: true });
  }, [step]);

  useFollow(() => {
    const el = ref.current;
    const town = el?.parentElement;
    if (!el || !town) return;
    const from = town.getBoundingClientRect();
    const rectOf = (q: string): Rect[] =>
      [...town.querySelectorAll(q)].map((b) => {
        const r = b.getBoundingClientRect();
        return { left: r.left - from.left, top: r.top - from.top, right: r.right - from.left, bottom: r.bottom - from.top };
      });
    const roofs = scene.buildingRects();
    const places = step.lit.flatMap((id) => roofs.filter((b) => b.id === id));
    const head = scene.screenPos(GUIDE);
    const foot = scene.screenPos(GUIDE, 'foot');
    const her: Rect[] = sui && head && foot ? [{ left: head.x - 28, right: head.x + 28, top: head.y - 8, bottom: foot.y + 12 }] : [];
    const keys = (step.keys ?? []).flatMap((k) => rectOf(`[data-hud] [data-key="${k}"]`));
    const size = { w: town.clientWidth, h: town.clientHeight };
    const p = tourSpot(size, { w: el.offsetWidth, h: el.offsetHeight }, [...places, ...her, ...keys], rectOf('[data-hud]'), side.current);
    side.current = p.side;
    moveTo(el, p.x, p.y);
    const path = (more: number): string => [...places, ...her].map((r) => light(r, more)).join('') + keys.map((r) => boxLight(r, more / 2)).join('');
    for (const [e, more] of [
      [inner.current, 0],
      [outer.current, 16],
    ] as const) {
      const d = path(more);
      if (e && e.getAttribute('d') !== d) e.setAttribute('d', d);
    }
  }, drawn);

  const end = (how: 'closed' | 'used'): void => {
    trackPart('tour', how, { what: step.id });
    noteSeen((was) => ({ ...was, tour: TOUR_DONE }));
  };
  const last = at === STEPS.length - 1;
  return (
    <>
      <svg className={styles.dark} aria-hidden="true" shapeRendering="crispEdges">
        <mask id="island-tour-inner">
          <rect width="100%" height="100%" fill="#fff" />
          <path ref={inner} />
        </mask>
        <mask id="island-tour-outer">
          <rect width="100%" height="100%" fill="#fff" />
          <path ref={outer} />
        </mask>
        <rect width="100%" height="100%" mask="url(#island-tour-inner)" />
        <rect width="100%" height="100%" mask="url(#island-tour-outer)" />
      </svg>
      <section ref={ref} className={`${styles.panel} ${styles.tour}`} aria-label={t('Tour of the island')} data-island-tour={step.id}>
        <div className={styles.tourSay}>
          <div className={styles.tourWho} aria-hidden="true">
            {sui ? <Face who={sui} /> : <img src="./img/onboard/sui-stand.png" alt="" draggable={false} />}
            <i style={{ backgroundImage: `url("${assetUrl('people/sui.png')}")` }} />
          </div>
          <p role="status">
            <b>{name}</b>
            {wordsOf(t, step.id, name, sui !== undefined)}
          </p>
        </div>
        {step.id === 'terminal' ? (
          <div className={styles.tourRows}>
            <button type="button" onClick={openWorld}>
              <IslandIcon name="meet" />
              <span>{t("Meet other people's companions")}</span>
            </button>
            <button type="button" onClick={() => openTerminal(partyFull)}>
              <IslandIcon name="plus" />
              <span>{t('Create your own')}</span>
            </button>
          </div>
        ) : null}
        <div className={styles.tourBar}>
          <span className={styles.squares} role="img" aria-label={t('Step {n} of {all}', { n: at + 1, all: STEPS.length })}>
            {STEPS.map((s, i) => (
              <i key={s.id} data-is={i < at ? 'done' : i === at ? 'now' : undefined} />
            ))}
          </span>
          {last ? null : (
            <button type="button" className={styles.skip} onClick={() => end('closed')} data-tour-skip>
              {t('Skip tour')}
            </button>
          )}
          <button
            ref={next}
            type="button"
            className={`${island.main} ${styles.go}`}
            onClick={() => (last ? end('used') : noteSeen((was) => ({ ...was, tour: stepAfter(at) })))}
            data-tour-next
          >
            {at === 0 ? t('Show me') : last ? t('Done') : t('Next')}
          </button>
        </div>
      </section>
    </>
  );
}
