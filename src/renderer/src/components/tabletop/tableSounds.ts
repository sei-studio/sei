/**
 * tableSounds: the small sounds of the 3D board games (T829). Four in a Row
 * and Fleet Battle share them: a disc landing, a ship set on the water, a
 * splash, a hit, a ship going down, the end of the game.
 *
 * Made in code (oscillators and filtered noise), so there is no audio file to
 * ship or license. `renderTableSound` writes one sound into any audio context,
 * so the same sound can also be rendered offline.
 *
 * When they stay silent: the player turned them off with the speaker on the
 * board (kept in localStorage, one choice for both games), the call is
 * deafened (same rule as the call scene's footsteps), or the window is hidden.
 * During a call they are quieter, so they never sit on top of her voice.
 */
import { create } from 'zustand';
import { sharedContext, startTime } from '../../lib/voice/voiceAudio';
import { useUiStore } from '../../lib/stores/useUiStore';
import { useVoiceStore } from '../../lib/stores/useVoiceStore';

export type TableSound =
  | 'lift'
  | 'place'
  | 'drop'
  | 'shot'
  | 'miss'
  | 'hit'
  | 'sunk'
  | 'win'
  | 'loss'
  | 'draw';

const KEY = 'sei.tableSounds';
const VOLUME = 0.5;
const CALL_VOLUME = 0.2;

function readOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

/** What is playing or due to play: turning the sound off ends these too (the end tune starts late). */
const playing = new Set<GainNode>();

/** The speaker on the board: on until the player turns it off. */
export const useTableSounds = create<{ on: boolean; toggle: () => void }>((set, get) => ({
  on: readOn(),
  toggle: () => {
    const on = !get().on;
    set({ on });
    if (!on) {
      for (const out of playing) out.disconnect();
      playing.clear();
    }
    try {
      localStorage.setItem(KEY, on ? 'on' : 'off');
    } catch {
      /* the choice just won't outlive the session */
    }
  },
}));

/** How loud a sound would be right now; 0 = do not play it. */
export function tableSoundVolume(): number {
  if (!useTableSounds.getState().on || document.hidden) return 0;
  const call = useVoiceStore.getState().status;
  const inCall = call !== 'idle' && call !== 'error';
  if (inCall && useUiStore.getState().callDeafened) return 0;
  return inCall ? CALL_VOLUME : VOLUME;
}

/** Play `sound`, `delay` seconds from now (to land with what is on screen). */
export function playTableSound(sound: TableSound, delay = 0): void {
  const volume = tableSoundVolume();
  if (!volume) return;
  const ctx = sharedContext();
  if (!ctx) return;
  try {
    const out = ctx.createGain();
    out.gain.value = volume;
    out.connect(ctx.destination);
    playing.add(out);
    const at = startTime(ctx) + delay;
    const secs = renderTableSound(ctx, out, sound, at);
    window.setTimeout(() => {
      if (playing.delete(out)) out.disconnect();
    }, (at - ctx.currentTime + secs + 0.3) * 1000);
  } catch {
    /* a sound is never worth breaking the game over */
  }
}

// ── The sounds ──────────────────────────────────────────────────────────────

const noiseOf = new WeakMap<BaseAudioContext, AudioBuffer>();

/** One second of white noise, the same every time. */
function noise(ctx: BaseAudioContext): AudioBuffer {
  let buf = noiseOf.get(ctx);
  if (!buf) {
    buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let a = 829;
    for (let i = 0; i < d.length; i++) {
      a = (Math.imul(a, 1664525) + 1013904223) | 0;
      d[i] = a / 2147483648;
    }
    noiseOf.set(ctx, buf);
  }
  return buf;
}

/** Quick rise to `peak`, then a natural fade over `secs`. */
function envelope(ctx: BaseAudioContext, out: AudioNode, at: number, peak: number, attack: number, secs: number): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(peak, at + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, at + secs);
  g.connect(out);
  return g;
}

interface Tone {
  from: number;
  to?: number;
  secs: number;
  peak: number;
  attack?: number;
  type?: OscillatorType;
}

function tone(ctx: BaseAudioContext, out: AudioNode, at: number, o: Tone): void {
  const osc = ctx.createOscillator();
  osc.type = o.type ?? 'sine';
  osc.frequency.setValueAtTime(o.from, at);
  if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, at + o.secs);
  osc.connect(envelope(ctx, out, at, o.peak, o.attack ?? 0.004, o.secs));
  osc.start(at);
  osc.stop(at + o.secs + 0.02);
}

interface Hiss {
  filter: BiquadFilterType;
  from: number;
  to?: number;
  q?: number;
  secs: number;
  peak: number;
  attack?: number;
}

