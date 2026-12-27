/**
 * The app's own cloud speech recognition (src/main/voice/stt.ts voiceStt),
 * outside Electron, on its direct key route: SEI_TTS_DEV_KEY has to be in the
 * environment. The sign-in and key-store modules it imports are never called
 * on that route, so they are replaced by empty ones.
 */
import { registerHooks } from 'node:module';

export type VoiceStt = (a: { pcm: ArrayBuffer; language?: string | null }) => Promise<{ text: string } | { unavailable: true; reason: string }>;

const EMPTY: [RegExp, string][] = [
  [/^electron$/, 'export const app={getPath:()=>"/tmp",isPackaged:false,getVersion:()=>"0",on(){}};export const safeStorage={};export default {}'],
  [/auth\/supabaseClient$/, 'export const getClient=()=>{throw new Error("no sign-in in this script")}'],
];

export async function loadAppStt(): Promise<VoiceStt> {
  if (!process.env.SEI_TTS_DEV_KEY) throw new Error('--stt scribe needs SEI_TTS_DEV_KEY in the environment');
  registerHooks({
    resolve: (spec, c, next) => {
      const hit = EMPTY.find(([re]) => re.test(spec));
      return hit ? { url: `data:text/javascript,${encodeURIComponent(hit[1])}`, shortCircuit: true } : next(spec, c);
    },
  });
  return ((await import('../../src/main/voice/stt')) as { voiceStt: VoiceStt }).voiceStt;
}
