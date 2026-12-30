/**
 * The small pictures over a companion's head (T845): a note at the fire, a
 * fish on the jetty, a heart. Pictures only: nothing here ever says a word.
 */
import React, { useEffect, useRef, useState } from 'react';
import type { TownIcon, TownSnapshot } from '@shared/town';
import { moveTo, useFollow, type Drawn } from './follow';
import type { IslandScene } from './sceneFactory';
import styles from './Island.module.css';

/** 11 by 11 squares. */
const PIXELS: Record<TownIcon, readonly string[]> = {
  note: ['....#######', '....#######', '....#.....#', '....#.....#', '....#.....#', '....#.....#', '.####..####', '#####.#####', '#####.#####', '.###...###.'],
  heart: ['.###...###.', '#####.#####', '###########', '###########', '###########', '.#########.', '..#######..', '...#####...', '....###....', '.....#.....'],
  fish: ['...........', '....####..#', '..######.##', '.##.#######', '###########', '###########', '.##########', '..######.##', '....####..#', '...........'],
  zzz: ['#######....', '....##.....', '...##......', '..##.......', '#######....', '.......####', '.........#.', '........#..', '.......####', '...........'],
  wave: ['...#.#.....', '..##.##.#..', '..##.##.##.', '#.##.##.##.', '##.#######.', '##########.', '.#########.', '..#######..', '..#######..', '...#####...'],
  laugh: ['...#####...', '.##.....##.', '.#.......#.', '#..#...#..#', '#.#.#.#.#.#', '#.........#', '#.#######.#', '.#.#####.#.', '.##.###.##.', '...#####...'],
};

function Icon({ name }: { name: TownIcon }): React.ReactElement {
  const d = PIXELS[name].flatMap((row, y) => [...row].map((c, x) => (c === '#' ? `M${x} ${y}h1v1h-1z` : ''))).join('');
  return (
    <svg viewBox="0 0 11 10" fill="currentColor" shapeRendering="crispEdges" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/** Now and then, each on their own time, so the town is not full of pictures. */
const EVERY_S = 15;
const SHOWN_S = 4;
function turnOf(id: string, seconds: number): boolean {
  let n = 0;
  for (const c of id) n = (n * 31 + c.charCodeAt(0)) % 9973;
  return (seconds + n) % EVERY_S < SHOWN_S;
}

/** One picture, kept over its head. */
function Over({ id, name, scene, drawn }: { id: string; name: TownIcon; scene: IslandScene; drawn: Drawn }): React.ReactElement {
  const ref = useRef<HTMLDivElement | null>(null);
  useFollow(() => {
    const el = ref.current;
    const p = scene.screenPos(id);
    if (!el) return;
    el.style.visibility = p ? '' : 'hidden';
    if (p) moveTo(el, p.x - el.offsetWidth / 2, p.y - el.offsetHeight - 4);
  }, drawn);
  return (
    <div ref={ref} className={styles.over} data-island-icon={name}>
      <Icon name={name} />
    </div>
  );
}

export interface TownIconsProps {
  town: TownSnapshot | null;
  gestures: Readonly<Record<string, TownIcon>>;
  scene: IslandScene;
  drawn: Drawn;
  /** The companion whose words stand over her now. */
  except: string | null;
}

export function TownIcons({ town, gestures, scene, drawn, except }: TownIconsProps): React.ReactElement {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const shown: [string, TownIcon][] = [];
  for (const [id, f] of Object.entries(town?.figures ?? {})) {
    if (id === except) continue;
    if (gestures[id]) shown.push([id, gestures[id]]);
    else if (f.icon && !f.walking && turnOf(id, now) && scene.where(id)?.moving === false) shown.push([id, f.icon]);
  }
  return (
    <>
      {shown.map(([id, name]) => (
        <Over key={id} id={id} name={name} scene={scene} drawn={drawn} />
      ))}
    </>
  );
}
