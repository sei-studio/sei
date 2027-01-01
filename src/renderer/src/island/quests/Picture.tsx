/** A pixel drawing that fills its box and keeps its spot in sight (T904). */
import React from 'react';
import { placed, type Pic } from './pictures';
import { useSize } from '../useSize';
import styles from './quests.module.css';

export function Picture({ pic, small, children }: { pic: Pic; small?: boolean; children?: React.ReactNode }): React.ReactElement {
  const [ref, box] = useSize();
  const at = placed(pic, box, small);
  return (
    <div ref={ref} className={styles.picture}>
      <img src={pic.src} alt="" draggable={false} style={{ width: at.w, height: at.h, left: at.x, top: at.y, imageRendering: at.scale < 1 ? 'auto' : undefined }} />
      {children}
    </div>
  );
}
