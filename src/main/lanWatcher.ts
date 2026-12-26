/**
 * Long-lived LAN watcher (Electron main process) — loopback edition.
 *
 * Detects a Minecraft "open to LAN" world on THIS machine and exposes its port
 * + MOTD to the renderer (the connection pill) and to the bot supervisor (which
 * hands the port to a summoned bot). Sei is same-machine only — the bot always
 * connects to 127.0.0.1:<lanPort> — so loopback discovery is all we need.
 *
 * History: this used to listen for Minecraft's multicast LAN beacon
 * (224.0.2.60:4445). macOS 26 tightened Local Network privacy to silently drop
 * custom multicast for SIGNED apps unless they carry the restricted
 * `com.apple.developer.networking.multicast` entitlement — and that entitlement
 * bricks app launch without an embedded provisioning profile (AMFI -413). The
 * packaged app could therefore never receive the beacon, so the pill stuck on
 * "not connected" and summon had no port. We dropped multicast entirely:
 *
 *   1. Enumerate local listening TCP ports (`listeningPorts()` — lsof/netstat).
 *   2. Status-ping the candidates over loopback (`mcPing()` — raw SLP).
 *   3. The one that speaks Minecraft IS the open world; read its port + MOTD.
 *
 * Windows extra sources (issue #52, 261107): some Windows 11 builds report a
 * listener's state as 0, so netstat leaves Minecraft's port out while the
 * port still answers. When netstat finds no world, winLanFallback.ts adds
 * Java-owned Get-NetTCPConnection rows with a broken state and, once the
 * table is shown to be broken, Minecraft's own multicast announcement
 * (Windows has no multicast gate). Their ports go through the same status
 * ping, so a wrong hint costs one refused connect. `lan_world_found` records
 * which source found the world; getLanDiagnosis() says why none was found.
 *
 * Loopback TCP is exempt from Local Network privacy, so this needs no
 * entitlement and no permission prompt. Minecraft's LAN port is random per
 * session; reading the live socket table every poll recovers it directly, so a
 * changing port is a non-issue (we never cache or guess it).
 *
 * Behavior:
 *   - Polls every POLL_INTERVAL_MS for the whole app session.
 *   - Emits `open` (with port + motd) while a world answers the ping;
 *     `closed` when none does; `unavailable` when the OS port-listing
 *     tool itself fails (re-evaluated each poll, not sticky). These describe
 *     world DETECTION, not whether a companion has joined.
 */
import type { LanHost, LanState } from '../shared/ipc';
import { classifyCmdline, cmdlineForPid, hasForgeLaunchTarget } from './hostClient';
import { inspectHostMods } from './hostSetup';
import { listeningPorts, winJavaPids, winStatelessListeners, type ListeningPort } from './listeningPorts';
import { isPingTimeout, mcPing, type McStatus } from './mcPing';
import { startLanBeacon } from './lanBeacon';
import {
  diagnoseNoWorld,
  isNamedNonJava,
  mergeCandidates,
  pingTiers,
  setLanDiagnosis,
  verifyCandidates,
  type LanCandidate,
  type LanSource,
  type PingFn,
} from './lanSources';
import { createWinLanFallback, type WinLanFallback } from './winLanFallback';
import { loadAnalytics } from './lazyAnalytics';

const POLL_INTERVAL_MS = 2000;
// Per-ping wall clock. Loopback status answers in single-digit ms; this only
// bounds how long a non-Minecraft listener can stall us.
const PING_TIMEOUT_MS = 700;

/** Shape-only facts about how a world was found (analytics). */
export interface LanFoundMeta {
  source: LanSource;
  sources: LanSource[];
  javaOwned: boolean;
  /** Windows: the #52 broken-state signature was seen this session. */
  brokenStateSeen: boolean;
  /** Windows: the multicast fallback was running. */
  beaconActive: boolean;
}

export const LAN_WORLD_FOUND_EVENT = 'lan_world_found';

export interface WatchLanOptions {
  onUpdate: (state: LanState) => void;
  /** @deprecated multicast-era knob; ignored by the loopback watcher. */
  staleMs?: number;
  // Test seams; production uses the defaults.
  listPorts?: () => Promise<ListeningPort[]>;
  ping?: PingFn;
  /** Windows extra sources (issue #52). Default: created on win32, null elsewhere. */
  fallback?: WinLanFallback | null;
  /** Default: `lan_world_found` through the lazy analytics import. */
  onFound?: (meta: LanFoundMeta) => void;
  platform?: NodeJS.Platform;
  /** Clock for the silent-listener memory. Default Date.now. */
  now?: () => number;
}

