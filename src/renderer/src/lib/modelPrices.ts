/**
 * What a Claude model costs, for the two places one is picked (My keys and
 * the first-run setup). Product call 261227: an own Anthropic key answers with
 * the picked model, so the price stands next to each. The numbers and their
 * date are in shared/llmUsage.ts.
 */
import { ANTHROPIC_PRICES_DATE, pickerPriceFor, priceUsd } from '@shared/llmUsage';
import { uiLocale, type useT } from './i18n';

/** ` · $4 / $20` (per million tokens read / written), or '' when not known. */
export function modelPriceText(provider: string, model: string): string {
  const p = pickerPriceFor(provider, model);
  return p ? ` \u00b7 ${priceUsd(p.in)} / ${priceUsd(p.out)}` : '';
}

/** The line under the picker: what the picked model costs, in words. */
export function modelPriceNote(model: string, t: ReturnType<typeof useT>): string {
  const p = pickerPriceFor('anthropic', model);
  if (!p) return t('Your companions talk with the model you pick, and Anthropic charges your key for it.');
  const [y, m, d] = ANTHROPIC_PRICES_DATE.split('-').map(Number);
  let date = ANTHROPIC_PRICES_DATE;
  try {
    date = new Intl.DateTimeFormat(uiLocale(), { dateStyle: 'medium' }).format(new Date(y, m - 1, d));
  } catch {
    /* the plain date will do */
  }
  return t(
    'Your companions talk with the model you pick. Anthropic charges your key {in} per million tokens read and {out} per million written (price on {date}).',
    { in: priceUsd(p.in), out: priceUsd(p.out), date },
  );
}
