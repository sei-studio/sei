/**
 * The live call's microphone (261228, T853): runs micHealth.ts on the clock,
 * does the raw listen, holds what the screens show (one line, one panel, the
 * same in every view) and moves the call to another input when the player
 * picks one or the one in use goes away.
 *
 * A call that has heard the player keeps its mic until it ends, as before:
 * opening another one resets the echo canceller mid-conversation. A call that
 * has heard nothing has nothing to lose.
 */
import { create } from 'zustand';
import type { CallMicReport, MicDeviceKind } from '@shared/callMic';
import { sei } from '../ipcClient';
import type { Dictation } from './dictation';
import { createMicHealth, FLAT_REOPEN_MS, type MicFrame, type MicHealth } from './micHealth';
import { micDeviceIdOf, micRawProbe } from './micPrefs';

/** Windows and Bluetooth announce one change several times. */
const DEVICE_SETTLE_MS = 800;
/** A headset that keeps dropping out must not reopen the mic for ever. */
const AUTO_REOPEN_MAX = 5;

/** What the call screen, the share view, the game row and the overlay show. */
export const useCallMicStore = create<{
  noSignal: boolean;
  /** The device list and level meter are open. */
  checking: boolean;
  /** The picked device would not open; the call kept the old one. */
  failed: boolean;
  /** The check was just opened or closed with its button, which is gone: the
   *  keyboard focus goes to what took its place, once. */
  moveFocus: boolean;
}>(() => ({ noSignal: false, checking: false, failed: false, moveFocus: false }));

interface Session {
  health: MicHealth;
  dictation: () => Dictation | null;
  shareActive: () => boolean;
  onFallback: () => void;
  deviceId: string | undefined;
  /** Bumped by every opening of a device: only the latest one counts. */
  opening: number;
  /** Openings not settled yet. No listen and no reopening of ours meanwhile. */
  pending: number;
  /** The devices changed, or our own opening was dropped, meanwhile. */
  recheck: boolean;
  /** The raw listen that is running. */
  listening?: AbortController;
  autoReopens: number;
  /** The player's picks so far: only the last one may report a failure. */
  picks: number;
  timer?: ReturnType<typeof setInterval>;
  settle?: ReturnType<typeof setTimeout>;
}
let current: Session | null = null;

const kindOf = (id: string | undefined, fellBack: boolean): MicDeviceKind =>
  fellBack ? 'fallback' : id ? 'picked' : 'default';

function onDeviceChange(): void {
  const s = current;
  if (!s) return;
  clearTimeout(s.settle);
  s.settle = setTimeout(() => reopenIfDead(s), DEVICE_SETTLE_MS);
}

/** The devices changed: open the call's one again if it gives nothing. Never
 *  over an opening that has not settled (a Bluetooth headset takes seconds,
 *  and announces itself meanwhile): that one decides, then this looks again. */
function reopenIfDead(s: Session): void {
  if (current !== s) return;
  if (s.pending > 0) {
    s.recheck = true;
    return;
  }
  if (s.health.heard() || s.autoReopens >= AUTO_REOPEN_MAX) return;
  if (!s.dictation()?.micTrack().ended && !s.health.flat(Date.now(), FLAT_REOPEN_MS)) return;
  s.autoReopens += 1;
  void open(s, s.deviceId, false).catch(() => {}); // the next change tries again
}

async function open(s: Session, deviceId: string | undefined, byPlayer: boolean): Promise<void> {
  const d = s.dictation();
  if (!d) return;
  const mine = ++s.opening;
  s.pending += 1;
  stopListen();
  try {
    const { fellBack } = await d.switchMic(deviceId);
    if (current !== s) return;
    if (mine !== s.opening) {
      if (!byPlayer) s.recheck = true;
      return;
    }
    s.deviceId = deviceId;
    s.health.reopened(kindOf(deviceId, fellBack), byPlayer, Date.now());
    if (byPlayer) useCallMicStore.setState({ noSignal: false });
    if (fellBack) s.onFallback();
  } finally {
    s.pending -= 1;
    if (s.pending === 0 && s.recheck) {
      s.recheck = false;
      reopenIfDead(s);
    }
  }
}

/** The raw listen holds the mic open: gone at once with whatever ends it. */
function stopListen(): void {
  const s = current;
  if (!s?.listening) return;
  s.listening.abort();
  s.listening = undefined;
  s.health.unprobed(Date.now());
}