/**
 * 261226 (T810): why a typed message's world check took as long as it did
 * (`checkForChat`; reply_latency `lan_check_reason`).
 *   - quick:        done within CHAT_BUDGET_MS
 *   - no_java:      cut off there: no Java process runs, so no world can be open
 *   - list_failed:  the OS port listing failed (it has its own 4 s timeout)
 *   - port_silent:  waited on a port that did not answer
 *   - slow_listing: the OS port listing alone took longer than the budget
 *   - world_host:   a world was found and its client details were read
 *   - other:        none of these (a busy machine)
 */
export const LAN_WAITS = ['quick', 'no_java', 'list_failed', 'port_silent', 'slow_listing', 'world_host', 'other'] as const;
export type LanWait = (typeof LAN_WAITS)[number];

/** `lan_world_found` props, shape only. */
export function lanFoundProps(meta: LanFoundMeta): Record<string, string | boolean> {
  return {
    source: meta.source,
    sources: meta.sources.join(','),
    java_owned: meta.javaOwned,
    win_state0: meta.brokenStateSeen,
    beacon_active: meta.beaconActive,
  };
}

/**
 * 261205 (user feedback 5014439d, "she randomly disconnects"): the process id
 * of the Java process that hosted the latest world found, kept after that
 * world closes. Main checks whether it is still running when a live session's
 * world closes (did Minecraft exit or crash, or did it only leave the world)
 * and whether a reopened world is in the same process. null when the source
 * gave no pid (multicast).
 */
let lastWorldPid: number | null = null;

export function lastLanWorldPid(): number | null {
  return lastWorldPid;
}

/** Test seam. */
export function _setLastLanWorldPid(pid: number | null): void {
  lastWorldPid = pid;
}

/**
 * 'alive' / 'gone' for a host pid, 'unknown' without one. `process.kill(pid, 0)`
 * sends nothing: it only checks that the process exists (EPERM = it exists but
 * belongs to someone else). Works on Windows and macOS.
 */
