const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const pool = require('../config/database');
const { revokeUserTokens, resolveUser, ensureRevocationColumn, JWT_VERIFY_OPTIONS } = require('../middleware/auth');
const {
  areRegistrationsAllowed,
  getPasswordRequirements,
  getSecuritySettings
} = require('../utils/tenantSettings');
const router = express.Router();

const {
  generateAccessToken,
  generateRefreshToken,
  refreshSigningKey,
  setAuthCookies,
  clearAuthCookies,
  tokenForBody
} = require('../utils/authTokens');

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const normaliseEmail = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const cleanName = (v, max = 100) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
// Compared against when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('itiyum-timing-equaliser', 12);
const BCRYPT_ROUNDS = 12;

// GET endpoint for password requirements (public)
router.get('/password-requirements', async (req, res) => {
  try {
    const requirements = await getPasswordRequirements();
    res.json(requirements);
  } catch (error) {
    console.error('Error fetching password requirements:', error);
    res.status(500).json({ error: 'Failed to fetch password requirements' });
  }
});

// Helper function to validate password against requirements
function validatePassword(password, requirements) {
  const errors = [];

  if (typeof password !== 'string') {
    return ['Password is required'];
  }

  if (password.length > 128) {
    errors.push('Password must be at most 128 characters long');
  }

  if (password.length < requirements.minLength) {
    errors.push(`Password must be at least ${requirements.minLength} characters long`);
  }

  if (requirements.requireUppercase && !/[A-Z]/.test(password)) {
    errors.push('Password must contain at least one uppercase letter');
  }

  if (requirements.requireLowercase && !/[a-z]/.test(password)) {
    errors.push('Password must contain at least one lowercase letter');
  }

  if (requirements.requireNumber && !/[0-9]/.test(password)) {
    errors.push('Password must contain at least one number');
  }

  if (requirements.requireSpecial && !/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(password)) {
    errors.push('Password must contain at least one special character');
  }

  return errors;
}

/**
 * Idempotently ensure the password_reset_tokens table exists so the
 * forgot/reset-password features are not dependent on a migration having
 * been applied. Safe to call repeatedly (CREATE TABLE IF NOT EXISTS).
 */
