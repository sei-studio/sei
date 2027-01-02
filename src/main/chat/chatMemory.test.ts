/**
 * 261008: remember() on the chat surface. Typed chat and voice calls both
 * offer the chat-only CHAT_REMEMBER_TOOL (same schema as REMEMBER_TOOL, so
 * the dispatcher and honorRememberCalls see the same input), and the status
 * block ends with CHAT_MEMORY_CHECK only when the caller asks for it.
 */
import { describe, it, expect } from 'vitest';
import {
  buildSystemBlocks,
  chatSurfaceTools,
  CHAT_MEMORY_CHECK,
  CHAT_REMEMBER_TOOL,
  CHAT_SEARCH_CHECK,
  REMEMBER_TOOL,
  END_CALL_TOOL,
  LAUNCH_TOOL,
  VOICE_CALL_TEXT_LINE,
  callLineOrderNote,
} from './chatPrompts';
import { VOICE_CALL_PRIMER, VOICE_CALL_PRIMER_BASE, VOICE_CALL_SAY_FIRST } from '../../bot/brain/promptLibrary.js';
import { savedNoteMarker } from './transcript';
import type { OpenCallLine } from '../../shared/ipc';

const WEB = [{ name: 'search' }];

function blocks(over: Record<string, unknown> = {}) {
  return buildSystemBlocks({
    persona: { source: 'A cheerful friend.', expanded: '' },
    name: 'Sui',
    preferredName: 'Ouen',
    proactiveness: 1,
    punctuation: 'casual',
    memory: '',
    summary: '',
    knowledge: '',
    openWorldDetected: false,
    inGame: false,
    ...over,
  } as Parameters<typeof buildSystemBlocks>[0]);
}

describe('chatSurfaceTools', () => {
  it('offers remember on typed chat, without end_call', () => {
    const names = chatSurfaceTools(false, WEB).map((t) => (t as { name: string }).name);
    expect(names).toEqual(['launch', 'quit_game', 'remember', 'search']);
    expect(chatSurfaceTools(false, WEB)).toContain(CHAT_REMEMBER_TOOL);
  });

  it('offers end_call and remember on a voice call', () => {
    const tools = chatSurfaceTools(true, WEB);
    expect(tools[0]).toBe(LAUNCH_TOOL);
    expect(tools).toContain(END_CALL_TOOL);
    expect(tools).toContain(CHAT_REMEMBER_TOOL);
    expect(tools).not.toContain(REMEMBER_TOOL);
  });
});

describe('CHAT_REMEMBER_TOOL', () => {
  it('keeps the shared remember schema and name', () => {
    expect(CHAT_REMEMBER_TOOL.name).toBe('remember');
    expect(CHAT_REMEMBER_TOOL.input_schema).toBe(REMEMBER_TOOL.input_schema);
  });

  it('does not change the tool other surfaces use', () => {
    expect(CHAT_REMEMBER_TOOL.description).not.toBe(REMEMBER_TOOL.description);
  });
});

describe('memory check in the status block', () => {
  it('ends the last block with the memory check when memoryGuide is set', () => {
    const b = blocks({ memoryGuide: true });
    expect(b[b.length - 1].text.endsWith(`\n${CHAT_MEMORY_CHECK}`)).toBe(true);
  });

  it('is absent when memoryGuide is not set', () => {
    const b = blocks();
    expect(b.some((x) => x.text.includes(CHAT_MEMORY_CHECK))).toBe(false);
  });

  it('is absent on the game surface', () => {
    const b = blocks({ surface: 'game', memoryGuide: true });
    expect(b.some((x) => x.text.includes(CHAT_MEMORY_CHECK))).toBe(false);
  });

  it('carries the search check before it when searchGuide is set (261020)', () => {
    const b = blocks({ memoryGuide: true, searchGuide: true });
    const last = b[b.length - 1].text;
    expect(last.endsWith(`\n${CHAT_SEARCH_CHECK}\n${CHAT_MEMORY_CHECK}`)).toBe(true);
    expect(blocks().some((x) => x.text.includes(CHAT_SEARCH_CHECK))).toBe(false);
    expect(blocks({ surface: 'game', searchGuide: true }).some((x) => x.text.includes(CHAT_SEARCH_CHECK))).toBe(false);
  });

  it('is plain text with no em-dashes', () => {
    expect(CHAT_SEARCH_CHECK).not.toMatch(/—/);
    expect(CHAT_MEMORY_CHECK).not.toMatch(/—/);
    expect(CHAT_REMEMBER_TOOL.description).not.toMatch(/—/);
  });

  it('names the saved-note marker the way the transcript writes it', () => {
    expect(CHAT_MEMORY_CHECK).toContain(`${savedNoteMarker(['x']).split(': ')[0]}: ...]`);
  });
});