export function hostProcessState(
  pid: number | null,
  exists: (pid: number) => boolean = processExists,
): 'alive' | 'gone' | 'unknown' {
  if (pid == null || !Number.isInteger(pid) || pid <= 0) return 'unknown';
  try {
    return exists(pid) ? 'alive' : 'gone';
  } catch {
    return 'unknown';
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

const trackFound = (meta: LanFoundMeta): void => {
  void loadAnalytics()
    .then((a) => a.capture(LAN_WORLD_FOUND_EVENT, lanFoundProps(meta)))
    .catch(() => {
      /* analytics is never load-bearing */
    });
};

function defaultWinFallback(): WinLanFallback {
  return createWinLanFallback({
    javaPids: winJavaPids,
    statelessEnum: winStatelessListeners,
    startBeacon: () => startLanBeacon(),
    now: Date.now,
  });
}

/**
 * A previously-open world is only demoted to closed/unavailable after this
 * many CONSECUTIVE non-open polls (260703). A single slow lsof (4s timeout
 * under load) or one missed ping used to flip the state instantly — and the
 * chat companion would then confidently tell the player their open world "is
 * not broadcasting". Two misses ≈ 4s of real absence before we believe it.
 */
const OPEN_MISS_TOLERANCE = 2;

/**
 * Silent listeners (261213, O5 chat latency). With no world open, a pass
 * pings every listening port on the machine, and a listener that accepts the
 * connection and then says nothing (seen on nearly every Windows machine:
 * reply_latency lan_check_ms p50 740 ms = netstat + this 700 ms timeout) held
 * every typed chat turn for the whole PING_TIMEOUT_MS before the prompt could
 * say "no world open". A listener is KNOWN SILENT when the same pid:port
 * timed out SILENT_STREAK passes in a row, the last within SILENT_TTL_MS
 * (the 2 s poll keeps refreshing it), never answered as Minecraft, and the OS
 * named its owner as a non-Java process no fallback source pointed at
 * (lanSources.isNamedNonJava). A Java-owned, hinted or unnamed port could be
 * a lagging LAN world, so its streak must also have lasted
 * MAYBE_WORLD_SILENT_MS (261226; such a port used to be waited for forever,
 * which cost every message 700 ms while a Java process that is not a world
 * listened). Pid-less rows are always waited for.
 */
const SILENT_STREAK = 2;
const MAYBE_WORLD_SILENT_MS = 8_000;
const SILENT_TTL_MS = 10_000;
const SILENT_MAX_ENTRIES = 256;

/**
 * The rest of typed chat's wait (261226, T810). Beta machines still waited
 * after the silent memory: a port that times out only now and then, or that
 * keeps moving, never becomes known silent, and the port listing alone takes
 * 350-450 ms on some.
 *   - A port owned by a named non-Java process that never answered as
 *     Minecraft gets CHAT_GRACE_MS, not the full ping timeout. Loopback
 *     answers in a few ms, and the 2 s poll still gives it the full timeout.
 *   - Past CHAT_BUDGET_MS the message goes on without the pass if Windows'
 *     process list showed no Java process within NO_JAVA_MAX_AGE_MS: Minecraft
 *     cannot start and open a world in that time.
 * Everything that could be a world is waited for as before.
 */
const CHAT_GRACE_MS = 100;
const CHAT_BUDGET_MS = 150;
const NO_JAVA_MAX_AGE_MS = 13_000; // winLanFallback checks every 10 s, on the 2 s poll

/** One pass: its option and what it met (261226, T810). */
interface Pass {
  /** Typed chat: do not wait out ports that are not a world. Their pings
   *  still go out, and an answer that lands during the pass still counts. */
  forChat?: boolean;
  listMs?: number;
  worldSeen?: boolean;
  portSilent?: boolean;
}

export function watchLan({
  onUpdate,
  listPorts = listeningPorts,
  ping = (port) => mcPing(port, '127.0.0.1', PING_TIMEOUT_MS),
  fallback,
  onFound = trackFound,
  platform = process.platform,
  now = Date.now,
}: WatchLanOptions): {
  stop: () => void;
  /**
   * Run one detection pass RIGHT NOW and return the raw fresh state (260703).
   * Used by the chat turn so the companion answers "is my world open?" from
   * live truth instead of an up-to-2s-stale poll — the player often messages
   * seconds after clicking "Open to LAN". Also feeds the shared emit path, so
   * the cached state + renderer pill refresh as a side effect. ~60-100ms on a
   * healthy system (one lsof + loopback pings).
   */
  checkNow: () => Promise<LanState>;
  /**
   * 261226 (T810): the world check behind a typed message: a checkNow pass
   * that waits only for what could be a world (see CHAT_GRACE_MS). Resolves
   * once the emitted state is the one to use, with why it took that long.
   */
  checkForChat: () => Promise<LanWait>;
} {
  let stopped = false;
  let inFlight = false;
  let timer: NodeJS.Timeout | null = null;
  let lastEmitted: LanState | null = null;
  let missStreak = 0;
  const primarySource: LanSource = platform === 'win32' ? 'netstat' : 'lsof';
  const win: WinLanFallback | null =
    fallback !== undefined ? fallback : platform === 'win32' ? defaultWinFallback() : null;
  // Meta of the world the latest pass found, keyed by port, read by emit().
  let foundMeta: { port: number; meta: LanFoundMeta } | null = null;
  // Host-client classification cache, keyed `${pid}:${port}`. The cmdline read
  // spawns a subprocess, so it must run once per world session, not per 2s
  // poll. A world close/reopen changes the port (random per session), so a
  // stale entry can't be re-keyed. Bounded as a leak guard. 260721: the cache
  // now carries the whole classification (client + Sei-skin-setup mods scan),
  // since a process's loaded mods are fixed at launch. forgeModCount is
  // deliberately NOT cached — it rides each poll's ping.
  const hostCache = new Map<string, Omit<LanHost, 'forgeModCount'>>();
  const HOST_CACHE_MAX = 32;
  // Silent-listener memory, keyed `${pid}:${port}` (see SILENT_STREAK). Fed
  // by every pass's pings, background and fresh alike.
  const silence = new Map<string, { streak: number; since: number; lastAt: number; answered: boolean }>();
  const silentKey = (c: LanCandidate): string | null => (c.pid == null ? null : `${c.pid}:${c.port}`);
  const noteSilence = (key: string | null, outcome: 'answered' | 'timeout' | 'failed'): void => {
    if (key == null) return;
    let e = silence.get(key);
    if (!e) {
      if (silence.size >= SILENT_MAX_ENTRIES) silence.clear();
      e = { streak: 0, since: 0, lastAt: 0, answered: false };
      silence.set(key, e);
    }
    if (outcome === 'answered') {
      e.answered = true;
      e.streak = 0;
    } else if (outcome === 'timeout') {
      e.lastAt = now();
      if (e.streak === 0) e.since = e.lastAt;
      e.streak += 1;
    } else {
      e.streak = 0;
    }
  };
  const silenceOf = (c: LanCandidate) => {
    const key = silentKey(c);
    return key == null ? undefined : silence.get(key);
  };
  const knownSilent = (c: LanCandidate): boolean => {
    const e = silenceOf(c);
    if (!e || e.answered || e.streak < SILENT_STREAK || now() - e.lastAt > SILENT_TTL_MS) return false;
    return isNamedNonJava(c) || now() - e.since >= MAYBE_WORLD_SILENT_MS;
  };
  /** Ping the candidates tier by tier, recording who stays silent. */
  const verify = (cands: readonly LanCandidate[], pass: Pass) => {
    const byPort = new Map(cands.map((c) => [c.port, c] as const));
    const tracked: PingFn = (port) => {
      const c = byPort.get(port);
      const key = c ? silentKey(c) : null;
      const waitedFor = !(pass.forChat && c && knownSilent(c));
      const answer = ping(port).then(
        (status) => {
          noteSilence(key, 'answered');
          pass.worldSeen = true;
          return status;
        },
        (err: unknown) => {
          noteSilence(key, isPingTimeout(err) ? 'timeout' : 'failed');
          if (waitedFor && isPingTimeout(err)) pass.portSilent = true;
          throw err;
        },
      );
      if (!pass.forChat || !waitedFor || !c || key == null || !isNamedNonJava(c) || silenceOf(c)?.answered) return answer;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pass.portSilent = true;
          reject(new Error('LAN_CHAT_GRACE'));
        }, CHAT_GRACE_MS);
        answer.then(resolve, reject).finally(() => clearTimeout(timer));
      });
    };
    return verifyCandidates(pingTiers(cands), tracked, pass.forChat ? { abandonable: knownSilent } : {});
  };

  const hostFor = async (world: { status: McStatus; pid: number | null }): Promise<LanHost> => {
    const key = `${world.pid ?? '?'}:${world.status.port}`;
    let cached = hostCache.get(key);
    if (cached === undefined) {
      const cmdline = await cmdlineForPid(world.pid);
      const client = classifyCmdline(cmdline);
      // Fabric is (usually) Sei's own skin setup — scan the host's mods dir
      // so lanHostWarning() can tell our setup apart from a genuinely modded
      // world. Other loaders warn regardless, so skip the scan there.
      const mods =
        client === 'fabric'
          ? await inspectHostMods(cmdline)
          : { seiSkinMod: false, otherModCount: null };
      cached = {
        client,
        seiSkinMod: mods.seiSkinMod,
        otherModCount: mods.otherModCount,
        // 260929: strong cmdline evidence for the Forge hard stop.
        forgeLaunchTarget: hasForgeLaunchTarget(cmdline),
      };
      if (hostCache.size >= HOST_CACHE_MAX) hostCache.clear();
      hostCache.set(key, cached);
    }
    return { ...cached, forgeModCount: world.status.forgeModCount };
  };

  const emit = (next: LanState): void => {
    const changed =
      !lastEmitted ||
      lastEmitted.kind !== next.kind ||
      (next.kind === 'open' &&
        lastEmitted.kind === 'open' &&
        (next.port !== lastEmitted.port ||
          next.motd !== lastEmitted.motd ||
          next.host?.client !== lastEmitted.host?.client));
    const newWorld =
      next.kind === 'open' && (lastEmitted?.kind !== 'open' || lastEmitted.port !== next.port);
    if (changed) {
      lastEmitted = next;
      onUpdate(next);
    }
    if (newWorld && foundMeta?.port === next.port) {
      try {
        onFound(foundMeta.meta);
      } catch {
        /* analytics is never load-bearing */
      }
    }
  };

  /** Emit with open→non-open hysteresis: transient misses don't demote. */
  const emitDamped = (next: LanState): void => {
    if (next.kind === 'open') {
      missStreak = 0;
      emit(next);
      return;
    }
    if (lastEmitted?.kind === 'open') {
      missStreak += 1;
      if (missStreak < OPEN_MISS_TOLERANCE) return; // hold 'open' through the blip
    }
    emit(next);
  };

  /**
   * One full detection pass:
   *   1. the OS socket table (netstat / lsof), java-first status pings;
   *   2. Windows only, when (1) found nothing: the extra sources (issue #52)
   *      for ports netstat did not list, pinged the same way.
   * Every port is verified by the status ping before it is reported.
   */
  const runCheck = async (pass: Pass = {}): Promise<LanState> => {
    const startedAt = now();
    let ports: ListeningPort[] = [];
    let primaryFailed = false;
    try {
      ports = await listPorts();
    } catch {
      primaryFailed = true;
    }
    pass.listMs = now() - startedAt;
    const primary = mergeCandidates([{ source: primarySource, ports }]);
    let world = primaryFailed ? null : await verify(primary, pass);
    let snap: ReturnType<WinLanFallback['candidates']> | null = null;
    let extra: LanCandidate[] = [];
    if (!world && win) {
      snap = win.candidates({ primaryFailed, primaryListenerCount: ports.length });
      const listed = new Set(primary.map((c) => c.port));
      extra = mergeCandidates(snap.lists).filter((c) => !listed.has(c.port));
      world = await verify(extra, pass);
    }
    if (!world) {
      setLanDiagnosis({
        discovery: diagnoseNoWorld({
          primaryFailed,
          candidates: [...primary, ...extra],
          win: snap ? { java: snap.java, pending: snap.pending, statelessFailed: snap.statelessFailed } : null,
        }),
        brokenStateSeen: snap?.brokenStateSeen ?? false,
      });
      return primaryFailed ? { kind: 'unavailable' } : { kind: 'closed' };
    }
    setLanDiagnosis(null);
    const { status, candidate } = world;
    lastWorldPid = candidate.pid ?? null;
    win?.noteFound(candidate.sources[0]);
    foundMeta = {
      port: status.port,
      meta: {
        source: candidate.sources[0],
        sources: candidate.sources,
        javaOwned: /java/i.test(candidate.command),
        brokenStateSeen: snap?.brokenStateSeen ?? false,
        beaconActive: snap?.beaconActive ?? false,
      },
    };
    return {
      kind: 'open',
      port: status.port,
      motd: status.motd,
      lastSeenAt: Date.now(),
      host: await hostFor({ status, pid: candidate.pid }),
      // 260720 diagnostics: carry the ping's MC version + protocol through so
      // main can stamp mc_version / mc_protocol onto failed-summon diagnostics.
      versionName: status.versionName,
      protocol: status.protocol,
    };
  };

  const poll = async (): Promise<void> => {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      const next = await runCheck();
      if (stopped) return;
      emitDamped(next);
    } finally {
      inFlight = false;
    }
  };

  const checkNow = async (pass: Pass): Promise<LanState> => {
    if (stopped) return lastEmitted ?? { kind: 'closed' };
    // Deliberately ignores `inFlight` — a concurrent scheduled poll is
    // harmless (both are read-only), and the caller needs an answer now.
    const next = await runCheck(pass);
    // UNDAMPED on purpose (260703): checkNow is a deliberate user-action-time
    // ground-truth read (chat turn, summon click), so it must NOT be held back
    // by the background poll's open→closed hysteresis (emitDamped). Broadcast
    // the fresh result straight through `emit` and reset `missStreak` so a
    // just-observed 'closed' immediately refreshes latestLanState + the pill —
    // a stale 'open' would summon into a dead world (connection error) instead
    // of showing the "open your world" modal. A false 'closed' at click time is
    // self-healing: the next poll flips back to 'open' and the LanModal
    // auto-resumes the pending summon.
    if (!stopped) {
      missStreak = 0;
      emit(next);
    }
    // Return the RAW fresh result: for the asking caller, a just-observed
    // 'closed' is the truth even while any prior damped broadcast held 'open'.
    return next;
  };

  const checkForChat = async (): Promise<LanWait> => {
    const startedAt = now();
    const pass: Pass = { forChat: true };
    const own = checkNow(pass).catch((): LanState => ({ kind: 'unavailable' }));
    if (lastEmitted?.kind !== 'open' && win?.noJava(NO_JAVA_MAX_AGE_MS)) {
      let timer: NodeJS.Timeout | undefined;
      const budget = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), CHAT_BUDGET_MS);
      });
      const first = await Promise.race([own, budget]);
      clearTimeout(timer);
      if (first === null && !pass.worldSeen) return 'no_java';
    }
    const state = await own;
    if (now() - startedAt <= CHAT_BUDGET_MS) return 'quick';
    if (state.kind === 'unavailable') return 'list_failed';
    if (pass.portSilent) return 'port_silent';
    if ((pass.listMs ?? 0) > CHAT_BUDGET_MS) return 'slow_listing';
    return state.kind === 'open' ? 'world_host' : 'other';
  };

  // Fire immediately, then on a fixed cadence for the session.
  void poll();
  timer = setInterval(() => void poll(), POLL_INTERVAL_MS);

  return {
    stop: () => {
      stopped = true;
      win?.stop();
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
    checkNow: () => checkNow({}),
    checkForChat,
  };
}
