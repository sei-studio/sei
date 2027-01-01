/** The player in the arch of the plan page: the light round them is their plan and what is left of it (T904). */
import React, { useMemo } from 'react';
import type { PlanTier } from '@shared/ipc';
import { useIslandStore } from '../../lib/stores/useIslandStore';
import { readLook } from '../figure/look';
import { Figure } from '../look/Figure';
import { PLAYER_FIGURE } from '../people';
import { assetUrl } from '../scene/assets';
import none from './art/you-none.png?url&no-inline';
import party from './art/you-party.png?url&no-inline';
import partyLow from './art/you-party-low.png?url&no-inline';
import quest from './art/you-quest.png?url&no-inline';
import questLow from './art/you-quest-low.png?url&no-inline';
import { LOW } from './left';
import styles from './PlanPage.module.css';

const LIGHT = { quest: [quest, questLow], party: [party, partyLow] } as const;

export function YouInArch({ plan, cells }: { plan: PlanTier; cells: number | null }): React.ReactElement {
  const saved = useIslandStore((s) => s.look);
  const look = useMemo(() => readLook(saved), [saved]);
  const light = plan === 'free' || !cells ? none : LIGHT[plan][cells <= LOW ? 1 : 0];
  return (
    <div className={styles.you} aria-hidden="true" data-plan-you={light === none ? 'none' : plan}>
      <div style={{ backgroundImage: `url("${light}")` }}>
        {look ? <Figure look={look} /> : <i style={{ backgroundImage: `url("${assetUrl(`people/${PLAYER_FIGURE}.png`)}")` }} />}
      </div>
    </div>
  );
}
