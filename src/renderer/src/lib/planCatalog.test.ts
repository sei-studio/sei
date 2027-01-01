// Vitest tests for planCatalog (260725 server-driven pricing).
//
// The normalizers are the seam between the proxy's plan_config/topup_config
// rows (cents + credits + optional blurb) and the copy every money surface
// renders — including the legally disclosed amounts — so the formatting
// contract is pinned here.

import { afterEach, describe, it, expect } from 'vitest';
import type { PricingCatalog } from '@shared/ipc';
import {
  PLANS,
  TOP_UPS,
  plansFromCatalog,
  topUpsFromCatalog,
  planCard,
  planChargeUsd,
  planDetails,
  planHoursNote,
  planFaces,
  type PlanCard,
  planBlurb,
  planLabel,
  planName,
  topUpCreditsLine,
} from './planCatalog';
import { DICTIONARIES, useLangStore, type UiLanguage } from './i18n';
import { formatResetsIn, resetsInLine } from './formatResetsIn';

const SERVER_LAUNCH: PricingCatalog = {
  plans: [
    { tier: 'free', name: 'Free', price_cents: 0, weekly_credits: 100, blurb: null },
    { tier: 'quest', name: 'Quest', price_cents: 800, weekly_credits: 800, blurb: null },
    { tier: 'party', name: 'Party', price_cents: 1800, weekly_credits: 2400, blurb: null },
  ],
  topups: [
    { kind: 'topup_small', name: '800 Credits', price_cents: 500, credits: 800, blurb: null },
    {
      kind: 'topup_large',
      name: '3600 Credits',
      price_cents: 2000,
      credits: 3600,
      blurb: '3200 credits + 400 bonus',
    },
  ],
};

describe('plansFromCatalog', () => {
  it('reproduces the bundled launch copy from the launch server rows', () => {
    // The bundled PLANS are the offline fallback for exactly these rows, so
    // the normalized output must match them field for field.
    expect(plansFromCatalog(SERVER_LAUNCH)).toEqual(PLANS);
  });

  it('reflects a server-side price retune, including the disclosure form', () => {
    const retuned: PricingCatalog = {
      ...SERVER_LAUNCH,
      plans: SERVER_LAUNCH.plans.map((p) =>
        p.tier === 'quest' ? { ...p, price_cents: 950, weekly_credits: 1000 } : p,
      ),
    };
    const cards = plansFromCatalog(retuned);
    const quest = planCard(cards, 'quest');
    expect(quest.price).toBe('$9.50');
    expect(quest.chargeUsd).toBe('$9.50');
    // A null server blurb falls back to the bundled line.
    // It must NEVER derive a credit amount; allowances are not shown in-app.
    expect(quest.blurb).toBe('For casual play');
    expect(quest.blurb).not.toMatch(/credit/i);
    // The legal helpers read the same cards, so the disclosures move with it.
    expect(planChargeUsd(cards, 'quest')).toBe('$9.50');
  });

  it('lets a server blurb override the derived credits line', () => {
    const withBlurb: PricingCatalog = {
      ...SERVER_LAUNCH,
      plans: SERVER_LAUNCH.plans.map((p) =>
        p.tier === 'party' ? { ...p, blurb: 'Best for whole parties' } : p,
      ),
    };
    expect(planCard(plansFromCatalog(withBlurb), 'party').blurb).toBe('Best for whole parties');
  });

  it('keeps Free free of price qualifier and disclosure amount', () => {
    const free = planCard(plansFromCatalog(SERVER_LAUNCH), 'free');
    expect(free.priceQualifier).toBeNull();
    expect(free.chargeUsd).toBeNull();
  });
});

describe('topUpsFromCatalog', () => {
  it('reproduces the bundled launch copy from the launch server rows', () => {
    expect(topUpsFromCatalog(SERVER_LAUNCH)).toEqual(TOP_UPS);
  });

  it('carries a NEW server package through untouched (the 260725 point)', () => {
    const withNewPack: PricingCatalog = {
      ...SERVER_LAUNCH,
      topups: [
        ...SERVER_LAUNCH.topups,
        { kind: 'topup_mega', name: '10000 Credits', price_cents: 5000, credits: 10_000, blurb: null },
      ],
    };
    const packs = topUpsFromCatalog(withNewPack);
    const mega = packs.find((p) => p.kind === 'topup_mega');
    expect(mega).toEqual({
      kind: 'topup_mega',
      price: '$50',
      credits: '10,000 credits',
    });
  });
});

