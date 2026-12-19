const pool = require('../config/database');

/**
 * Entitlements: what a user's plan lets them do right now.
 *
 *   active  - a paid (or free) subscription whose period has not ended
 *   trial   - a business owner within TRIAL_DAYS of creating their first venue:
 *             gets the entry (Starter) plan's features
 *   expired / none - no current plan: features paused, the venue stays listed
 *
 * -1 means "unlimited" for numeric limits. Results are cached briefly; every code
 * path that changes a subscription calls clearEntitlementCache(userId).
 */
const TRIAL_DAYS = 14;
const CACHE_MS = 30 * 1000;
const cache = new Map();

const NO_PLAN_LIMITS = { max_menu_items: 10, max_images: 5, max_locations: 1, advertising_credits: 0 };

function num(v) {
  return v == null ? -1 : parseInt(v, 10);
}

async function entryPlan(userType) {
  const { rows } = await pool.query(`
    SELECT sp.* FROM subscription_plans sp JOIN tenants t ON t.id = sp.tenant_id
    WHERE t.slug = 'itiyum' AND sp.user_type = $1 AND sp.is_active
    ORDER BY sp.monthly_price ASC, sp.display_order ASC LIMIT 1`, [userType]);
  return rows[0] || null;
}

async function computeLimits(userId) {
  const { rows } = await pool.query(`
    SELECT us.status, us.end_date, us.billing_cycle, us.current_price, us.plan_id,
           us.pending_plan_id, us.pending_change_at, us.pending_billing_cycle,
           sp.name AS plan_name, sp.plan_code, sp.user_type, sp.features, sp.max_menu_items,
           sp.max_images, sp.max_locations, sp.advertising_credits, sp.monthly_price,
           pp.name AS pending_plan_name
    FROM user_subscriptions us
    JOIN subscription_plans sp ON us.plan_id = sp.id
    LEFT JOIN subscription_plans pp ON pp.id = us.pending_plan_id
    WHERE us.user_id = $1
    LIMIT 1`, [userId]);
  const sub = rows[0];
  const now = Date.now();
  const pending = sub?.pending_plan_id
    ? { plan_id: sub.pending_plan_id, plan_name: sub.pending_plan_name, effective_at: sub.pending_change_at, billing_cycle: sub.pending_billing_cycle }
    : null;

  if (sub && sub.status === 'active' && (!sub.end_date || new Date(sub.end_date).getTime() > now)) {
    return {
      hasActivePlan: true,
      status: 'active',
      plan_id: sub.plan_id,
      plan_code: sub.plan_code,
      plan_name: sub.plan_name,
      billing_cycle: sub.billing_cycle,
      current_price: parseFloat(sub.current_price || 0),
      end_date: sub.end_date,
      pending_change: pending,
      features: sub.features || {},
      max_menu_items: num(sub.max_menu_items),
      max_images: num(sub.max_images),
      max_locations: num(sub.max_locations),
      advertising_credits: parseFloat(sub.advertising_credits || 0)
    };
  }

  // Business trial: Starter features for the first TRIAL_DAYS after the first venue
  const first = await pool.query('SELECT MIN(created_at) AS first FROM businesses WHERE owner_id = $1', [userId]);
  const firstAt = first.rows[0]?.first ? new Date(first.rows[0].first).getTime() : null;
  if (firstAt && firstAt + TRIAL_DAYS * 86400000 > now) {
    const plan = await entryPlan('business_owner');
    if (plan) {
      return {
        hasActivePlan: true,
        status: 'trial',
        plan_id: plan.id,
        plan_code: plan.plan_code,
        plan_name: `${plan.name} (trial)`,
        trial_ends_at: new Date(firstAt + TRIAL_DAYS * 86400000),
        pending_change: null,
        features: plan.features || {},
        max_menu_items: num(plan.max_menu_items),
        max_images: num(plan.max_images),
        max_locations: num(plan.max_locations),
        advertising_credits: 0
      };
    }
  }

  return {
    hasActivePlan: false,
    status: sub ? (sub.status === 'active' ? 'expired' : sub.status) : 'none',
    plan_id: sub?.plan_id || null,
    plan_name: sub ? `${sub.plan_name} (${sub.status === 'active' ? 'expired' : sub.status})` : 'No plan',
    end_date: sub?.end_date || null,
    pending_change: pending,
    features: {},
    ...NO_PLAN_LIMITS
  };
}

async function getUserPlanLimits(userId) {
  const hit = cache.get(userId);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = await computeLimits(userId);
  cache.set(userId, { value, until: Date.now() + CACHE_MS });
  if (cache.size > 5000) cache.delete(cache.keys().next().value);
  return value;
}

function clearEntitlementCache(userId) {
  if (userId) cache.delete(userId); else cache.clear();
}

/** Resolve the plan limits for the owner of a given business. */
async function getBusinessPlanLimits(businessId) {
  const owner = await pool.query('SELECT owner_id FROM businesses WHERE id = $1', [businessId]);
  if (owner.rows.length === 0) return null;
  return getUserPlanLimits(owner.rows[0].owner_id);
}

/** True when a numeric limit is reached (-1 = unlimited). */
function isLimitReached(limit, currentCount) {
  return limit !== -1 && currentCount >= limit;
}

/** True when a plan grants a feature flag. */
function hasFeature(features, key) {
  return !!(features && features[key] === true);
}

/** True when the owner of a business is entitled to a feature. */
async function businessHasFeature(businessId, key) {
  const limits = await getBusinessPlanLimits(businessId);
  return !!limits && hasFeature(limits.features, key);
}

/** What a business can offer diners right now (used by public pages and checks). */
async function getBusinessCapabilities(businessId) {
  const limits = await getBusinessPlanLimits(businessId);
  const f = limits?.features || {};
  return {
    reservations: hasFeature(f, 'reservationSystem'),
    onlineOrdering: hasFeature(f, 'onlineOrdering'),
    loyalty: hasFeature(f, 'loyaltyProgram'),
    socialLinks: hasFeature(f, 'socialMediaIntegration'),
    branding: hasFeature(f, 'customBranding'),
    reviewReplies: hasFeature(f, 'reviewManagement'),
    newsletter: hasFeature(f, 'emailMarketing')
  };
}

module.exports = {
  TRIAL_DAYS,
  getUserPlanLimits,
  getBusinessPlanLimits,
  getBusinessCapabilities,
  businessHasFeature,
  clearEntitlementCache,
  isLimitReached,
  hasFeature,
  entryPlan
};
