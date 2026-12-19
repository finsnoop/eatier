const jwt = require('jsonwebtoken');
const pool = require('../config/database');

// SECURITY: tokens are only ever HS256. Pinning the algorithm stops algorithm
// confusion attacks (e.g. a token claiming "none" or an asymmetric algorithm).
const JWT_VERIFY_OPTIONS = { algorithms: ['HS256'] };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Roles in order of privilege, used to pick the backward-compatible `role` field.
// Previously this was the alphabetically first role, so a user holding both
// "Business Owner" and "Itiyum Admin" was treated as a business owner.
const ROLE_PRIORITY = ['Itiyum Admin', 'Business Owner', 'Specialist', 'Food Enthusiast', 'Normal User'];

// Role names in existing databases are not always stored in the same format
// ("Itiyum Admin", "itiyum admin", "ITIYUM_ADMIN"...). Normalise them to the canonical
// names every permission check uses, so a formatting difference can never lock users
// out (or let a near-miss name slip past). Unknown roles are kept as-is.
const CANONICAL_ROLES = {
  itiyum_admin: 'Itiyum Admin',
  business_owner: 'Business Owner',
  specialist: 'Specialist',
  food_enthusiast: 'Food Enthusiast',
  normal_user: 'Normal User'
};
const roleKey = (name) => String(name).trim().toLowerCase().replace(/[\s_-]+/g, '_');
const canonicalRole = (name) => CANONICAL_ROLES[roleKey(name)] || name;

// `tokens_valid_after` lets us revoke every token issued before a password change,
// reset or forced sign-out. The column is created idempotently once per process
// so authentication can never fail because a migration has not been applied yet.
let revocationColumnReady = null;
function ensureRevocationColumn() {
  if (!revocationColumnReady) {
    revocationColumnReady = pool
      .query('ALTER TABLE users ADD COLUMN IF NOT EXISTS tokens_valid_after TIMESTAMP WITH TIME ZONE')
      .catch((err) => {
        revocationColumnReady = null;
        throw err;
      });
  }
  return revocationColumnReady;
}

const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;

/**
 * The browser app authenticates with the httpOnly `access_token` cookie (scripts
 * cannot read it). API clients may still send `Authorization: Bearer <jwt>`.
 * Placeholder headers left by old frontend code ("Bearer null") are ignored so they
 * cannot mask a valid cookie.
 */
function extractToken(req) {
  const authHeader = req.headers['authorization'];
  const headerToken = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : null;
  if (headerToken && JWT_SHAPE.test(headerToken)) return headerToken;
  return req.cookies?.access_token || null;
}

/**
 * Verify a token and load the user with roles/permissions.
 * Returns { user } on success or { status, body } describing the failure.
 */
async function resolveUser(token) {
  const decoded = jwt.verify(token, process.env.JWT_SECRET, JWT_VERIFY_OPTIONS);
  if (decoded.typ && decoded.typ !== 'access') {
    return { status: 401, body: { error: 'Authentication failed', message: 'Invalid token' } };
  }

  await ensureRevocationColumn();
  const result = await pool.query(`
    SELECT
      u.id,
      u.email,
      u.first_name,
      u.last_name,
      u.tenant_id,
      u.account_status,
      u.tokens_valid_after,
      t.slug as tenant_slug,
      t.status as tenant_status,
      array_agg(DISTINCT r.name) as roles,
      array_agg(DISTINCT p.name) as permissions
    FROM users u
    LEFT JOIN tenants t ON u.tenant_id = t.id
    LEFT JOIN user_roles ur ON u.id = ur.user_id
    LEFT JOIN roles r ON ur.role_id = r.id
    LEFT JOIN role_permissions rp ON r.id = rp.role_id
    LEFT JOIN permissions p ON rp.permission_id = p.id
    WHERE u.id = $1
    GROUP BY u.id, u.email, u.first_name, u.last_name, u.tenant_id, u.account_status,
             u.tokens_valid_after, t.slug, t.status
  `, [decoded.userId]);

  if (result.rows.length === 0) {
    return { status: 401, body: { error: 'Authentication failed', message: 'User not found' } };
  }

  const user = result.rows[0];

  // The token must belong to the user's current tenant.
  if (!user.tenant_id || !user.tenant_slug || user.tenant_id !== (decoded.tenant_id ?? decoded.tenantId)) {
    return { status: 401, body: { error: 'Please sign in again to confirm your workspace.' } };
  }

  // Tokens issued before a password change / forced sign-out are revoked.
  if (user.tokens_valid_after && decoded.iat &&
      decoded.iat * 1000 < new Date(user.tokens_valid_after).getTime() - 1000) {
    return { status: 401, body: { error: 'Authentication failed', message: 'Session revoked. Please sign in again.' } };
  }

  if (user.account_status !== 'active') {
    return { status: 403, body: { error: 'Account not active', message: 'Your account is not active. Please contact support.' } };
  }

  if (user.tenant_status && ['suspended', 'inactive', 'disabled', 'deleted', 'frozen'].includes(user.tenant_status)) {
    return { status: 403, body: { error: 'Workspace not active', message: 'This workspace is not active. Please contact support.' } };
  }

  const userRoles = [...new Set((user.roles || []).filter(Boolean).map(canonicalRole))];
  const userPermissions = (user.permissions || []).filter(Boolean);
  const roles = userRoles.length > 0 ? userRoles : ['Normal User'];
  const primary = ROLE_PRIORITY.find(r => roles.includes(r)) || roles[0];

  return {
    user: {
      id: user.id,
      userId: user.id, // Alias for backward compatibility
      email: user.email,
      firstName: user.first_name,
      lastName: user.last_name,
      tenant_id: user.tenant_id,
      tenantSlug: user.tenant_slug,
      roles,
      permissions: userPermissions,
      role: primary.toLowerCase().replace(/ /g, '_')
    }
  };
}

