// Single source of truth for plan feature labels, in the order they should display.
// Mirrors the `features` metadata in subscription_plans so the UI never shows a
// feature the backend won't grant.

interface ResolvePlan {
  max_menu_items?: number | null;
  max_locations?: number | null;
  advertising_credits?: number | null;
}

const CATALOG: { key: string; label: (p: ResolvePlan) => string }[] = [
  { key: 'reviewManagement', label: () => 'Review management' },
  { key: 'reservationSystem', label: () => 'Reservation System' },
  { key: 'loyaltyProgram', label: () => 'Loyalty Program' },
  { key: 'onlineOrdering', label: () => 'Online Ordering' },
  { key: 'analyticsAccess', label: () => 'Analytics Access' },
  { key: 'seoOptimization', label: () => 'SEO Optimization' },
  { key: 'socialMediaIntegration', label: () => 'Social Media Integration' },
  { key: 'multiLocation', label: (p) => (p.max_locations ?? 0) < 0 ? 'Multi-location support (unlimited locations)'
      : `Multi-location support (up to ${p.max_locations || 1} locations)` },
  { key: 'customBranding', label: () => 'Custom Branding' },
  { key: 'emailMarketing', label: () => 'Email Marketing' },
  { key: 'prioritySupport', label: () => 'Priority support' },
  { key: 'advancedAnalytics', label: () => 'Advanced analytics' },
  { key: 'competitorAnalysis', label: () => 'Competitor Analysis' },
  { key: 'apiAccess', label: () => 'API access' },
  { key: 'whiteLabel', label: () => 'White Label' },
  { key: 'dedicatedManager', label: () => 'Dedicated account manager' },
  { key: 'customIntegrations', label: () => 'Custom Integrations' },
  { key: 'menuManagement', label: (p) => `Up to ${p.max_menu_items || 'unlimited'} menu items` },
  { key: 'onlineBookings', label: () => 'Online table bookings' },
  { key: 'analytics', label: () => 'Analytics dashboard' },
  { key: 'marketingTools', label: () => 'Marketing tools' },
  { key: 'portfolioShowcase', label: () => 'Portfolio showcase' },
  { key: 'clientBookings', label: () => 'Client booking system' },
  { key: 'exclusiveContent', label: () => 'Exclusive content access' },
  { key: 'earlyAccess', label: () => 'Early access to features' },
  { key: 'adFreeExperience', label: () => 'Ad-free experience' }
];

export function resolvePlanFeatures(features: any, plan: ResolvePlan = {}): string[] {
  if (Array.isArray(features)) return features.map(String);
  const f = (features && typeof features === 'object') ? features : {};
  const list: string[] = [];
  for (const entry of CATALOG) {
    if (f[entry.key]) list.push(entry.label(plan));
  }
  if ((plan.advertising_credits || 0) > 0) {
    list.push(`R${plan.advertising_credits} ad credits/month`);
  }
  return list.length > 0 ? list : ['Basic features included'];
}

export const PLAN_FEATURE_CATALOG = CATALOG;