async function ensurePasswordResetTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMP NOT NULL,
      used BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_password_reset_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_id ON password_reset_tokens(user_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_token ON password_reset_tokens(token)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_expires ON password_reset_tokens(expires_at)`);
}

// Register new user
router.post('/register', async (req, res) => {
  const client = await pool.connect();
  let committed = false;
  try {
    // Start transaction to ensure all operations succeed or fail together
    await client.query('BEGIN');

    const email = normaliseEmail(req.body.email);
    const firstName = cleanName(req.body.firstName);
    const lastName = cleanName(req.body.lastName);
    const phone = typeof req.body.phone === 'string' ? req.body.phone.trim().slice(0, 40) : null;
    const {
      password,
      country,
      dateOfBirth,
      gender,
      role = 'normal_user',
      businessName,
      businessType,
      businessAddress,
      businessCountry,
      addressDetails
    } = req.body;

    if (!['normal_user', 'food_enthusiast', 'specialist', 'business_owner'].includes(role)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'This role is unavailable for registration.' });
    }

    // Check if registrations are allowed
    const registrationsAllowed = await areRegistrationsAllowed();
    if (!registrationsAllowed) {
      return res.status(403).json({
        error: 'Registrations are currently disabled',
        message: 'New user registrations are not allowed at this time. Please contact support for assistance.'
      });
    }

    // Validate required fields
    if (!email || !password || !firstName || !lastName) {
      return res.status(400).json({
        error: 'Email, password, first name, and last name are required'
      });
    }
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address' });
    }

    // Validate password against requirements
    const passwordRequirements = await getPasswordRequirements();
    const passwordErrors = validatePassword(password, passwordRequirements);
    if (passwordErrors.length > 0) {
      return res.status(400).json({
        error: 'Password does not meet requirements',
        details: passwordErrors,
        requirements: passwordRequirements
      });
    }

    // Check if user already exists
    const existingUser = await client.query(
      'SELECT id, account_status, tenant_id FROM users WHERE LOWER(email) = $1',
      [email]
    );

    if (existingUser.rows.length > 0) {
      const ex = existingUser.rows[0];

      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'User already exists with this email' });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, BCRYPT_ROUNDS);

    let tenantId;
    let businessId = null;

    // Determine tenant based on role
    if (role === 'business_owner') {
      // Business owners get their own tenant (their restaurant)
      if (!businessName) {
        return res.status(400).json({ error: 'Business name is required for business owners' });
      }

      // Create a new tenant for this business
      // Random suffix: two businesses with the same name must not collide on the unique slug
      const slug = `${String(businessName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'business'}-${crypto.randomBytes(3).toString('hex')}`;
      const tenantResult = await client.query(`
        INSERT INTO tenants (name, slug, status)
        VALUES ($1, $2, 'active')
        RETURNING id
      `, [businessName, slug]);

      tenantId = tenantResult.rows[0].id;
    } else {
      // Normal users, food enthusiasts, specialists belong to platform tenant by default
      // (They can be associated with specific businesses through bookings/posts)
      const tenantResult = await client.query(
        "SELECT id FROM tenants WHERE slug = 'itiyum' LIMIT 1"
      );

      if (tenantResult.rows.length === 0) {
        return res.status(500).json({ error: 'Platform tenant not found' });
      }

      tenantId = tenantResult.rows[0].id;
    }

    // Create user (without role - will be added via user_roles table)
    const result = await client.query(`
      INSERT INTO users (
        email, password_hash, first_name, last_name, phone, tenant_id, account_status
      )
      VALUES ($1, $2, $3, $4, $5, $6, 'active')
      RETURNING id, email, first_name, last_name, phone, tenant_id, account_status, created_at
    `, [
      email, hashedPassword, firstName, lastName, phone, tenantId
    ]);

    const user = result.rows[0];
    console.log('User created with ID:', user.id);

    // Map role parameter to database role name
    const roleNameMap = {
      'business_owner': 'Business Owner',
      'food_enthusiast': 'Food Enthusiast',
      'specialist': 'Specialist',
      'normal_user': 'Normal User'
    };
    const dbRoleName = roleNameMap[role] || 'Normal User';
    console.log('Looking for role in database:', dbRoleName);

    // Assign role to user via user_roles table
    const roleResult = await client.query(
      "SELECT id, name FROM roles WHERE LOWER(name) = LOWER($1) LIMIT 1",
      [dbRoleName]
    );

    console.log('Role lookup result:', roleResult.rows);

    if (roleResult.rows.length > 0) {
      const roleId = roleResult.rows[0].id;
      console.log('Assigning role ID:', roleId, 'to user:', user.id);

      await client.query(`
        INSERT INTO user_roles (user_id, role_id)
        VALUES ($1, $2)
      `, [user.id, roleId]);

      console.log('✅ Role successfully assigned to user');
    } else {
      // Role not found - this is a critical error, log it!
      console.error('❌ CRITICAL: Role not found in database:', dbRoleName);
      console.log('Available roles:');
      const allRoles = await client.query("SELECT id, name FROM roles");
      console.log(allRoles.rows);

      // Try to create the role if it doesn't exist
      console.log('Attempting to create missing role:', dbRoleName);
      const createRoleResult = await client.query(
        "INSERT INTO roles (name, description) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET name = $1 RETURNING id",
        [dbRoleName, `${dbRoleName} role`]
      );

      if (createRoleResult.rows.length > 0) {
        const newRoleId = createRoleResult.rows[0].id;
        console.log('Created role with ID:', newRoleId);
        await client.query(`
          INSERT INTO user_roles (user_id, role_id)
          VALUES ($1, $2)
        `, [user.id, newRoleId]);
        console.log('✅ Role created and assigned to user');
      }
    }

    // If business owner, create business record
    if (role === 'business_owner' && businessName) {
      const businessResult = await client.query(`
        INSERT INTO businesses (
          owner_id, business_name, business_type, email, phone, country, tenant_id, account_status,
          address, formatted_address, latitude, longitude, place_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8, $9, $10, $11, $12)
        RETURNING id
      `, [
        user.id,
        businessName,
        businessType || 'restaurant',
        email,
        phone,
        businessCountry || country || 'South Africa',
        tenantId,
        businessAddress || null,
        addressDetails?.formattedAddress || null,
        addressDetails?.latitude || null,
        addressDetails?.longitude || null,
        addressDetails?.placeId || null
      ]);

      businessId = businessResult.rows[0].id;

      // Create trial subscription for new business (14 days trial period)
      const trialEndDate = new Date();
      trialEndDate.setDate(trialEndDate.getDate() + 14);

      await client.query(`
        INSERT INTO business_subscriptions (
          business_id, tenant_id, plan, status, monthly_price, billing_cycle,
          start_date, end_date, features
        ) VALUES ($1, $2, 'trial', 'trial', 0, 'monthly', CURRENT_TIMESTAMP, $3, '{"trial": true, "trial_days": 14}')
      `, [businessId, tenantId, trialEndDate]);
    }

    // Get security settings for session timeout
    const securitySettings = await getSecuritySettings();

    // Generate access and refresh tokens
    const tokenPayload = {
      userId: user.id,
      email: user.email,
      role: role,
      tenant_id: user.tenant_id
    };

    const accessToken = await generateAccessToken(tokenPayload, securitySettings.sessionTimeout);
    const refreshToken = generateRefreshToken(tokenPayload);

    // Set HTTP-only cookies with dynamic session timeout
    setAuthCookies(res, accessToken, refreshToken, securitySettings.sessionTimeout);

    // Get tenant info for response
    const tenantInfo = await client.query(
      'SELECT name, slug FROM tenants WHERE id = $1',
      [tenantId]
    );

    // COMMIT the transaction - this is CRITICAL for persisting the role assignment
    await client.query('COMMIT');
    committed = true;

    res.status(201).json({
      message: 'User registered successfully',
      user: {
        id: user.id,
        email: user.email,
        firstName: user.first_name,
        lastName: user.last_name,
        phone: user.phone,
        role: role,
        accountStatus: user.account_status,
        createdAt: user.created_at,
        tenant: tenantInfo.rows[0]
      },
      ...(businessId && { businessId }),
      accessToken: tokenForBody(accessToken), // session is carried by the httpOnly cookie
      expiresIn: securitySettings.sessionTimeout * 60 // Convert minutes to seconds
    });

  } catch (error) {
    console.error('Registration error (transaction rolled back):', error.message);
    if (!res.headersSent) {
      if (error.code === '23505') {
        res.status(409).json({ error: 'User already exists with this email' });
      } else {
        res.status(500).json({ error: 'Failed to register user' });
      }
    }
  } finally {
    // Never return a connection to the pool with a transaction still open: every early
    // `return` above used to leave one open, so later queries on that pooled client ran
    // inside an uncommitted transaction.
    if (!committed) {
      try { await client.query('ROLLBACK'); } catch (_) { /* connection unusable */ }
    }
    client.release();
  }
});

// Login user
router.post('/login', async (req, res) => {

  const client = await pool.connect();
  try {
    const email = normaliseEmail(req.body.email);
    const { password } = req.body;

    if (!email || typeof password !== 'string' || !password || password.length > 128) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    // Get security settings
    const securitySettings = await getSecuritySettings();

    // Find user with role information, tenant, and login attempt data
    const result = await client.query(`
      SELECT
        u.id, u.email, u.password_hash, u.first_name, u.last_name, u.phone,
        u.profile_photo as avatar_url, u.account_status, u.tenant_id,
        t.slug as tenant_slug,
        array_agg(DISTINCT r.name) as roles
      FROM users u
      LEFT JOIN tenants t ON u.tenant_id = t.id
      LEFT JOIN user_roles ur ON u.id = ur.user_id
      LEFT JOIN roles r ON ur.role_id = r.id
      WHERE LOWER(u.email) = $1
      GROUP BY u.id, u.email, u.password_hash, u.first_name, u.last_name, u.phone,
               u.profile_photo, u.account_status, u.tenant_id, t.slug
    `, [email]);

    const user = result.rows[0];

    // Always run bcrypt so response time does not reveal whether the email exists.
    const isValidPassword = await bcrypt.compare(password, user?.password_hash || DUMMY_HASH);

    if (!user || !user.password_hash || !isValidPassword) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    // Account status is only revealed to someone who knows the password.
    if (user.account_status !== 'active') {
      return res.status(403).json({
        error: `Account is ${user.account_status}`,
        accountStatus: user.account_status
      });
    }

    // Update last_login_at timestamp
    await client.query(`
      UPDATE users
      SET last_login_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [user.id]);

    // Get primary role for token (filter out null values from LEFT JOIN)
    const userRoles = (user.roles || []).filter(r => r !== null);
    const primaryRole = userRoles.length > 0 ?
      userRoles[0].toLowerCase().replace(/ /g, '_') : 'normal_user';

    // Generate access and refresh tokens with dynamic session timeout
    const tokenPayload = {
      userId: user.id,
      email: user.email,
      role: primaryRole,
      tenant_id: user.tenant_id
    };

    const accessToken = await generateAccessToken(tokenPayload, securitySettings.sessionTimeout);
    const refreshToken = generateRefreshToken(tokenPayload);

    // Set HTTP-only cookies with dynamic session timeout
    setAuthCookies(res, accessToken, refreshToken, securitySettings.sessionTimeout);

    res.json({
      message: 'Login successful',
      user: {
        id: user.id,
        email: user.email,
        firstName: user.first_name,
        lastName: user.last_name,
        phone: user.phone,
        profilePhoto: user.avatar_url,
        accountStatus: user.account_status,
        role: primaryRole,
        roles: user.roles
      },
      accessToken: tokenForBody(accessToken), // session is carried by the httpOnly cookie
      expiresIn: securitySettings.sessionTimeout * 60 // Convert minutes to seconds
    });

  } catch (error) {
    console.error('Login error:', error.message);
    res.status(500).json({ error: 'Failed to login' });
  } finally {
    client.release();
  }
});

