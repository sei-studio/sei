/** One companion's square face, as in the party row (T845). */
import React from 'react';
import type { Character } from '@shared/characterSchema';
import { PixelPortrait } from '../components/PixelPortrait';
import { pickPalette } from '../lib/portraitPalettes';

export function Face({ who }: { who: Pick<Character, 'id' | 'name' | 'portrait_image'> }): React.ReactElement {
  const seed = who.id + who.name;
  return (
    <PixelPortrait
      seed={seed}
      palette={pickPalette(seed, 'dark')}
      portraitImage={who.portrait_image}
      size={56}
      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
    />
  );
}
