/**
 * ElevenLabs' "Default" voices, which it retires on 2026-12-31 ("they will no
 * longer be accessible after this date"), and the voice that speaks for each
 * once it is gone (261231, T877).
 *
 * A COPY of sei-proxy src/tts/retiredVoices.ts: keep the two the same. On Sei
 * cloud the proxy makes the swap; the app needs the map for a player's own
 * ElevenLabs key (main/voice/freePlanVoice.ts), for voice samples, and to
 * mark the voice as retired in the picker. Nothing in the app may hand one of
 * these ids to a new companion (poolVoiceIds.test.ts).
 *
 * Source: ElevenLabs' help page "What are Default voices?", read 2026-12-31.
 * Four entries are ours: the page's id for Callum does not exist, so his points
 * at the library voice of the same name; its pick for Harry is a calm older
 * narrator, so the young warrior goes to Jett from our own pool; Adam and
 * Bella have no entry on the page.
 *
 * The replacements are Voice Library voices, so a free ElevenLabs key is
 * refused those too.
 */
const REPLACEMENTS: ReadonlyMap<string, string> = new Map([
  ['CwhRBWXzGAHq8TQ4Fs17', 'gOupLcAkjEnguROwi4oS'], // Roger -> Darian
  ['EXAVITQu4vr4xnSDxMaL', 'OZ0L6eISlOejga3XjDFt'], // Sarah -> Talia
  ['FGY2WhTYpPnrIDTdsKH5', 'WQP7cQUF5aAS6Axh5yaa'], // Laura -> Elara
  ['IKne3meq5aSn9XLyUdCD', 'jSuBIjxMKhqIfb0wCK1F'], // Charlie -> Baxter
  ['JBFqnCBsd6RMkjVDRZzb', '6WwXjDDEMyNmFG95zycZ'], // George -> Eldrin
  ['N2lVS1w4EtoT3dr4eOWO', '5OSluWlAJntR1KG2pWaB'], // Callum -> Callum (library)
  ['SAz9YHcvj6GT2YYXdXww', 'dvbL7qkNGZY1IqPGZAjM'], // River -> Elowen
  ['SOYHLrjzK2X1ezoPC6cr', '6IwYbsNENZgAB1dtBZDp'], // Harry -> Jett (ours)
  ['TX3LPaxmHKxFdv7VOQHJ', 'ktkP7Nsj67dw2zcplQYt'], // Liam -> Lawrence
  ['Xb7hH8MSUJpSbSDYk0k2', 'BFd5oBc2DDna33pSi4Gf'], // Alice -> Alicia
  ['XrExE9yKIg1WjnnlVkGX', 'QtY3JBOUKEB5xzrRfOKc'], // Matilda -> Maisie
  ['bIHbv24MWmeRgasZH58o', '7QN34D2r3hCNwbOYIeK0'], // Will -> Warren
  ['cgSgspJ2msm6clMCkdW9', 'g7LVvkPWALzPxOQbF6OE'], // Jessica -> Jade
  ['cjVigY5qzO86Huf0OWal', 'l7kNoIfnJKPg7779LI2t'], // Eric -> Eddie
  ['hpp4J3VqNfWAUOO0d1Us', 'QtY3JBOUKEB5xzrRfOKc'], // Bella -> Maisie (ours)
  ['iP95p4xoKVk53GoZ742B', 'AaOhDHYJ1XLZk74lXhdE'], // Chris -> Caleb
  ['nPczCjzI2devNBz1zQrb', '8dEUmyPMdDdK91vboYih'], // Brian -> Sawyer
  ['onwK4e9ZLuTAKqWW03F9', 'fnYMz3F5gMEDGMWcH1ex'], // Daniel -> Finley
  ['pFZP5JQG7iQjIQuC4Bku', '22N9cF8z0o7y23njdyaY'], // Lily -> Florence
  ['pNInz6obpgDQGcFmaJgB', '8dEUmyPMdDdK91vboYih'], // Adam -> Sawyer (ours)
  ['pqHfZKP75CvOlQylNhV4', 'FrS6cKLB1wg4WYgPa9GW'], // Bill -> Wyatt
]);

export const RETIRED_VOICE_IDS: readonly string[] = [...REPLACEMENTS.keys()];

/** The voice that speaks for a retired one, or null when `id` is not retired. */
export function replacementVoiceId(id: string): string | null {
  return REPLACEMENTS.get(id) ?? null;
}

export function isRetiredVoiceId(id: unknown): boolean {
  return typeof id === 'string' && REPLACEMENTS.has(id);
}
