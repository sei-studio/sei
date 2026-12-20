import { describe, expect, it } from 'vitest';
import { createSentenceStream, splitSentences } from './sentenceStream';

/** Feed `text` in small deltas, taking every sentence as soon as it is complete. */
function streamAll(text: string, step = 3): { said: string[]; rest: string } {
  const st = createSentenceStream();
  const said: string[] = [];
  for (let i = 0; i < text.length; i += step) {
    for (const s of st.push(text.slice(i, i + step))) {
      said.push(s.text);
      st.take(s.end);
    }
  }
  return { said, rest: st.rest() };
}

describe('createSentenceStream (261220 backseat speed)', () => {
  it('hands over each finished sentence and keeps the last one for the end of the turn', () => {
    const r = streamAll('That shield is about to break. Are you pushing left or holding? I would hold.');
    expect(r.said).toEqual(['That shield is about to break.', 'Are you pushing left or holding?']);
    expect(r.rest).toBe('I would hold.');
  });

  it('a one-sentence reply is never streamed', () => {
    const r = streamAll('Nice dodge, that was close.');
    expect(r.said).toEqual([]);
    expect(r.rest).toBe('Nice dodge, that was close.');
  });

  it('a short lead-in rides with the sentence after it', () => {
    const r = streamAll('Oh. That boss has a second phase. Watch the arms.');
    expect(r.said).toEqual(['Oh. That boss has a second phase.']);
    expect(r.rest).toBe('Watch the arms.');
  });

  it('never splits a decimal number', () => {
    const r = streamAll('You have 1.5 hearts left, careful. Heal first.');
    expect(r.said).toEqual(['You have 1.5 hearts left, careful.']);
  });

  it('splits CJK stops with no space after them', () => {
    const r = streamAll('这个怪物比你想象的还要强很多。你最好先退到后面去回血。好吗', 2);
    expect(r.said).toEqual(['这个怪物比你想象的还要强很多。', '你最好先退到后面去回血。']);
    expect(r.rest).toBe('好吗');
  });

  it('untaken sentences come back on the next push, and rest() starts at the taken point', () => {
    const st = createSentenceStream();
    const first = st.push('First sentence here. Second sentence here. Third');
    expect(first.map((s) => s.text)).toEqual(['First sentence here.', 'Second sentence here.']);
    st.take(first[0].end);
    expect(st.taken()).toBe(first[0].end);
    const again = st.push(' one.');
    expect(again.map((s) => s.text)).toEqual(['Second sentence here.']);
    expect(st.rest()).toBe('Second sentence here. Third one.');
  });

  it('take() never moves backwards or past the text', () => {
    const st = createSentenceStream();
    const s = st.push('Hello there friend. More');
    st.take(s[0].end);
    st.take(2);
    st.take(10_000);
    expect(st.rest()).toBe('More');
  });
});

describe('splitSentences', () => {
  it('splits a whole text, the last sentence included', () => {
    expect(splitSentences('Nice block. Remember Sei likes parries. Okay go now.')).toEqual([
      'Nice block.',
      'Remember Sei likes parries.',
      'Okay go now.',
    ]);
    expect(splitSentences('Oh. That boss has a second phase. Go.')).toEqual(['Oh. That boss has a second phase.', 'Go.']);
    expect(splitSentences('That was a clean dodge. Go.')).toEqual(['That was a clean dodge.', 'Go.']);
    expect(splitSentences('  ')).toEqual([]);
  });
});