function hiss(ctx: BaseAudioContext, out: AudioNode, at: number, o: Hiss): void {
  const src = ctx.createBufferSource();
  src.buffer = noise(ctx);
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = o.filter;
  f.Q.value = o.q ?? 0.8;
  f.frequency.setValueAtTime(o.from, at);
  if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, at + o.secs);
  src.connect(f);
  f.connect(envelope(ctx, out, at, o.peak, o.attack ?? 0.003, o.secs));
  src.start(at);
  src.stop(at + o.secs + 0.02);
}

/** Soft plucked notes, one after another (the end of a game). */
function notes(ctx: BaseAudioContext, out: AudioNode, at: number, hz: number[], step: number, peak: number): number {
  hz.forEach((f, i) => {
    tone(ctx, out, at + i * step, { from: f, secs: 0.7, peak, attack: 0.008, type: 'triangle' });
    tone(ctx, out, at + i * step, { from: f * 2, secs: 0.4, peak: peak * 0.25, attack: 0.006 });
  });
  return (hz.length - 1) * step + 0.7;
}

/** Write `sound` into `out` starting at `at`; returns how long it lasts. */
export function renderTableSound(ctx: BaseAudioContext, out: AudioNode, sound: TableSound, at: number): number {
  switch (sound) {
    // A ship picked up or turned: a light wooden tick.
    case 'lift':
      tone(ctx, out, at, { from: 520, to: 380, secs: 0.07, peak: 0.25, type: 'triangle' });
      return 0.1;
    // A ship set on the water: a low knock with a little water around it.
    case 'place':
      tone(ctx, out, at, { from: 210, to: 95, secs: 0.16, peak: 0.55 });
      hiss(ctx, out, at + 0.01, { filter: 'lowpass', from: 1100, to: 400, secs: 0.22, peak: 0.2, attack: 0.02 });
      return 0.25;
    // A plastic disc landing in the frame, with its small bounce.
    case 'drop':
      for (const [t, p] of [[0, 1], [0.13, 0.3], [0.17, 0.12]] as const) {
        hiss(ctx, out, at + t, { filter: 'bandpass', from: 2300, q: 1.6, secs: 0.05, peak: 0.6 * p });
        tone(ctx, out, at + t, { from: 330, to: 210, secs: 0.09, peak: 0.45 * p, type: 'triangle' });
      }
      return 0.3;
    // A shot leaving: a short, distant thump.
    case 'shot':
      tone(ctx, out, at, { from: 130, to: 55, secs: 0.2, peak: 0.5 });
      hiss(ctx, out, at, { filter: 'lowpass', from: 900, to: 200, secs: 0.16, peak: 0.25 });
      return 0.22;
    // Only water: a splash that falls back.
    case 'miss':
      hiss(ctx, out, at, { filter: 'bandpass', from: 700, to: 2400, q: 0.7, secs: 0.16, peak: 0.4, attack: 0.02 });
      hiss(ctx, out, at + 0.1, { filter: 'bandpass', from: 2200, to: 600, q: 0.7, secs: 0.5, peak: 0.28, attack: 0.05 });
      tone(ctx, out, at, { from: 160, to: 320, secs: 0.12, peak: 0.2 });
      return 0.6;
    // A hit: a dry crack over a low boom.
    case 'hit':
      hiss(ctx, out, at, { filter: 'lowpass', from: 3800, to: 300, secs: 0.4, peak: 0.7 });
      tone(ctx, out, at, { from: 150, to: 42, secs: 0.42, peak: 0.85 });
      return 0.45;
    // A ship going down: the hit, then the sea closing over it.
    case 'sunk':
      renderTableSound(ctx, out, 'hit', at);
      tone(ctx, out, at + 0.16, { from: 95, to: 32, secs: 0.8, peak: 0.7 });
      hiss(ctx, out, at + 0.2, { filter: 'lowpass', from: 1600, to: 160, secs: 1.1, peak: 0.4, attack: 0.12 });
      for (let i = 0; i < 5; i++) {
        tone(ctx, out, at + 0.55 + i * 0.13, { from: 240 + ((i * 97) % 160), to: 520, secs: 0.09, peak: 0.12 });
      }
      return 1.35;
    case 'win':
      return notes(ctx, out, at, [523.25, 659.25, 783.99, 1046.5], 0.12, 0.35);
    case 'loss':
      return notes(ctx, out, at, [392, 329.63, 261.63], 0.18, 0.3);
    case 'draw':
      return notes(ctx, out, at, [392, 392], 0.2, 0.28);
  }
}