// Forgot password - generate reset token and email a reset link
router.post('/forgot-password', async (req, res) => {
  const email = normaliseEmail(req.body.email);

  if (!email || !EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'Email is required' });
  }

  // Always return a generic success message to avoid user enumeration
  const genericMessage = 'If an account exists with that email, a password reset link has been sent.';

  try {
    await ensurePasswordResetTable();

    const result = await pool.query(
      "SELECT id, email, first_name FROM users WHERE LOWER(email) = $1 AND account_status = 'active' LIMIT 1",
      [email]
    );

    // Do not reveal whether the email exists
    if (result.rows.length === 0) {
      return res.json({ message: genericMessage });
    }

    const user = result.rows[0];

    // Generate a secure raw token; store only a hash of it
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresMinutes = parseInt(process.env.PASSWORD_RESET_EXPIRES_IN_MINUTES) || 60;
    const expiresAt = new Date(Date.now() + expiresMinutes * 60 * 1000);

    // Invalidate any previous unused tokens for this user
    await pool.query(
      'UPDATE password_reset_tokens SET used = true WHERE user_id = $1 AND used = false',
      [user.id]
    );

    await pool.query(
      `INSERT INTO password_reset_tokens (user_id, token, expires_at, used)
       VALUES ($1, $2, $3, false)`,
      [user.id, tokenHash, expiresAt]
    );

    const resetLink = `${process.env.FRONTEND_URL || 'https://itiyum.com'}/reset-password?token=${rawToken}`;

    const { sendPasswordResetEmail } = require('../services/emailService');
    await sendPasswordResetEmail(user, resetLink);

    return res.json({ message: genericMessage });
  } catch (error) {
    console.error('Forgot password error:', error);
    return res.status(500).json({ error: 'Failed to process request' });
  }
});

