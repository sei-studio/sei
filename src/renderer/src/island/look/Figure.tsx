/** A made figure as a picture, whole or a part of it (T845). */
import React, { useLayoutEffect, useRef } from 'react';
import type { Look } from '../figure/look';
import type { Pixels } from '../figure/sheet';
import { pictureKept, pictureSoon } from '../figure/soon';
import type { Dir } from '../figure/types';
import { CROPS, type Crop } from './maker';

/** One standing figure. Keeps the last picture until the next one is there. */
export function Figure({ look, dir = 'f', crop = 'whole', className }: { look: Look; dir?: Dir; crop?: Crop; className?: string }): React.ReactElement {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const { x, y, w, h } = CROPS[crop];
  useLayoutEffect(() => {
    const show = (p: Pixels): void => ref.current?.getContext('2d')?.putImageData(new ImageData(p.data, p.width, p.height), -x, -y);
    const kept = pictureKept(look, dir);
    if (kept) return show(kept);
    return pictureSoon(look, dir, show);
  }, [look, dir, x, y]);
  return <canvas ref={ref} className={className} width={w} height={h} data-crop={crop} aria-hidden="true" />;
}
