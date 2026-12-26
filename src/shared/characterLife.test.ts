/** T806b: a generated companion's job and backstory, read back off her sheet. */
import { describe, it, expect } from 'vitest';
import { characterLife, renderCharacterLife } from './characterLife';

// Made up for this test.
const BACKSTORY =
  'Tamsin grew up above a lighthouse supply shop in Quillport. She learned to mend sails from her uncle.\n\nAt nineteen she moved to Harrow Bay and took over the chart room.';
const FLAT = BACKSTORY.replace(/\s+/g, ' ');

const tamsin = (over: { name?: string; source?: string | null; metadata?: Record<string, unknown>; sheet?: unknown } = {}) => ({
  name: over.name ?? 'Tamsin',
  persona: { source: over.source === undefined ? `Name: Tamsin\nBackstory: ${FLAT}\nQuirks: hums` : over.source },
  metadata: {
    soulcaster_sheet: 'sheet' in over ? over.sheet : { name: 'Tamsin', occupation: 'chart  keeper', backstory: BACKSTORY },
    ...over.metadata,
  },
});

describe('characterLife', () => {
  it('reads the job and the whole backstory off the sheet, on one line each', () => {
    expect(characterLife(tamsin())).toEqual({ occupation: 'chart keeper', backstory: FLAT });
  });

  it('accepts the clipped, double-spaced Backstory line of older personas', () => {
    const clipped = `Backstory: ${FLAT.replace('. She', '.  She').slice(0, 80)}…`;
    expect(characterLife(tamsin({ source: clipped }))?.backstory).toBe(FLAT);
  });

  it('is null once the player changed who she is', () => {
    expect(characterLife(tamsin({ source: 'Backstory: Tamsin was raised by wolves.' }))).toBeNull();
    expect(characterLife(tamsin({ source: `Backstory: ${FLAT} Then she became a pilot.` }))).toBeNull();
    expect(characterLife(tamsin({ source: 'A quiet girl who likes boats.' }))).toBeNull();
    expect(characterLife(tamsin({ name: 'Wren' }))).toBeNull();
    expect(characterLife(tamsin({ metadata: { prompt_mode: 'advanced' } }))).toBeNull();
  });

  it('is null without a usable sheet', () => {
    expect(characterLife({ name: 'Tamsin', persona: { source: 'x' } })).toBeNull();
    expect(characterLife(tamsin({ source: null }))).toBeNull();
    for (const sheet of [null, 'text', {}, { name: 'Tamsin', occupation: 'chart keeper', backstory: 7 }]) {
      expect(characterLife(tamsin({ sheet }))).toBeNull();
    }
  });

  it('is null for a sheet far longer than the generator writes', () => {
    const long = 'a'.repeat(2500);
    expect(characterLife(tamsin({ source: `Backstory: ${long}`, sheet: { name: 'Tamsin', occupation: '', backstory: long } }))).toBeNull();
    expect(characterLife(tamsin({ sheet: { name: 'Tamsin', occupation: long, backstory: BACKSTORY } }))).toBeNull();
  });
});

describe('renderCharacterLife', () => {
  it('names her, then gives the job and the story', () => {
    const text = renderCharacterLife('Tamsin', { occupation: 'chart keeper', backstory: FLAT });
    expect(text).toMatch(/^# YOUR LIFE\n.*told about you as Tamsin\..*\nYour work: chart keeper\nYour story: Tamsin grew up/);
  });

  it('leaves the work line out when the sheet has no job', () => {
    expect(renderCharacterLife('Tamsin', { occupation: '', backstory: FLAT })).not.toContain('Your work');
  });

  it('closes by keeping the player\'s job apart from hers', () => {
    const last = renderCharacterLife('Tamsin', { occupation: 'chart keeper', backstory: FLAT }).split('\n').at(-1)!;
    expect(last).toContain('they mean their own job');
    expect(last).toContain('If they have not told you what they do, you do not know it yet');
  });
});