// Reset password - validate token and set a new password
router.post('/reset-password', async (req, res) => {
  const { token, password } = req.body;

  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) || !password) {
    return res.status(400).json({ error: 'Invalid or expired reset link. Please request a new one.' });
  }

  // Validate password against configured requirements
  const passwordRequirements = await getPasswordRequirements();
  const passwordErrors = validatePassword(password, passwordRequirements);
  if (passwordErrors.length > 0) {
    return res.status(400).json({
      error: 'Password does not meet requirements',
      details: passwordErrors,
      requirements: passwordRequirements
    });
  }

  try {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    await ensurePasswordResetTable();

    const result = await pool.query(
      `SELECT ptr.id, ptr.user_id, ptr.used, ptr.expires_at, u.password_hash
       FROM password_reset_tokens ptr
       JOIN users u ON u.id = ptr.user_id
       WHERE ptr.token = $1
       LIMIT 1`,
      [tokenHash]
    );

    if (result.rows.length === 0) {
      return res.status(400).json({ error: 'Invalid or expired reset link. Please request a new one.' });
    }

    const resetRecord = result.rows[0];

    if (resetRecord.used) {
      return res.status(400).json({ error: 'This reset link has already been used. Please request a new one.' });
    }

    if (new Date(resetRecord.expires_at) < new Date()) {
      return res.status(400).json({ error: 'This reset link has expired. Please request a new one.' });
    }

    // Ensure the new password is different from the current one
    const isSamePassword = await bcrypt.compare(password, resetRecord.password_hash);
    if (isSamePassword) {
      return res.status(400).json({ error: 'New password must be different from your current password' });
    }

    // Claim the token atomically so two concurrent requests cannot both use it.
    const claimed = await pool.query(
      'UPDATE password_reset_tokens SET used = true WHERE id = $1 AND used = false AND expires_at > NOW() RETURNING id',
      [resetRecord.id]
    );
    if (claimed.rows.length === 0) {
      return res.status(400).json({ error: 'This reset link has already been used. Please request a new one.' });
    }

    const hashedPassword = await bcrypt.hash(password, BCRYPT_ROUNDS);
    await pool.query(
      'UPDATE users SET password_hash = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      [hashedPassword, resetRecord.user_id]
    );

    // Sign out every existing session: whoever had the old password must lose access.
    await revokeUserTokens(resetRecord.user_id);

    // Optionally log the activity (non-critical - ignore failures)
    try {
      await pool.query(
        `INSERT INTO account_activity (user_id, tenant_id, action, details, status)
         VALUES ($1, (SELECT tenant_id FROM users WHERE id = $1), 'password_reset', $2::jsonb, 'success')`,
        [resetRecord.user_id, JSON.stringify({ method: 'email' })]
      );
    } catch (activityError) {
      console.warn('Could not log password reset activity:', activityError.message);
    }

    return res.json({ message: 'Password has been reset successfully. You can now sign in with your new password.' });
  } catch (error) {
    console.error('Reset password error:', error);
    return res.status(500).json({ error: 'Failed to reset password' });
  }
});

