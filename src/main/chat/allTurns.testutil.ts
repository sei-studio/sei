/**
 * One small conversation that runs every kind of chat turn once, and the
 * requests of it as readable lines (T845). For chatService.town.test.ts, which
 * compares them with testdata/turns-without-town.txt.
 */
import { setCallActive } from '../voice/callState';
import type { sendChatMessage, sendCompanionVoiceTurn, sendVoiceGreetingTurn, sendVoiceIdleTurn } from './chatService';

export interface TurnFns {
  sendChatMessage: typeof sendChatMessage;
  sendVoiceGreetingTurn: typeof sendVoiceGreetingTurn;
  sendCompanionVoiceTurn: typeof sendCompanionVoiceTurn;
  sendVoiceIdleTurn: typeof sendVoiceIdleTurn;
}
/** Two typed turns, one on a call, her greeting, her answer to Pip, and a line in the silence. */
export const TURN_KINDS = ['typed', 'typed again', 'on a call', 'greeting', 'answer to a companion', 'silence'] as const;

export async function allTurns(f: TurnFns, characterId: string): Promise<void> {
  const deps = { getLanState: () => ({ kind: 'closed' as const }), summon: async () => undefined, leaveGame: () => {} } as Parameters<typeof sendChatMessage>[1];
  await f.sendChatMessage({ characterId, text: 'hi there' }, deps);
  await f.sendChatMessage({ characterId, text: 'and you?' }, deps);
  setCallActive(characterId, true);
  await f.sendChatMessage({ characterId, text: 'on the call now', voiceCall: true }, deps);
  await f.sendVoiceGreetingTurn(characterId, [], { plan: null });
  await f.sendCompanionVoiceTurn(characterId, { speakerName: 'Pip', text: 'did you see that?', peers: ['Pip'] });
  await f.sendVoiceIdleTurn(characterId, 30, ['Pip']);
  setCallActive(characterId, false);
}

/** Every text once, then each request with the numbers of its texts, so that a change is easy to see in a diff. */
export function turnsAsText(requests: unknown[]): string {
  const texts: string[] = [];
  const nr = (s: string): string => {
    let i = texts.indexOf(s);
    if (i < 0) i = texts.push(s) - 1;
    return `<text ${i}>`;
  };
  const rows = requests.map((r, i) => `== ${TURN_KINDS[i]}\n${JSON.stringify(r, (_k, v) => (typeof v === 'string' && v.length > 60 ? nr(v) : v), 1)}`);
  return `${rows.join('\n')}\n${texts.map((t, i) => `== <text ${i}>\n${t}`).join('\n')}\n`;
}
