/**
 * The live call's microphone (261228, T853): runs micHealth.ts on the clock,
 * does the raw listen, holds what the screens show (one line, one panel, the
 * same in every view) and moves the call to another input when the player
 * picks one or the one in use goes away.
 *
 * A call that has heard the player keeps its mic until it ends, as before:
 * opening another one resets the echo canceller mid-conversation. A call that
 * has heard nothing has nothing to lose, and one whose mic is gone neither.
 *
 * NO MICROPHONE (270101, T912). A call whose mic is not there, is held by
 * another app, or was unplugged and stays away, goes on and the player types. It gets a mic later from three
 * things only: the devices changed, the player pressed the mic button, or they
 * picked another input. Nothing polls. `start` (the store's) opens it and boots
 * the speech recognition, which the call never needed until then; a call that
 * lost its mic still has that and only gets the new input.
 */
import { create } from 'zustand';
import type { CallMicReport, MicDeviceKind, MicMissing } from '@shared/callMic';
import { sei } from '../ipcClient';
import type { Dictation } from './dictation';
import { useUiStore } from '../stores/useUiStore';
import { callSetupFailureProps, micMissing } from './callSetupFailure';
import { createMicHealth, FLAT_REOPEN_MS, type MicFrame, type MicHealth } from './micHealth';
import { micDeviceIdOf, micRawProbe } from './micPrefs';

/** The mic opened, what listens to it did not. */
const SPEECH_STAGES: ReadonlySet<string> = new Set(['stt_boot', 'audio_graph']);
/** Windows and Bluetooth announce one change several times. */
const DEVICE_SETTLE_MS = 800;
/** A headset that keeps dropping out must not reopen the mic for ever. */
const AUTO_REOPEN_MAX = 5;

/** The mic in use ended. Looked for again after the first, given up on after
 *  the second: a headset that comes back must not have flashed a box. */
const ENDED_RETRY_MS = 1_000;
const ENDED_GIVE_UP_MS = 5_000;

const QUIET = { noSignal: false, checking: false, failed: false, moveFocus: false, missing: null, opening: false, notice: false, typing: false };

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
  /** 270101 (T912): the call runs without a mic, and why: none connected,
   *  another app holds it, or one opened and the speech recognition did not. */
  missing: MicMissing | 'speech' | null;
  /** One is being opened for that call; the first time the speech recognition
   *  loads with it, which can take a while. */
  opening: boolean;
  /** The line that says so is up (closed, or answered by typing: gone). */
  notice: boolean;
  /** The box to type in, for the rest of the call once it was needed: a mic
   *  that turns up must not take a half-written line away. */
  typing: boolean;
}>(() => ({ ...QUIET }));

interface Session {
  health: MicHealth;
  dictation: () => Dictation | null;
  /** 270101 (T912): open a mic for a call that has none, and listen to it.
   *  Throws when it will not open, or the speech recognition will not start. */
  start: (deviceId: string | undefined) => Promise<{ fellBack: boolean }>;
  missing: boolean;
  /** The call lost its mic, or has one again: she is told. A call that starts
   *  without one says so itself. */
  onMissing: (missing: boolean) => void;
  /** Since when the mic in use has been over, whether it was looked for since,
   *  and why it would not open. */
  endedAt: number | null;
  endedTried: boolean;
  endedWhy: MicMissing | null;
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
  const ended = !s.missing && s.dictation()?.micTrack().ended === true;
  // One that has heard them is only given up when it is over by itself.
  if ((s.health.heard() && !s.missing && !ended) || s.autoReopens >= AUTO_REOPEN_MAX) return;
  if (s.missing || ended) {
    // The speech recognition is what failed: another device changes nothing.
    if (useCallMicStore.getState().missing === 'speech') return;
    // Speakers and screens change too: only an input is worth asking for.
    void hasAudioInput().then((has) => {
      if (!has || current !== s || s.pending > 0) return;
      if (!s.missing && !s.dictation()?.micTrack().ended) return; // it has one by now
      s.autoReopens += 1;
      void open(s, s.deviceId, false).catch((err) => {
        s.endedWhy = micMissing(err);
      });
    });
    return;
  }
  if (!s.health.flat(Date.now(), FLAT_REOPEN_MS)) return;
  s.autoReopens += 1;
  void open(s, s.deviceId, false).catch(() => {}); // the next change tries again
}

/** Once a second: the mic in use may have ended (unplugged, its driver gone).
 *  The device list does not always say so, or says it first. */
