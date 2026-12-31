/**
 * Main-process side of the second way to Sei's cloud (261231, T906). The
 * routing itself lives in src/bot/net/directRoute.js and
 * directRouteDispatcher.js, shared with the bot.
 *
 * Main keeps the outcome: one small file per install (the route belongs to
 * the player's line, not to an account), handed to each bot at fork in
 * SEI_CLOUD_ROUTE. After that main and the bots tell each other over the
 * port, so a bot that is already running moves with the rest, and what one of
 * them found out saves the others the wait.
 */
import { promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import type { DirectRoute, Route, RouteState } from '../bot/net/directRoute.js';
import { loadAnalytics } from './lazyAnalytics';

/** Env var a bot reads its starting route from. */
export const CLOUD_ROUTE_ENV = 'SEI_CLOUD_ROUTE';
const FILE = 'cloud-route.json';

let route: DirectRoute | null = null;
let writing: Promise<void> = Promise.resolve();
const listeners = new Set<(state: RouteState) => void>();

const file = (): string => path.join(app.getPath('userData'), FILE);

function readRemembered(): unknown {
  try {
    return JSON.parse(readFileSync(file(), 'utf8'));
  } catch {
    return null;
  }
}

/** Remember the direct address; on the normal one there is nothing to remember. */
function remember(state: RouteState): void {
  writing = writing
    .then(() =>
      state.route === 'direct'
        ? fs.writeFile(file(), JSON.stringify(state))
        : fs.rm(file(), { force: true }),
    )
    .catch((err: unknown) => console.warn(`[sei] cloud route not saved: ${(err as Error)?.message ?? err}`));
}

/**
 * The stops are reported from Russia and Belarus. There the first request
 * starts the check at once, instead of the player's first message waiting for
 * it. From the OS region and languages only; nothing is looked up.
 */
function checkEarly(): boolean {
  try {
    return (
      ['RU', 'BY'].includes(app.getLocaleCountryCode()) ||
      app.getPreferredSystemLanguages().some((l) => /^(ru|be)\b/i.test(l))
    );
  } catch {
    return false;
  }
}

const EVENTS = ['cloud_route_check', 'cloud_route_switched', 'cloud_route_result'] as const;
const TOKEN_RE = /^[a-z0-9_]{1,40}$/i;

/** Send one route event (docs/agents/cloud-route.md). Tokens, numbers and yes/no only. */
export function reportCloudRoute(name: unknown, props: unknown, proc: 'main' | 'bot'): void {
  if (!(EVENTS as readonly unknown[]).includes(name)) return;
  const clean: Record<string, unknown> = { process: proc };
  for (const [k, v] of Object.entries((props ?? {}) as Record<string, unknown>)) {
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && TOKEN_RE.test(v))) clean[k] = v;
  }
  void loadAnalytics()
    .then((a) => {
      if (name !== 'cloud_route_check') return a.capture(name as string, clean);
      // Checks repeat while a line is bad: one per outcome in half an hour.
      a.captureDiagnosticThrottled(name, `${proc}|${String(clean.route)}|${String(clean.reason)}|${String(clean.result)}`, clean, 30 * 60_000);
    })
    .catch(() => {});
}

function changed(state: RouteState): void {
  remember(state);
  for (const l of listeners) l(state);
}

/**
 * Call once, after installMainSystemProxy has settled (the routing goes in
 * front of it). Never throws; without it every request uses the normal
 * address as before.
 */
export async function installMainDirectRoute(): Promise<void> {
  try {
    const { installDirectRoute } = await import('../bot/net/directRouteDispatcher.js');
    route = await installDirectRoute({
      state: readRemembered(),
      early: checkEarly(),
      log: (m) => console.log(`[sei] ${m}`),
      onChange: changed,
      onEvent: (name, props) => reportCloudRoute(name, props, 'main'),
    });
  } catch (err) {
    console.warn(`[sei] second cloud route not installed: ${(err as Error)?.message ?? err}`);
  }
}

/** Which address main uses now ('main' = the normal one). */
export function currentCloudRoute(): Route {
  return route?.state.route ?? 'main';
}

/** SEI_CLOUD_ROUTE for a bot about to be forked. */
export function cloudRouteForBot(): string | undefined {
  return route ? JSON.stringify(route.state) : undefined;
}

/** A bot changed the route: main, the file and the other bots follow. */
export function cloudRouteFromBot(state: unknown): void {
  if (route?.adopt(state)) changed(route.state);
}

/** Told on every change, for the bots that are running. */
export function onCloudRouteChange(listener: (state: RouteState) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Test seam. */
export function setCloudRouteForTest(r: DirectRoute | null): void {
  route = r;
}