/**
 * Authentication middleware - Verifies JWT token and attaches user to request
 */
async function authenticateToken(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Authentication required', message: 'No token provided' });
    }

    const outcome = await resolveUser(token);
    if (!outcome.user) return res.status(outcome.status).json(outcome.body);

    res.set('Cache-Control', 'private, no-store');
    req.user = outcome.user;
    next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'NotBeforeError') {
      return res.status(401).json({ error: 'Authentication failed', message: 'Invalid token' });
    }
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Authentication failed', message: 'Token expired' });
    }
    console.error('Authentication error:', error.message);
    return res.status(500).json({ error: 'Authentication error', message: 'Internal server error' });
  }
}

/**
 * Optional authentication - Attaches user if token is valid, but doesn't require it
 */
async function optionalAuth(req, res, next) {
  try {
    const token = extractToken(req);
    if (!token) return next();
    const outcome = await resolveUser(token);
    if (outcome.user) {
      req.user = outcome.user;
      res.set('Cache-Control', 'private, no-store');
    }
    next();
  } catch (error) {
    next();
  }
}

const hasRole = (req, role) => (req.user?.roles || []).includes(role);
const isAdmin = (req) => hasRole(req, 'Itiyum Admin');

/**
 * Require admin role
 */
function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  if (!isAdmin(req)) {
    return res.status(403).json({ error: 'Forbidden', message: 'Admin access required' });
  }
  next();
}

/**
 * Require business owner role
 */
function requireBusinessOwner(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  if (!hasRole(req, 'Business Owner') && !isAdmin(req)) {
    return res.status(403).json({ error: 'Forbidden', message: 'Business owner access required' });
  }
  next();
}

/**
 * Require specific permission(s)
 * Usage: requirePermission('Create Users') or requirePermission(['Create Users', 'Delete Users'])
 */
function requirePermission(requiredPermissions) {
  const permissions = Array.isArray(requiredPermissions) ? requiredPermissions : [requiredPermissions];
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    const userPermissions = req.user.permissions || [];
    if (!permissions.some(perm => userPermissions.includes(perm))) {
      // Do not echo the caller's permission set back: it maps the RBAC model for an attacker.
      return res.status(403).json({ error: 'Forbidden', message: 'You do not have permission to do this' });
    }
    next();
  };
}

/**
 * Require specific role(s)
 * Usage: requireRole('Itiyum Admin') or requireRole(['Itiyum Admin', 'Business Owner'])
 */
function requireRole(requiredRoles) {
  const roles = Array.isArray(requiredRoles) ? requiredRoles : [requiredRoles];
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    if (!roles.some(role => hasRole(req, role))) {
      return res.status(403).json({ error: 'Forbidden', message: 'You do not have access to this area' });
    }
    next();
  };
}

async function requireOwnedBusiness(req, res, next) {
  try {
    if (!UUID_RE.test(String(req.params.businessId))) return res.status(404).json({ error: 'Business unavailable' });
    const result = await pool.query(
      'SELECT 1 FROM businesses WHERE id = $1 AND owner_id = $2 AND tenant_id = $3',
      [req.params.businessId, req.user.id, req.user.tenant_id]);
    if (!result.rows.length) return res.status(404).json({ error: 'Business unavailable' });
    next();
  } catch (err) { next(err); }
}

/**
 * Revoke every token issued for a user before now (password change, reset,
 * account freeze, "sign out everywhere").
 */
async function revokeUserTokens(userId, db = pool) {
  await ensureRevocationColumn();
  await db.query('UPDATE users SET tokens_valid_after = NOW() WHERE id = $1', [userId]);
}

const requireAdvertiser = requireRole(['Business Owner', 'Specialist', 'Itiyum Admin']);
const requireSpecialist = requireRole('Specialist');

module.exports = {
  requireAdvertiser, requireSpecialist, requireOwnedBusiness,
  authenticateToken,
  optionalAuth,
  requireAdmin,
  requireBusinessOwner,
  requirePermission,
  requireRole,
  revokeUserTokens,
  ensureRevocationColumn,
  resolveUser,
  extractToken,
  isAdmin,
  UUID_RE,
  canonicalRole,
  JWT_VERIFY_OPTIONS
};