// Verify token
router.get('/verify', async (req, res) => {
  try {
    const header = req.headers.authorization;
    const token = (typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null)
      || req.cookies?.access_token;

    if (!token) {
      return res.status(401).json({ error: 'No token provided' });
    }

    const outcome = await resolveUser(token);
    if (!outcome.user) return res.status(outcome.status).json(outcome.body);

    const result = await pool.query(
      'SELECT id, email, first_name, last_name, is_chef, profile_photo, account_status FROM users WHERE id = $1',
      [outcome.user.id]
    );
    const user = result.rows[0];
    res.set('Cache-Control', 'private, no-store');
    res.json({
      valid: true,
      user: {
        id: user.id,
        email: user.email,
        firstName: user.first_name,
        lastName: user.last_name,
        isChef: user.is_chef,
        profilePhoto: user.profile_photo,
        accountStatus: user.account_status
      }
    });
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'NotBeforeError') {
      return res.status(401).json({ error: 'Invalid token' });
    }
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expired' });
    }
    console.error('Token verification error:', error.message);
    res.status(500).json({ error: 'Failed to verify token' });
  }
});

// Refresh access token using refresh token
router.post('/refresh', async (req, res) => {
  try {
    // Get refresh token from cookie or Authorization header
    const header = req.headers.authorization;
    const refreshToken = req.cookies?.refresh_token
      || (typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null);

    if (!refreshToken) {
      return res.status(401).json({ error: 'No refresh token provided' });
    }

    // Verify refresh token
    const decoded = jwt.verify(refreshToken, refreshSigningKey(), JWT_VERIFY_OPTIONS);
    if (decoded.typ && decoded.typ !== 'refresh') {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'Invalid refresh token' });
    }
    await ensureRevocationColumn();

    // Get current user data from database
    const result = await pool.query(`
      SELECT
        u.id, u.email, u.first_name, u.last_name, u.phone,
        u.profile_photo AS avatar_url, u.account_status AS status, u.tenant_id, u.tokens_valid_after,
        COALESCE((SELECT lower(replace(r.name, ' ', '_')) FROM roles r JOIN user_roles ur ON ur.role_id = r.id
                  WHERE ur.user_id = u.id ORDER BY r.name LIMIT 1), 'normal_user') AS role
      FROM users u
      WHERE u.id = $1 AND u.account_status = 'active'
    `, [decoded.userId]);

    const revoked = result.rows[0]?.tokens_valid_after &&
      decoded.iat * 1000 < new Date(result.rows[0].tokens_valid_after).getTime() - 1000;
    if (!result.rows.length || result.rows[0].tenant_id !== decoded.tenant_id || revoked) {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'User not found or inactive' });
    }

    const user = result.rows[0];

    // Generate new access token (and optionally new refresh token)
    const tokenPayload = {
      userId: user.id,
      email: user.email,
      role: user.role,
      tenant_id: user.tenant_id
    };

    const newAccessToken = await generateAccessToken(tokenPayload);
    const newRefreshToken = generateRefreshToken(tokenPayload);

    // Set new cookies
    setAuthCookies(res, newAccessToken, newRefreshToken);

    res.json({
      message: 'Token refreshed successfully',
      user: {
        id: user.id,
        email: user.email,
        firstName: user.first_name,
        lastName: user.last_name,
        phone: user.phone,
        profilePhoto: user.avatar_url,
        accountStatus: user.status,
        role: user.role
      },
      accessToken: tokenForBody(newAccessToken),
      expiresIn: 3600
    });

  } catch (error) {
    if (error.name === 'JsonWebTokenError') {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'Invalid refresh token' });
    }
    if (error.name === 'TokenExpiredError') {
      clearAuthCookies(res);
      return res.status(401).json({ error: 'Refresh token expired' });
    }

    console.error('Token refresh error:', error.message);
    res.status(500).json({ error: 'Failed to refresh token' });
  }
});

// Logout - clear cookies
router.post('/logout', (req, res) => {
  clearAuthCookies(res);
  res.json({ message: 'Logout successful' });
});

module.exports = router;
