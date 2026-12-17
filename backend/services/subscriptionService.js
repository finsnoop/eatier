const pool = require('../config/database');

/**
 * Resolve the feature limits granted by a user's ACTIVE subscription plan.
 * -1 means "unlimited" (used by Enterprise plans).
 * When the user has no active subscription we fall back to the lowest tier so
 * nothing is ever accidentally granted above what was paid for.
 */
async function getUserPlanLimits(userId) {
  const result = await pool.query(`
    SELECT
      us.plan_id, us.billing_cycle, us.current_price, us.status,
      sp.name as plan_name, sp.plan_code,
      sp.features, sp.max_menu_items, sp.max_images, sp.max_locations, sp.advertising_credits
    FROM user_subscriptions us
    JOIN subscription_plans sp ON us.plan_id = sp.id
    WHERE us.user_id = $1 AND us.status = 'active'
    ORDER BY us.updated_at DESC
    LIMIT 1
  `, [userId]);

  const row = result.rows[0];

  if (!row) {
    return {
      hasActivePlan: false,
      plan_name: 'Starter',
      features: {},
      max_menu_items: 10,
      max_images: 5,
      max_locations: 1,
      advertising_credits: 0
    };
  }

  return {
    hasActivePlan: true,
    plan_id: row.plan_id,
    plan_code: row.plan_code,
    plan_name: row.plan_name,
    billing_cycle: row.billing_cycle,
    current_price: parseFloat(row.current_price || 0),
    features: row.features || {},
    max_menu_items: row.max_menu_items == null ? -1 : parseInt(row.max_menu_items),
    max_images: row.max_images == null ? -1 : parseInt(row.max_images),
    max_locations: row.max_locations == null ? -1 : parseInt(row.max_locations),
    advertising_credits: parseFloat(row.advertising_credits || 0)
  };
}

/**
 * Convenience: resolve the plan limits for the owner of a given business.
 */
async function getBusinessPlanLimits(businessId) {
  const owner = await pool.query(
    'SELECT owner_id FROM businesses WHERE id = $1',
    [businessId]
  );
  if (owner.rows.length === 0) {
    return null;
  }
  return getUserPlanLimits(owner.rows[0].owner_id);
}

/**
 * Returns true when a numeric limit is reached (-1 = unlimited).
 */
function isLimitReached(limit, currentCount) {
  return limit !== -1 && currentCount >= limit;
}

/**
 * True when a user's active plan grants a given feature flag.
 */
function hasFeature(features, key) {
  return !!(features && features[key] === true);
}

module.exports = { getUserPlanLimits, getBusinessPlanLimits, isLimitReached, hasFeature };
