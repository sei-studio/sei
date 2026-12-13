import { describe, expect, it } from 'vitest';
import { createFrameAges, frameAgeProps, noteFrameAge } from './frameAge';

describe('frame age at tick time (261213d, QA4 should-fix 8)', () => {
  it('reports the median and the worst per class, only for classes seen', () => {
    const a = createFrameAges();
    noteFrameAge(a, 'user', 1_000, 1_400);
    noteFrameAge(a, 'user', 2_000, 2_600);
    noteFrameAge(a, 'user', 3_000, 6_000);
    noteFrameAge(a, 'event', 5_000, 6_200);
    expect(frameAgeProps(a)).toEqual({
      frame_age_user_p50_ms: 600,
      frame_age_user_max_ms: 3_000,
      frame_age_event_p50_ms: 1_200,
      frame_age_event_max_ms: 1_200,
    });
  });

  it('ignores a missing capture time and never goes negative', () => {
    const a = createFrameAges();
    noteFrameAge(a, 'other', 0, 5_000);
    noteFrameAge(a, 'other', Number.NaN, 5_000);
    noteFrameAge(a, 'other', 6_000, 5_000);
    expect(frameAgeProps(a)).toEqual({ frame_age_other_p50_ms: 0, frame_age_other_max_ms: 0 });
  });
});