describe('localized plan display (261104)', () => {
  afterEach(() => useLangStore.getState().setLang('en'));

  it('keeps English unchanged', () => {
    expect(planName(PLANS, 'free')).toBe('Free');
    expect(planLabel(PLANS, 'free')).toBe('Free plan');
    expect(planLabel(PLANS, 'quest')).toBe('Quest plan');
    expect(planBlurb(planCard(PLANS, 'party'))).toBe('For heavy play');
    expect(topUpCreditsLine('3200 credits + 400 bonus')).toBe('3200 credits + 400 bonus');
    expect(topUpCreditsLine('800 credits')).toBe('800 credits');
  });

  it('translates Free, the blurbs and the credit lines; Quest and Party stay brand names', () => {
    useLangStore.getState().setLang('ru');
    expect(planName(PLANS, 'free')).not.toBe('Free');
    expect(planName(PLANS, 'quest')).toBe('Quest');
    expect(planLabel(PLANS, 'free')).not.toMatch(/Free/);
    expect(planLabel(PLANS, 'party')).toContain('Party');
    for (const p of PLANS) expect(planBlurb(p)).not.toBe(p.blurb);
    expect(topUpCreditsLine('3200 credits + 400 bonus')).toMatch(/^3200 \S+ \+ 400 /);
    expect(topUpCreditsLine('800 credits')).toMatch(/^800 /);
    expect(topUpCreditsLine('800 credits')).not.toMatch(/credits/);
  });

  it('shows an unknown server line as sent', () => {
    useLangStore.getState().setLang('ja');
    expect(topUpCreditsLine('Limited pack!')).toBe('Limited pack!');
    expect(planBlurb({ ...planCard(PLANS, 'free'), blurb: 'Brand new blurb.' })).toBe('Brand new blurb.');
    expect(planName([{ ...planCard(PLANS, 'free'), name: 'Starter' }], 'free')).toBe('Starter');
  });

  it('localizes the reset countdown units', () => {
    const now = Date.parse('2026-11-04T00:00:00Z');
    const at = new Date(now + (2 * 1440 + 23 * 60 + 5) * 60_000).toISOString();
    expect(formatResetsIn(at, now)).toBe('2d 23h');
    expect(resetsInLine(formatResetsIn(new Date(now + 30_000).toISOString(), now))).toBe('Resets soon');
    useLangStore.getState().setLang('ja');
    expect(formatResetsIn(at, now)).toBe('2日23時間');
    useLangStore.getState().setLang('ru');
    expect(resetsInLine(formatResetsIn(at, now))).not.toMatch(/\d+d|\d+h/);
  });
});

describe('plan card lines (261231): the same amount of text on every card', () => {
  afterEach(() => useLangStore.getState().setLang('en'));
  const lines = (cards = plansFromCatalog(SERVER_LAUNCH)): string[][] => cards.map((c) => [planBlurb(c), ...planDetails(c.tier)]);
  const EN = [
    ['No setup', 'A little play every day', 'More on your first day'],
    ['For casual play', '7h of gaming', 'or 20h of calls'],
    ['For heavy play', '20h of gaming', 'or 60h of calls'],
  ];
  const withBlurbs = (blurbs: Array<string | null>): PlanCard[] =>
    plansFromCatalog({ ...SERVER_LAUNCH, plans: SERVER_LAUNCH.plans.map((p, i) => ({ ...p, blurb: blurbs[i] })) });

  it('one line, then two, on Free, Quest and Party', () => {
    expect(lines()).toEqual(EN);
    expect(lines([...PLANS])).toEqual(EN);
  });

  it('keeps that shape with what the server sends today', () => {
    expect(lines(withBlurbs(['Give Sei a try!', 'Best for texting and calling.', '3x Quest usage. Best for gaming.']))).toEqual(EN);
  });

  it('a new server line is shown when it is short, and never makes one card longer', () => {
    const cards = withBlurbs(['Play for free', 'For playing now and then, and for calling whenever you like', '  ']);
    expect(lines(cards).map((l) => l[0])).toEqual(['Play for free', 'For casual play', 'For heavy play']);
  });

  it.each(Object.keys(DICTIONARIES) as UiLanguage[])('%s: translated, short, with the same numbers', (lang) => {
    useLangStore.getState().setLang(lang);
    const own = lines();
    own.flat().forEach((l, i) => {
      expect(l).not.toBe(EN.flat()[i]);
      expect(l.length).toBeLessThanOrEqual(30);
    });
    expect(own.map((l) => l.join(' ').match(/\d+/g))).toEqual([null, ['7', '20'], ['20', '60']]);
    expect(planHoursNote()).toMatch(/3/);
    expect(planHoursNote()).not.toContain('Hours are');
    expect(planHoursNote(true)).toMatch(/3/);
    expect(planHoursNote(true)).not.toContain('Hours are');
    for (const tier of ['free', 'quest', 'party'] as const) {
      const own = planFaces(tier);
      expect(own.length).toBeLessThanOrEqual(30);
      useLangStore.getState().setLang('en');
      expect(own).not.toBe(planFaces(tier));
      useLangStore.getState().setLang(lang);
    }
  });
});