function watchEnded(s: Session, now: number): void {
  if (s.missing || !s.dictation()?.micTrack().ended) {
    s.endedAt = null;
    return;
  }
  if (s.endedAt === null) {
    s.endedAt = now;
    s.endedTried = false;
    s.endedWhy = null;
  }
  if (s.pending > 0) return; // that one decides
  if (now - s.endedAt >= ENDED_GIVE_UP_MS) {
    s.endedAt = null;
    stopListen();
    callMicMissing(s.endedWhy ?? 'not_found', true);
    s.onMissing(true);
  } else if (!s.endedTried && now - s.endedAt >= ENDED_RETRY_MS) {
    s.endedTried = true;
    reopenIfDead(s);
  }
}

async function open(s: Session, deviceId: string | undefined, byPlayer: boolean): Promise<void> {
  const d = s.dictation();
  if (!d && !s.missing) return;
  const mine = ++s.opening;
  s.pending += 1;
  if (s.missing) useCallMicStore.setState({ opening: true });
  stopListen();
  try {
    const { fellBack } = d ? await d.switchMic(deviceId) : await s.start(deviceId);
    if (current !== s) return;
    if (mine !== s.opening) {
      if (!byPlayer) s.recheck = true;
      return;
    }
    s.deviceId = deviceId;
    if (s.missing) {
      s.missing = false;
      if (d) s.onMissing(false);
      s.health.found(kindOf(deviceId, fellBack), Date.now());
      useCallMicStore.setState({ missing: null, notice: false, failed: false });
      if (fellBack) s.onFallback();
      return;
    }
    s.health.reopened(kindOf(deviceId, fellBack), byPlayer, Date.now());
    if (byPlayer) useCallMicStore.setState({ noSignal: false });
    if (fellBack) s.onFallback();
  } catch (err) {
    // Still no mic: the reason may be another one by now.
    if (s.missing && current === s && mine === s.opening) {
      if (byPlayer) s.deviceId = deviceId; // their pick is what the next try opens
      const why = micMissing(err) ?? (SPEECH_STAGES.has(callSetupFailureProps(err).stage) ? 'speech' : useCallMicStore.getState().missing);
      useCallMicStore.setState({ missing: why, ...(byPlayer ? { notice: true } : {}) });
    }
    throw err;
  } finally {
    s.pending -= 1;
    if (s.pending === 0 && current === s) useCallMicStore.setState({ opening: false });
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
export function beginCallMic(opts: Pick<Session, 'dictation' | 'start' | 'onMissing' | 'shareActive' | 'onFallback' | 'deviceId'> & { muted: boolean }): void {
  endCallMic();
  const { muted, ...rest } = opts;
  current = {
    ...rest,
    health: createMicHealth({ muted, device: kindOf(opts.deviceId, false), now: Date.now() }),
    opening: 0,
    pending: 0,
    recheck: false,
    missing: false,
    endedAt: null,
    endedTried: false,
    endedWhy: null,
    autoReopens: 0,
    picks: 0,
  };
  navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange);
}

/** Whether any input is connected. A list that cannot be read says yes: then
 *  opening the mic is what finds out. */
export async function hasAudioInput(): Promise<boolean> {
  try {
    const list = await navigator.mediaDevices.enumerateDevices();
    return list.some((d) => d.kind === 'audioinput');
  } catch {
    return true;
  }
}

/** The call's mic would not open, or (`lost`) went away; the call goes on. */
export function callMicMissing(why: MicMissing, lost = false): void {
  const s = current;
  if (!s) return;
  s.missing = true;
  s.health.missing(why, lost);
  useCallMicStore.setState({ noSignal: false, checking: false, failed: false, missing: why, notice: true, typing: true });
}

/** The mic button of a call without one: one try, for one press. */
export async function pickUpCallMic(): Promise<void> {
  const s = current;
  if (!s?.missing) return;
  // They want to be heard: a mute left on would hide that it worked.
  useUiStore.getState().setCallMuted(false);
  if (s.pending > 0) return;
  await open(s, s.deviceId, true).catch(() => {});
}

/** The line was closed, or answered by typing. */
export function closeMicNotice(): void {
  useCallMicStore.setState({ notice: false, checking: false, failed: false });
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
    watchEnded(s, Date.now());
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
  useCallMicStore.setState({ ...QUIET });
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
  noWords: () => current?.health.noWords(),
  /** Heard: the call keeps this mic from here on, so the check, whose list
   *  would no longer move it, closes. */
  line: () => {
    if (!current) return;
    current.health.line();
    useCallMicStore.setState({ checking: false, failed: false });
  },
  typed: (really: boolean) => {
    if (!current) return;
    current.health.typed(really);
    if (current.missing) closeMicNotice();
  },
  join: (id: string) => current?.health.join(id, Date.now()),
};

/** A companion's part of the report, for its hang-up. */
export function callMicFor(id: string, open: boolean): { mic?: CallMicReport } {
  const mic = current?.health.take(id, open, Date.now(), current.dictation()?.micGain?.());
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
  if (!s || (s.health.heard() && !s.missing)) return;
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
