/**
 * KTANE bomb sheet (261115): the companion's own notes, applied from its
 * bomb_notes() calls. Pins the field cleaning (indicator shapes, ints, caps),
 * the module/new-bomb resets, and the note read back to it every turn.
 */
import { describe, expect, it } from 'vitest';
import { applyBombNotes, emptySheet, renderSheetNote, type KtaneSheet } from './ktaneSheet';

describe('applyBombNotes', () => {
  it('records edgework and reports which fields changed', () => {
    const r = applyBombNotes(emptySheet(), {
      serial: 'al5 qf2',
      batteries: '3',
      indicators: ['lit FRK', 'unlit CAR', { label: 'bob', lit: true }],
      ports: ['Parallel', 'RJ-45'],
      strikes: 1,
    });
    expect(r.sheet.serial).toBe('AL5QF2');
    expect(r.sheet.batteries).toBe(3);
    expect(r.sheet.indicators).toEqual([
      { label: 'FRK', lit: true },
      { label: 'CAR', lit: false },
      { label: 'BOB', lit: true },
    ]);
    expect(r.sheet.ports).toEqual(['Parallel', 'RJ-45']);
    expect(r.sheet.strikes).toBe(1);
    expect(r.changed).toEqual(['serial', 'batteries', 'indicators', 'ports', 'strikes']);
    expect(r.outcome).toBeNull();
  });

  it('reads the indicator label, never the word "lit" or "off"', () => {
    const r = applyBombNotes(emptySheet(), { indicators: ['LIT FRK', 'FRK off', 'SND: lit', 'lit', 'nonsense words'] });
    expect(r.sheet.indicators).toEqual([
      { label: 'FRK', lit: true },
      { label: 'FRK', lit: false },
      { label: 'SND', lit: true },
    ]);
  });

  it('reads an indicator however it is written (261227)', () => {
    const one = (v: unknown) => applyBombNotes(emptySheet(), { indicators: v }).sheet.indicators;
    const lit = [{ label: 'FRK', lit: true }];
    const off = [{ label: 'CAR', lit: false }];
    for (const v of ['FRK (lit)', 'FRK lit.', 'lit FRK', 'FRK: on', 'FRK=true', 'the FRK one is lit', { label: 'FRK', lit: true }, { label: 'frk', lit: 'yes' }, { label: 'FRK', lit: 'lit' }]) {
      expect(one([v]), JSON.stringify(v)).toEqual(lit);
    }
    for (const v of ['CAR off', 'not lit CAR', 'CAR not lit', "CAR isn't lit", 'unlit CAR', 'CAR: false', 'CAR (unlit)', { label: 'CAR', lit: false }, { label: 'CAR', lit: 'false' }, { label: 'unlit CAR' }]) {
      expect(one([v]), JSON.stringify(v)).toEqual(off);
    }
    // Several in one string, and a plain string instead of a list.
    const both = [...lit, ...off];
    for (const v of [['lit FRK, unlit CAR'], ['FRK lit CAR unlit'], 'FRK lit, CAR not lit', 'lit FRK and unlit CAR']) {
      expect(one(v), JSON.stringify(v)).toEqual(both);
    }
    expect(one('lit FRK, BOB')).toEqual([...lit, { label: 'BOB', lit: true }]);
  });

  it('an indicator with no word on its light is unknown, never unlit', () => {
    const s = applyBombNotes(emptySheet(), { indicators: ['FRK', { label: 'CAR' }] }).sheet;
    expect(s.indicators).toEqual([{ label: 'FRK', lit: null }, { label: 'CAR', lit: null }]);
    expect(renderSheetNote(s)).toContain('FRK (lit or unlit not known), CAR (lit or unlit not known)');
  });

  it('"none" is none, and words that name no indicator are not', () => {
    for (const v of [['none'], 'none', 'no indicators', []]) expect(applyBombNotes(emptySheet(), { indicators: v }).sheet.indicators, JSON.stringify(v)).toEqual([]);
    for (const v of [['something odd'], 'what', ['lit']]) expect(applyBombNotes(emptySheet(), { indicators: v }).sheet.indicators, JSON.stringify(v)).toBeNull();
  });

  it('a serial number: a letter O is a zero, and spelled-out ones keep all their characters', () => {
    const serial = (v: string) => applyBombNotes(emptySheet(), { serial: v }).sheet.serial;
    expect(serial('OL5QF2')).toBe('0L5QF2');
    expect(serial('A, L, 5, Q, F, 2')).toBe('AL5QF2');
    expect(serial('a-l-5 q-f-2.')).toBe('AL5QF2');
    expect(serial('...')).toBeNull();
  });

  it('a zero written as the word is one character', () => {
    for (const said of ['A L 5 oh F 2', 'AL5-Oh-F2', 'a l 5 zero f 2']) {
      expect(applyBombNotes(emptySheet(), { serial: said }).sheet.serial, said).toBe('AL50F2');
    }
    expect(applyBombNotes(emptySheet(), { serial: 'HA5HF2' }).sheet.serial).toBe('HA5HF2');
  });

  it('"new" sent again with the serial already written down does not wipe the bomb', () => {
    const one = applyBombNotes(emptySheet(), { bomb: 'defused' }).sheet;
    let s = applyBombNotes(one, { bomb: 'new', serial: 'KX7ZQ2' }).sheet;
    s = applyBombNotes(s, { batteries: 3 }).sheet;
    expect(applyBombNotes(s, { bomb: 'new', serial: 'KX7ZQ2', ports: [] })).toMatchObject({
      outcome: null,
      sheet: { bomb: 2, serial: 'KX7ZQ2', batteries: 3, ports: [] },
    });
  });

  it('an empty list means "none", which differs from not asked', () => {
    const r = applyBombNotes(emptySheet(), { indicators: [], ports: [] });
    expect(r.sheet.indicators).toEqual([]);
    expect(r.sheet.ports).toEqual([]);
    expect(renderSheetNote(r.sheet)).toContain('indicators: none');
    expect(renderSheetNote(emptySheet())).toContain('indicators: not asked yet');
  });

  it('drops out-of-range or junk values instead of throwing', () => {
    const r = applyBombNotes(emptySheet(), { batteries: -2, strikes: 'many', serial: 42, indicators: 7, ports: 'none' });
    expect(r.sheet).toEqual(emptySheet());
    expect(r.changed).toEqual([]);
  });

  it('moving to another module drops the old stage notes; the same module keeps them', () => {
    let s = applyBombNotes(emptySheet(), { module: 'Memory', memo: 'stage 1: pos 2 label 4' }).sheet;
    expect(s.module).toBe('memory');
    s = applyBombNotes(s, { module: 'memory' }).sheet;
    expect(s.memo).toBe('stage 1: pos 2 label 4');
    s = applyBombNotes(s, { module: 'maze' }).sheet;
    expect(s.module).toBe('maze');
    expect(s.memo).toBeNull();
  });

  it('caps the memo (a traced maze route fits, an essay does not)', () => {
    const route = '(1,6) up (1,5) up (1,4) right (2,4) right (3,4) down (3,5) right (4,5) up (4,4) right (5,4)';
    expect(applyBombNotes(emptySheet(), { memo: route }).sheet.memo).toBe(route);
    expect(applyBombNotes(emptySheet(), { memo: 'x'.repeat(5000) }).sheet.memo).toHaveLength(600);
  });

  it('solved moves the current module to the solved list', () => {
    let r = applyBombNotes(emptySheet(), { module: 'wires', memo: 'four wires' });
    r = applyBombNotes(r.sheet, { solved: true });
    expect(r.solvedModule).toBe('wires');
    expect(r.sheet.solved).toEqual(['wires']);
    expect(r.sheet.module).toBeNull();
    expect(r.sheet.memo).toBeNull();
  });

  it('a new bomb starts a clean sheet with the next number; defused keeps the sheet', () => {
    const full = applyBombNotes(emptySheet(), { serial: 'AB1CD2', batteries: 2, strikes: 2, module: 'keypad' }).sheet;
    const defused = applyBombNotes(full, { bomb: 'defused' });
    expect(defused.outcome).toBe('defused');
    expect(defused.sheet.serial).toBe('AB1CD2');
    const next = applyBombNotes(full, { bomb: 'new', serial: 'ZZ9ZZ9' });
    expect(next.outcome).toBe('new');
    expect(next.sheet).toEqual({ ...emptySheet(2), serial: 'ZZ9ZZ9' });
  });

  it('never mutates the previous sheet', () => {
    const prev = applyBombNotes(emptySheet(), { module: 'wires' }).sheet;
    const frozen = structuredClone(prev);
    applyBombNotes(prev, { solved: true, serial: 'AA1AA1' });
    expect(prev).toEqual(frozen);
  });
});

