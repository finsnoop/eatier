const { isMaintenanceMode } = require('../utils/tenantSettings');
const { extractToken, resolveUser } = require('./auth');

// Always reachable during maintenance, so an admin can sign in and switch it off
// and monitoring keeps working.
const ALWAYS_OPEN = [
  /^\/api\/auth\/(login|refresh|logout|verify)$/,
  /^\/api\/(ping|health)$/,
  /^\/health$/,
  /^\/api\/system-status/,
  /^\/api\/payments\/zapper\/webhook$/
];

/**
 * Blocks every request except platform admins while maintenance mode is on.
 * Admin status comes from user_roles (via the shared session check); the old
 * implementation read users.role, which admin accounts do not have, so enabling
 * maintenance mode locked the admins out too.
 */
async function checkMaintenanceMode(req, res, next) {
  try {
    if (!(await isMaintenanceMode())) return next();
    if (ALWAYS_OPEN.some(rx => rx.test(req.path))) return next();

    const token = extractToken(req);
    if (token) {
      try {
        const outcome = await resolveUser(token);
        if (outcome.user && outcome.user.roles.includes('Itiyum Admin')) return next();
      } catch (_) { /* invalid token: treat as a visitor */ }
    }

    return res.status(503).json({
      error: 'Service Unavailable',
      message: 'The platform is currently undergoing maintenance. Please try again later.',
      maintenanceMode: true
    });
  } catch (error) {
    console.error('Error checking maintenance mode:', error.message);
    next(); // fail open
  }
}

module.exports = checkMaintenanceMode;