async function listen(s: Session): Promise<void> {
  const cut = new AbortController();
  s.listening = cut;
  const result = await micRawProbe(s.dictation()?.micTrack().deviceId ?? s.deviceId, cut.signal);
  if (s.listening === cut) s.listening = undefined;
  if (current !== s || result === 'aborted' || cut.signal.aborted) return;
  const show = s.health.probed(result, Date.now());
  console.log(`[sei/voice] mic_probe result=${result} shown=${show}`);
  if (show) useCallMicStore.setState({ noSignal: true });
}

/** Dialing: from here frames count. */
export function beginCallMic(opts: Pick<Session, 'dictation' | 'shareActive' | 'onFallback' | 'deviceId'> & { muted: boolean }): void {
  endCallMic();
  const { muted, ...rest } = opts;
  current = {
    ...rest,
    health: createMicHealth({ muted, device: kindOf(opts.deviceId, false), now: Date.now() }),
    opening: 0,
    pending: 0,
    recheck: false,
    autoReopens: 0,
    picks: 0,
  };
  navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange);
}

/** The picked device was missing as the call opened. */
export function callMicFellBack(): void {
  current?.health.startedOn('fallback');
}

export function callMicLive(): void {
  const s = current;
  if (!s) return;
  s.health.live(Date.now());
  s.timer = setInterval(() => {
    // Not while another device opens: the clock starts again with it.
    if (s.pending === 0 && s.health.tick(Date.now())) void listen(s);
  }, 1_000);
}

export function endCallMic(): void {
  const s = current;
  current = null;
  s?.listening?.abort();
  clearInterval(s?.timer);
  clearTimeout(s?.settle);
  if (s) navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
  useCallMicStore.setState({ noSignal: false, checking: false, failed: false, moveFocus: false });
}

export function callMicFrame(f: MicFrame): void {
  const s = current;
  if (s?.health.frame(f, s.shareActive(), Date.now())) useCallMicStore.setState({ noSignal: false });
}

/** What the mic did, as the call sees it. No-ops without a call. */
export const callMicNote = {
  muted: (on: boolean) => {
    current?.health.setMuted(on, Date.now());
    if (on) stopListen();
  },
  speech: () => current?.health.speech(),
  transcript: () => current?.health.transcript(),
  /** Heard: the call keeps this mic from here on, so the check, whose list
   *  would no longer move it, closes. */
  line: () => {
    if (!current) return;
    current.health.line();
    useCallMicStore.setState({ checking: false, failed: false });
  },
  typed: () => current?.health.typed(),
  join: (id: string) => current?.health.join(id, Date.now()),
};

/** A companion's part of the report, for its hang-up. */
export function callMicFor(id: string, open: boolean): { mic?: CallMicReport } {
  const mic = current?.health.take(id, open, Date.now());
  return mic ? { mic } : {};
}

/** Whether the turn about to go out tells her that no sound comes from the
 *  player's mic, and `done` for how it went: only a turn she spoke in counts
 *  as told, any other gives the note back. */
export function takeMicSilentNote(characterId: string): { note: { micSilent?: true }; done: (spoke: boolean) => void } {
  const health = current?.health;
  if (!health?.takeNote(Date.now())) return { note: {}, done: () => {} };
  return { note: { micSilent: true }, done: (spoke) => health.noteDone(characterId, spoke) };
}

/** "Check microphone": the list and the meter. */
export function checkCallMic(on: boolean): void {
  if (on) current?.health.action('checked');
  useCallMicStore.setState({ checking: on, failed: false, moveFocus: true });
}

/** "Just listening": not asked again, unless they pick another device. */
export function justListening(): void {
  current?.health.action('just_listening');
  useCallMicStore.setState({ noSignal: false, checking: false });
}

/** A device was picked (Settings or the panel); the caller saves it. The
 *  running call moves to it only when it has not heard the player yet. */
export async function applyMicDeviceToCall(picked: string | undefined): Promise<void> {
  const s = current;
  if (!s || s.health.heard()) return;
  s.health.action('device_picked');
  useCallMicStore.setState({ failed: false });
  const mine = ++s.picks;
  try {
    await open(s, micDeviceIdOf(picked), true);
  } catch {
    // A slow refusal of an earlier pick says nothing about this one.
    if (current === s && mine === s.picks) useCallMicStore.setState({ failed: true });
  }
}

/** The panel's pick: saved for every later call, and applied to this one. */
export async function pickCallMic(id: string | undefined): Promise<void> {
  sei.track('mic_settings_changed', { setting: 'device', value: id ? 'specific' : 'default' });
  void (async () => {
    const cfg = await sei.getConfig();
    await sei.saveConfig({ ...cfg, mic_device_id: id ?? '' });
  })().catch(() => {});
  await applyMicDeviceToCall(id);
}