describe('a finished bomb (261227)', () => {
  const played = (): KtaneSheet =>
    applyBombNotes(emptySheet(), { serial: 'AB3CD4', batteries: 2, indicators: [], ports: ['parallel'], strikes: 2, module: 'keypad' }).sheet;
  const done = (): KtaneSheet => applyBombNotes(played(), { bomb: 'defused', solved: true }).sheet;

  it('is marked, and its facts are not read back as the next bomb\'s', () => {
    const s = done();
    expect(s.ended).toBe('defused');
    expect(s.serial).toBe('AB3CD4'); // the panel still shows it
    const note = renderSheetNote(s);
    expect(note).toContain('bomb 1 is over: defused');
    expect(note).not.toContain('AB3CD4');
    expect(note).not.toContain('strikes: 2');
  });

  it('the first fact of the next bomb starts it clean, with no bomb: "new"', () => {
    for (const fact of [{ serial: 'KX7ZQ2' }, { batteries: 2 }, { indicators: ['lit FRK'] }, { ports: [] }, { module: 'wires' }, { memo: '4 wires' }]) {
      const r = applyBombNotes(done(), fact);
      expect(r.outcome, JSON.stringify(fact)).toBe('new');
      expect(r.sheet).toMatchObject({ bomb: 2, ended: null, strikes: 0, solved: [] });
      expect(r.sheet.serial).toBe('serial' in fact ? 'KX7ZQ2' : null);
    }
  });

  it('an outcome is reported once; the other one corrects it quietly', () => {
    const again = applyBombNotes(done(), { bomb: 'defused' });
    expect(again).toMatchObject({ outcome: null, corrected: null });
    expect(again.sheet).toEqual(done());
    const other = applyBombNotes(done(), { bomb: 'exploded' });
    expect(other).toMatchObject({ outcome: null, corrected: 'exploded' });
    expect(other.sheet).toMatchObject({ bomb: 1, ended: 'exploded', serial: 'AB3CD4' });
  });

  it('what is said about the finished bomb stays with it', () => {
    for (const late of [{ strikes: 3 }, { solved: true }, { module: 'wires', solved: true }, { serial: 'AB3CD4', batteries: 3 }]) {
      const r = applyBombNotes(done(), late);
      expect(r.outcome, JSON.stringify(late)).toBeNull();
      expect(r.sheet).toMatchObject({ bomb: 1, ended: 'defused', serial: 'AB3CD4' });
    }
  });

  it('a late word about the old bomb does not wipe the one that is running', () => {
    const next = applyBombNotes(done(), { serial: 'KX7ZQ2', batteries: 1 }).sheet;
    for (const late of [{ bomb: 'new' }, { bomb: 'defused' }, { bomb: 'exploded' }, { bomb: 'new', serial: 'KX7ZQ2' }]) {
      const r = applyBombNotes(next, late);
      expect(r.outcome, JSON.stringify(late)).toBeNull();
      expect(r.sheet).toMatchObject({ bomb: 2, ended: null, serial: 'KX7ZQ2', batteries: 1 });
    }
    // "new" first, then the outcome: nothing on bomb 2 yet, so it is about bomb 1.
    const fresh = applyBombNotes(done(), { bomb: 'new' }).sheet;
    expect(applyBombNotes(fresh, { bomb: 'exploded' })).toMatchObject({ outcome: null, sheet: { bomb: 2, ended: null } });
    // "new" twice does not count a bomb nobody played.
    expect(applyBombNotes(fresh, { bomb: 'new' })).toMatchObject({ outcome: null, sheet: { bomb: 2 } });
  });

  it('the ending said again with facts stays on the finished bomb', () => {
    const facts = { batteries: 2, strikes: 1, ports: ['parallel'], module: 'keypad', memo: 'all done' };
    for (const bomb of ['defused', 'exploded']) {
      const once = applyBombNotes(played(), { bomb, ...facts });
      expect(once.outcome).toBe(bomb);
      const twice = applyBombNotes(once.sheet, { bomb, ...facts });
      expect(twice).toMatchObject({ outcome: null, corrected: null, sheet: { bomb: 1, ended: bomb } });
      // And the next bomb still starts clean after it.
      expect(applyBombNotes(twice.sheet, { serial: 'KX7ZQ2' })).toMatchObject({
        outcome: 'new',
        sheet: { bomb: 2, serial: 'KX7ZQ2', batteries: null, ports: null, strikes: 0, module: null },
      });
    }
    // The other ending with facts is a correction, not a bomb of its own.
    expect(applyBombNotes(done(), { bomb: 'exploded', ...facts })).toMatchObject({ outcome: null, corrected: 'exploded', sheet: { bomb: 1 } });
  });

  it('a second bomb that ends the same way is counted', () => {
    // Its serial, then nothing noted until it is over some minutes later.
    const next = applyBombNotes(done(), { serial: 'KX7ZQ2', batteries: 1 }).sheet;
    expect(applyBombNotes(next, { bomb: 'defused' }, 180_000)).toMatchObject({ outcome: 'defused', sheet: { bomb: 2, ended: 'defused' } });
    expect(applyBombNotes(next, { bomb: 'new' }, 180_000)).toMatchObject({ outcome: 'new', sheet: { bomb: 3, serial: null } });
    // The same words in the next breath are about the first one.
    expect(applyBombNotes(next, { bomb: 'defused' }, 15_000)).toMatchObject({ outcome: null, sheet: { bomb: 2, ended: null } });
    // Another serial is another bomb even with the old ending still on the call.
    // The ending is not taken: marking a running bomb over would lose its facts.
    expect(applyBombNotes(done(), { bomb: 'defused', serial: 'KX7ZQ2' })).toMatchObject({
      outcome: 'new',
      sheet: { bomb: 2, serial: 'KX7ZQ2', ended: null, batteries: null },
    });
  });

  it('another serial number minutes later is another bomb, though nobody said the last one was over', () => {
    const r = applyBombNotes(played(), { serial: 'ZX1QF7' }, 300_000);
    expect(r.outcome).toBe('new');
    expect(r.sheet).toMatchObject({ bomb: 2, serial: 'ZX1QF7', batteries: null, indicators: null, ports: null, strikes: 0, module: null, ended: null });
    // The late word about the old one does not end it.
    expect(applyBombNotes(r.sheet, { bomb: 'exploded' }, 10_000)).toMatchObject({ outcome: null, sheet: { bomb: 2, ended: null } });
  });

  it('a serial number put right keeps everything else, whenever it happens', () => {
    // One letter, three letters, one heard twice and one missed, a part of it.
    for (const serial of ['AB3CT4', 'EP3TD4', 'AAB3C4', 'AB3', 'AB3CD44']) {
      const r = applyBombNotes(played(), { serial }, 300_000);
      expect(r.outcome, serial).toBeNull();
      expect(r.sheet, serial).toMatchObject({ bomb: 1, serial, batteries: 2, strikes: 2, module: 'keypad' });
    }
    // Any change at all in the first minute, and a serial that comes with the ending.
    expect(applyBombNotes(played(), { serial: 'ZX1QF7' }, 30_000)).toMatchObject({ outcome: null, sheet: { bomb: 1, batteries: 2 } });
    expect(applyBombNotes(played(), { bomb: 'defused', serial: 'ZX1QF7' }, 300_000)).toMatchObject({ outcome: 'defused', sheet: { bomb: 1 } });
  });

  it('a running bomb still ends, and is still replaced on "new"', () => {
    let s = applyBombNotes(done(), { serial: 'KX7ZQ2' }).sheet;
    s = applyBombNotes(s, { batteries: 1 }).sheet;
    expect(applyBombNotes(s, { bomb: 'exploded' })).toMatchObject({ outcome: 'exploded', sheet: { bomb: 2, ended: 'exploded' } });
    expect(applyBombNotes(s, { bomb: 'new' })).toMatchObject({ outcome: 'new', sheet: { bomb: 3, serial: null, batteries: null } });
    // Right after an automatic start, another serial is another bomb.
    const auto = applyBombNotes(done(), { serial: 'KX7ZQ2', batteries: 1 }).sheet;
    expect(applyBombNotes(auto, { bomb: 'new', serial: 'ZZ9ZZ9' })).toMatchObject({ outcome: 'new', sheet: { bomb: 3, serial: 'ZZ9ZZ9', batteries: null } });
    // The very first bomb can end with nothing noted on it.
    expect(applyBombNotes(emptySheet(), { bomb: 'exploded' }).outcome).toBe('exploded');
  });
});

describe('renderSheetNote', () => {
  it('reads the notes back with the serial facts the rules key on', () => {
    const s = applyBombNotes(emptySheet(), {
      serial: 'AL5QF2',
      batteries: 1,
      indicators: ['lit FRK'],
      module: 'button',
      memo: 'blue abort',
    }).sheet;
    const note = renderSheetNote(s);
    expect(note).toContain('[your bomb notes, bomb 1]');
    // 261227: she reads the vowel and the last digit off it herself.
    expect(note).toContain('serial: AL5QF2. batteries: 1.');
    expect(note).not.toMatch(/vowel|last digit/);
    expect(note).toContain('lit FRK');
    expect(note).toContain('working on: button. your notes: blue abort');
    expect(note).toContain('ports: not asked yet');
  });
});
