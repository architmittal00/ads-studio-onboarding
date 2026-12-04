import { currencySymbol, fromMinorUnits, normalizeObjective } from '@/launch-ad/lib/constants';
import type { AdsetLite, CampaignLite } from '@/launch-ad/lib/types';

/** Helpers for the campaign and ad set picker: how they read in a list, and whether the ad built first can go into them. */

function budgetText(c: { daily_budget?: string; lifetime_budget?: string }, currency: string) {
  const sym = currencySymbol(currency);
  if (c.daily_budget) return `${sym}${Number(fromMinorUnits(c.daily_budget, currency)).toLocaleString('en-IN')}/day`;
  if (c.lifetime_budget) return `${sym}${Number(fromMinorUnits(c.lifetime_budget, currency)).toLocaleString('en-IN')} lifetime`;
  return 'Ad set budgets';
}

const statusLabel = (s?: string) => (s === 'IN_PROCESS' ? 'ACTIVE' : s || '').replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

/** What the ad built first needs from its destination. */
export interface AdFit { isCatalog: boolean; catalogId: string }

/**
 * Why a campaign can't take the ad ('' when it can). Only a catalog ad is held back (a different catalog, or not a Sales campaign):
 * an ordinary image or video ad can go into any campaign, catalog ones included, which Meta accepts and this account already does.
 */
export function campaignFit(c: CampaignLite, fit: AdFit): string {
  const catalog = c.promoted_object?.product_catalog_id;
  if (fit.isCatalog && catalog && catalog !== fit.catalogId) return 'Uses a different catalog';
  if (fit.isCatalog && !catalog && normalizeObjective(c.objective) !== 'OUTCOME_SALES') return 'Catalog ads need a Sales campaign';
  return '';
}

/** Why an ad set can't take the ad ('' when it can): only a catalog ad is held back by catalog, and a dynamic creative ad set takes one ad only. */
export function adsetFit(a: AdsetLite, fit: AdFit): string {
  if (a.is_dynamic_creative) return 'Dynamic creative ad set: it takes one ad only';
  if (!fit.isCatalog) return '';
  const set = a.promoted_object?.product_set_id;
  if (set) return a.campaign?.promoted_object?.product_catalog_id === fit.catalogId ? '' : 'Uses a different catalog';
  return normalizeObjective(a.campaign?.objective) === 'OUTCOME_SALES' ? '' : 'Catalog ads need a Sales campaign';
}

export { budgetText, statusLabel };
