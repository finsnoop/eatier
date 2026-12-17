const { getUserPlanLimits, hasFeature } = require('../services/subscriptionService');

/**
 * Require the authenticated user's ACTIVE plan to grant a feature flag.
 * Use AFTER authenticateToken. Example:
 *   router.get('/foo', authenticateToken, requireFeature('advancedAnalytics'), handler)
 * Returns 403 with a clear "upgrade" message when not entitled.
 */
function requireFeature(featureKey) {
  return async (req, res, next) => {
    try {
      if (!req.user || !req.user.userId) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const limits = await getUserPlanLimits(req.user.userId);

      if (!hasFeature(limits.features, featureKey)) {
        return res.status(403).json({
          error: `Your current plan (${limits.plan_name}) does not include this feature. Please upgrade to unlock it.`,
          requiredFeature: featureKey,
          plan: limits.plan_name
        });
      }

      next();
    } catch (error) {
      console.error('Feature guard error:', error);
      return res.status(500).json({ error: 'Failed to check plan entitlement' });
    }
  };
}

module.exports = { requireFeature };
