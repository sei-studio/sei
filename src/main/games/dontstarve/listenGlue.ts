/**
 * Bot runtime -> main glue for Don't Starve Together offers (shared by
 * botSupervisor.ts and the headless sweep, scripts/dst-sweep, so the sweep
 * drives exactly what the app runs).
 *
 *   {type:'dst-listen'}        the runtime's loopback listener is up (first
 *                              summon) or it wants a new body (respawn,
 *                              261104; follow across shards, 261212): hand
 *                              {port, token, ...} to the module's watcher. A
 *                              respawn or a move waits for main's answer,
 *                              {type:'dst-respawn-offer', ok, reason, ...}.
 *   {type:'dst-offer-cancel'}  the runtime stopped while an offer was queued.
 *   {type:'dst-world-query'}   261213: the body's link went silent; is the
 *                              world still heartbeating with the body in it
 *                              (a paused game) or not (closed, or the body
 *                              is gone)? Answered with {type:'dst-world'}.
 *
 * Returns true when the message was one of these (the caller stops there).
 */
import { DstListenMessageSchema, type DstWorldReply } from '../../../shared/dstIpc';
import type { DstGameModule, DstOfferResult } from './index';
import type { DstWatcher } from './watcher';

export type DstOfferModule = Pick<DstGameModule, 'setSummonOffer'> & {
  /** 261213: the world query reads the watcher's merged heartbeat. */
  watcherDst?: Pick<DstWatcher, 'latestHeartbeat'>;
};

export interface DstPortGlueArgs {
  module: DstOfferModule | null;
  characterId: string;
  data: unknown;
  /** Post {type:'dst-respawn-offer', ...} or {type:'dst-world', ...} back to the runtime. */
  reply: (msg: (DstOfferResult & { type: 'dst-respawn-offer' }) | DstWorldReply) => void;
  warn: (msg: string) => void;
}

export async function handleDstPortMessage(a: DstPortGlueArgs): Promise<boolean> {
  const type = (a.data as { type?: string } | null)?.type;
  if (type === 'dst-offer-cancel') {
    await a.module?.setSummonOffer?.(a.characterId, null)?.catch(() => undefined);
    return true;
  }
  if (type === 'dst-world-query') {
    let hb: ReturnType<DstWatcher['latestHeartbeat']> = null;
    try { hb = a.module?.watcherDst?.latestHeartbeat() ?? null; } catch { hb = null; }
    try {
      // Open only while the heartbeat still reports the body (`bot`): with an
      // older helper (no pings) a body removed without a word left a beating
      // world, and the runtime held it as "paused" until the cap (QA bug 2).
      const open = hb != null && typeof hb.bot === 'number';
      a.reply({ type: 'dst-world', open, ...(open && typeof hb?.paused === 'boolean' ? { paused: hb.paused } : {}) });
    } catch { /* port gone: the bot's own watchdog ends it */ }
    return true;
  }
  if (type !== 'dst-listen') return false;
  let answers = false;
  const answer = (r: DstOfferResult): void => {
    try { a.reply({ type: 'dst-respawn-offer', ...r }); } catch { /* port gone: the bot's own deadline ends it */ }
  };
  try {
    const msg = DstListenMessageSchema.parse(a.data);
    answers = msg.respawn === true || msg.migrate === true;
    const res = await a.module?.setSummonOffer?.(a.characterId, {
      port: msg.port,
      token: msg.token,
      respawn: msg.respawn,
      nearUserid: msg.nearUserid,
      migrate: msg.migrate,
      fromShard: msg.fromShard,
      carry: msg.carry,
    });
    // A respawn or a move waits on this answer (no host = the session ends
    // instead of a body at the portal).
    if (answers) answer(res ?? { ok: false, reason: 'no_world' });
  } catch (err) {
    a.warn(`dst-listen handoff failed for ${a.characterId}: ${(err as Error).message}`);
    if (answers) answer({ ok: false, reason: 'no_world' });
  }
  return true;
}