/**
 * 261010: a surface can add one line to the memory block's header. Backseat
 * uses it to say the notes are real-life facts, not things on the screen.
 */
describe('memoryNote', () => {
  const memText = (bs: Array<{ text: string }>) => bs.find((b) => b.text.includes('What you remember'))?.text ?? '';

  it('adds the note to the memory header, ahead of the notes', () => {
    const t = memText(blocks({ memory: '- Ouen has a dog called Mochi.', memoryNote: 'These are real-life facts.' }));
    expect(t).toContain('These are real-life facts.');
    expect(t.indexOf('These are real-life facts.')).toBeLessThan(t.indexOf('Mochi'));
  });

  it('leaves the header unchanged when no surface passes one', () => {
    const a = memText(blocks({ memory: '- note' }));
    const b = memText(blocks({ memory: '- note', memoryNote: '  ' }));
    expect(a).toBe(b);
    expect(a).not.toContain('undefined');
  });
});

/**
 * 261010: Backseat always speaks on a look, so it can leave the voice-call
 * primer's (silence) option out. Every other surface keeps it.
 */
describe('allowSilence', () => {
  const head = (over: Record<string, unknown>) => blocks({ voiceCall: true, ...over })[0].text as string;

  it('offers (silence) on a voice call by default', () => {
    expect(head({})).toContain('reply with exactly (silence)');
  });

  it('leaves it out when the surface says a reply is always due', () => {
    const t = head({ allowSilence: false });
    expect(t).toContain('[voice call]');
    expect(t).not.toContain('You do not have to answer every line');
    expect(t).not.toContain('reply with exactly (silence) and nothing else');
  });
});

/**
 * 261010: where the reply text is the spoken line and there is no say() tool,
 * the primer's say()-first sentence is swapped: Backseat, and since T871 every
 * call on the chat surface.
 */
describe('voiceSpeech', () => {
  const head = (over: Record<string, unknown>) => blocks({ voiceCall: true, ...over })[0].text as string;

  it('a game surface keeps the say()-first primer by default', () => {
    expect(head({ surface: 'game' })).toContain(VOICE_CALL_PRIMER);
    expect(VOICE_CALL_PRIMER).toBe(VOICE_CALL_PRIMER_BASE + VOICE_CALL_SAY_FIRST);
  });

  it('a chat call says the text is the line, alone or in a group', () => {
    for (const over of [{}, { voicePeers: ['Sui'] }]) {
      expect(head(over)).toContain(VOICE_CALL_PRIMER_BASE + VOICE_CALL_TEXT_LINE);
      expect(head(over)).not.toContain(VOICE_CALL_SAY_FIRST);
    }
  });

  it('tells a text surface its text is the line, with no say()', () => {
    const t = head({ surface: 'game', voiceSpeech: 'text' });
    expect(t).toContain(VOICE_CALL_PRIMER_BASE);
    expect(t).toContain(VOICE_CALL_TEXT_LINE);
    expect(t).not.toContain(VOICE_CALL_SAY_FIRST);
  });
});

