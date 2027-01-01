/**
 * New moving faces for one's own companions (270102, T905). Everyone keeps
 * WorldLink and every face there is; having a NEW one made for an own
 * companion is for subscribers and comes out of their usage. sei-proxy
 * decides all of it (GET /anima/v1/offer, POST /anima/v1/faces); this is what
 * the app reads from its answers. No money figures here: the price is only
 * ever shown as a share of the usage.
 */
import type { AnimaFailure } from './anima';

export interface NewFaceOffer {
  /** The cloud said so; false: it could not be asked (offline, signed out, an error), which looks like off. */
  answered: boolean;
  /** New faces can be ordered at all. False: nothing about them is offered anywhere. */
  on: boolean;
  /** on = false because this month's are used up for everyone, not because they are switched off. */
  monthUsedUp: boolean;
  subscribed: boolean;
  /** Sent back with the order, so nobody pays another price than the one on screen. Never shown. */
  priceUnits: number;
  /** The price as a percentage of a period's usage: their own plan's, or Quest's for someone without one. */
  usesPct: number;
  /** Enough usage left for one. */
  enough: boolean;
  /** When the usage fills up again. */
  resetsAt: string | null;
  /** They may order another one this week. */
  mayOrder: boolean;
  nextAt: string | null;
}

export const NEW_FACE_OFF: NewFaceOffer = {
  answered: false, on: false, monthUsedUp: false, subscribed: false, priceUnits: 0, usesPct: 0, enough: false, resetsAt: null, mayOrder: false, nextAt: null,
};

/**
 * Her face now:
 *  - none: an own companion without one (an earlier try that failed counts);
 *  - making / has / refused (this picture cannot get one, or the cloud gave up on it);
 *  - other: nothing to say (not theirs, her own model, signed out, offline).
 */
export type NewFaceLook = 'none' | 'making' | 'has' | 'refused' | 'other';

export interface NewFaceInfo {
  offer: NewFaceOffer;
  look: NewFaceLook;
}

/** How an order was answered. Everything but making / has took no usage; `network` is not known. */
export const NEW_FACE_ANSWERS = ['making', 'has', 'refused', 'not_subscribed', 'usage_empty', 'limit_person', 'limit_service', 'off', 'try_later', 'price_changed', 'network', 'error'] as const;
export type NewFaceAnswer = (typeof NEW_FACE_ANSWERS)[number];

/** Why an ordered face did not arrive: no face in the picture, or AnimaFailure. */
export type NewFaceFailure = 'refused' | AnimaFailure;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** GET /anima/v1/offer. Anything unexpected (an older proxy's 404 too) is off. */
export function parseOffer(status: number, body: unknown): NewFaceOffer {
  const b = obj(body);
  if (status !== 200) return { ...NEW_FACE_OFF, answered: status === 404 };
  const priceUnits = num(b.price_units), usesPct = num(b.uses_pct);
  return {
    answered: true,
    on: b.on === true && priceUnits > 0 && usesPct > 0,
    monthUsedUp: b.on === false && b.off_reason === 'limit',
    subscribed: b.subscribed === true,
    priceUnits,
    usesPct,
    enough: b.enough === true,
    resetsAt: str(b.resets_at),
    mayOrder: num(b.person_left) > 0,
    nextAt: str(b.person_next_at),
  };
}

/** A refused POST /anima/v1/faces (any status but 200). */
export function orderRefusal(status: number, body: unknown): NewFaceAnswer {
  const b = obj(body);
  switch (b.error) {
    case 'not_subscribed':
    case 'usage_empty':
    case 'price_changed':
    case 'off':
    case 'try_later':
      return b.error;
    case 'limit':
      return b.scope === 'person' ? 'limit_person' : 'limit_service';
    default:
      return 'error';
  }
}