describe('buildSystemBlocks persona placeholders (T111)', () => {
  it('fills {{user}} with the preferred name and {{char}} with the character name', () => {
    const persona = { source: '', expanded: '{{char}} met {{user}} in Reovano. {{USER}} is family.' };
    const text = blocks({ persona })[1].text;
    expect(text).toContain('You are Sui.\nSui met Ouen in Reovano. Ouen is family.');
    expect(text).not.toMatch(/\{\{/);
    // Stable across turns: same inputs, byte-identical cached persona block.
    expect(blocks({ persona })[1].text).toBe(text);
  });

  it('says "the player" when no preferred name is set', () => {
    const text = blocks({ persona: { source: '', expanded: 'You trust {{user}}.' }, preferredName: '' })[1].text;
    expect(text).toContain('You trust the player.');
  });
});

describe('groupCallNote (T871)', () => {
  it('names everybody on the call and says whose line a line is', () => {
    const t = blocks({ voiceCall: true, voicePeers: ['Marv', 'Lyra'] })[0].text as string;
    expect(t).toContain('the player and Marv and Lyra (3 of you companions, plus the player)');
    expect(t).toContain('when the player asks something of the whole group, answer for yourself');
    expect(t).toContain('something that sounds like your name');
  });

  it('keeps an open request of hers open, and leaves the others their lines (T871)', () => {
    const t = blocks({ voiceCall: true, voicePeers: ['Sui'] })[0].text as string;
    const open = t.indexOf('What the player asked of you earlier in the call stays yours until you have answered it or done it');
    const silent = t.indexOf('With nothing open for you, a line the player says to one of the others is answered by that one, and your reply is exactly (silence)');
    expect(open).toBeGreaterThan(-1);
    expect(silent).toBeGreaterThan(open);
    // The turn's own note says the same of it.
    const note = callLineOrderNote({ asked: 'after', first: 'Sui', answered: true, open: [{ text: 'come over here' }] });
    expect(note).toContain('You were still answering an earlier line of the player when it came. If that line asked something of you, it is still open: answer it or do it now.');
  });

  describe('the note of a turn that waited (T871)', () => {
    const START = "[The player's last line has the name Natsu in it, so Natsu was asked first. What Natsu said is above. ";
    const CHOICE = 'It is your turn now: answer if there is something for you to say or do, or write only (silence) and listen.]';
    const note = (open?: OpenCallLine[]): string => callLineOrderNote({ asked: 'after', first: 'Natsu', answered: true, ...(open ? { open } : {}) });
    const bye = { text: 'Bye Sui, talk later.', named: true };
    const job = { text: 'Sui, I got the job!', named: true };
    const rain = { text: "ugh, it's raining again" };

    it('nothing open: silence is a choice', () => {
      expect(note()).toBe(START + CHOICE);
      expect(note([])).toBe(START + CHOICE);
      expect(callLineOrderNote({ asked: 'first' })).toBe('[This line has your name in it, so you are asked first.]');
    });

    it('one line with her name open: it is quoted, and silence is not offered', () => {
      expect(note([bye])).toBe(
        START +
          'Before the last line the player said "Bye Sui, talk later.", with your name in it. You have not answered that yet, so it is still waiting for you. ' +
          'It is your turn now: answer the player on that, and if it asks you to do something, do it. Leave the last line to Natsu unless it asks something of you too.]',
      );
    });

    it('two of them: both, in order', () => {
      expect(note([bye, job])).toBe(
        START +
          'Before the last line the player said "Bye Sui, talk later." and then "Sui, I got the job!", with your name in them. You have not answered those yet, so they are still waiting for you. ' +
          'It is your turn now: answer the player on those, and if they ask you to do something, do it. Leave the last line to Natsu unless it asks something of you too.]',
      );
      expect(note([{ ...bye, begun: true }, job])).toContain('You have not finished answering those yet, so they');
    });

    it('open, but without her name or answered in part: a condition, and silence stays a choice', () => {
      const text = START + 'You were still answering an earlier line of the player when it came. If that line asked something of you, it is still open: answer it or do it now. ' + CHOICE;
      expect(note([rain])).toBe(text);
      expect(note([{ ...bye, begun: true }])).toBe(text);
    });

    it('one of each: both, and only hers is waiting for sure', () => {
      expect(note([rain, job])).toContain(
        'Before the last line the player said "ugh, it\'s raining again" and then "Sui, I got the job!". You have not answered those yet. ' +
          'What has your name in it is still waiting for you, and so is anything there that asks something of you. It is your turn now: ',
      );
      expect(note([rain, job])).not.toContain('(silence)');
    });
  });

  it('is absent on a call with one companion', () => {
    expect(blocks({ voiceCall: true })[0].text as string).not.toContain('[group call]');
  });
});
