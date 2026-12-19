/**
 * Admin management endpoints the admin dashboard calls but which did not exist:
 * roles, user status/role changes, booking actions, platform settings and ad
 * moderation. Mounted at /api/admin BEFORE routes/admin.js so specific paths such as
 * /users/columns are matched ahead of /users/:id.
 */
const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken, requireAdmin, revokeUserTokens, UUID_RE } = require('../middleware/auth');
const { clearCache } = require('../utils/tenantSettings');

router.use(authenticateToken);
router.use(requireAdmin);

const ROLE_SLUGS = {
  normal_user: 'Normal User',
  food_enthusiast: 'Food Enthusiast',
  business_owner: 'Business Owner',
  specialist: 'Specialist',
  itiyum_admin: 'Itiyum Admin'
};
const ROLE_CATEGORY = { itiyum_admin: 'administrative', business_owner: 'business', specialist: 'business' };
const slugOf = (name) => String(name).trim().toLowerCase().replace(/[\s_-]+/g, '_');

function validId(req, res, next) {
  if (!UUID_RE.test(String(req.params.id))) return res.status(404).json({ error: 'Not found' });
  next();
}

async function audit(req, action, details) {
  try {
    await pool.query(
      `INSERT INTO account_activity (user_id, tenant_id, action, details, ip_address)
       VALUES ($1, $2, $3, $4, $5)`,
      [req.user.id, req.user.tenant_id, action, JSON.stringify(details), req.ip]);
  } catch (_) { /* audit table optional */ }
}

// ---------------------------------------------------------------- roles & users
router.get('/roles', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT name, description FROM roles ORDER BY name');
    const seen = new Map();
    for (const r of rows) {
      const slug = slugOf(r.name);
      if (!ROLE_SLUGS[slug] || seen.has(slug)) continue;
      seen.set(slug, { role_name: slug, display_name: ROLE_SLUGS[slug], description: r.description || '', category: ROLE_CATEGORY[slug] || 'customer' });
    }
    res.json({ roles: [...seen.values()] });
  } catch (error) {
    console.error('Error loading roles:', error.message);
    res.status(500).json({ error: 'Failed to load roles' });
  }
});

router.get('/users/columns', (req, res) => {
  const columns = [
    { key: 'email', label: 'Email', category: 'identity' },
    { key: 'firstName', label: 'First name', category: 'identity' },
    { key: 'lastName', label: 'Last name', category: 'identity' },
    { key: 'phone', label: 'Phone', category: 'identity' },
    { key: 'role', label: 'Role', category: 'account' },
    { key: 'status', label: 'Status', category: 'account' },
    { key: 'tenantName', label: 'Workspace', category: 'account' },
    { key: 'businessName', label: 'Business', category: 'account' },
    { key: 'totalBookings', label: 'Bookings', category: 'activity' },
    { key: 'totalReviews', label: 'Reviews', category: 'activity' },
    { key: 'createdAt', label: 'Joined', category: 'activity' },
    { key: 'lastLoginAt', label: 'Last sign-in', category: 'activity' }
  ];
  res.json({
    columns,
    categories: { identity: 'Identity', account: 'Account', activity: 'Activity' },
    defaultColumns: ['email', 'firstName', 'lastName', 'role', 'status', 'businessName', 'totalBookings', 'createdAt', 'lastLoginAt']
  });
});

router.patch('/users/:id/role', validId, async (req, res) => {
  const client = await pool.connect();
  try {
    const slug = slugOf(req.body?.role || '');
    if (!ROLE_SLUGS[slug]) return res.status(400).json({ error: 'Invalid role' });
    if (req.params.id === req.user.id && slug !== 'itiyum_admin') {
      return res.status(400).json({ error: 'You cannot remove your own admin role' });
    }
    await client.query('BEGIN');
    const user = await client.query("SELECT id FROM users WHERE id = $1 AND account_status <> 'deleted' FOR UPDATE", [req.params.id]);
    if (!user.rows.length) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'User not found' }); }
    let role = await client.query(
      "SELECT id FROM roles WHERE lower(regexp_replace(trim(name), '[[:space:]_-]+', '_', 'g')) = $1 LIMIT 1", [slug]);
    if (!role.rows.length) {
      role = await client.query('INSERT INTO roles (name) VALUES ($1) RETURNING id', [ROLE_SLUGS[slug]]);
    }
    await client.query('DELETE FROM user_roles WHERE user_id = $1', [req.params.id]);
    await client.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [req.params.id, role.rows[0].id]);
    await client.query('COMMIT');
    await audit(req, 'admin_role_change', { target: req.params.id, role: slug });
    res.json({ message: 'Role updated', userId: req.params.id, role: slug });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error updating role:', error.message);
    res.status(500).json({ error: 'Failed to update role' });
  } finally {
    client.release();
  }
});

async function setAccountStatus(req, res, status, action) {
  try {
    if (req.params.id === req.user.id) return res.status(400).json({ error: 'You cannot change your own account status' });
    const result = await pool.query(
      `UPDATE users SET account_status = $1, updated_at = CURRENT_TIMESTAMP
        WHERE id = $2 AND account_status <> 'deleted' RETURNING id, account_status`, [status, req.params.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'User not found' });
    if (status !== 'active') await revokeUserTokens(req.params.id); // sign them out everywhere
    await audit(req, action, { target: req.params.id, reason: typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 500) : null });
    res.json({ message: `User ${status === 'active' ? 'activated' : status}`, user: result.rows[0] });
  } catch (error) {
    console.error(`Error (${action}):`, error.message);
    res.status(500).json({ error: 'Failed to update user' });
  }
}
router.patch('/users/:id/suspend', validId, (req, res) => setAccountStatus(req, res, 'suspended', 'admin_suspend_user'));
router.patch('/users/:id/activate', validId, (req, res) => setAccountStatus(req, res, 'active', 'admin_activate_user'));
router.delete('/users/:id', validId, (req, res) => setAccountStatus(req, res, 'deleted', 'admin_delete_user'));

// ---------------------------------------------------------------- bookings
async function setBookingStatus(req, res, status) {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 500) : null;
    const result = await pool.query(
      status === 'cancelled'
        ? `UPDATE bookings SET status = 'cancelled', cancelled_at = CURRENT_TIMESTAMP, cancellation_reason = COALESCE($2, cancellation_reason),
             updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND status NOT IN ('cancelled', 'completed') RETURNING id, status`
        : `UPDATE bookings SET status = 'confirmed', confirmed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
            WHERE id = $1 AND status = 'pending' RETURNING id, status`,
      status === 'cancelled' ? [req.params.id, reason] : [req.params.id]);
    if (!result.rows.length) return res.status(409).json({ error: `This booking cannot be ${status} in its current state` });
    await audit(req, `admin_booking_${status}`, { booking: req.params.id, reason });
    res.json({ message: `Booking ${status}`, booking: result.rows[0] });
  } catch (error) {
    console.error('Error updating booking:', error.message);
    res.status(500).json({ error: 'Failed to update booking' });
  }
}
router.patch('/bookings/:id/cancel', validId, (req, res) => setBookingStatus(req, res, 'cancelled'));
router.patch('/bookings/:id/confirm', validId, (req, res) => setBookingStatus(req, res, 'confirmed'));

// ---------------------------------------------------------------- platform settings
// Stored as flat snake_case keys in tenants.settings (read by utils/tenantSettings).
const SETTINGS_SCHEMA = {
  general: { default_language: 'string', default_timezone: 'string', default_currency: 'string', maintenance_mode: 'boolean', allow_registrations: 'boolean' },
  security: { session_timeout: 'int', password_min_length: 'int', max_login_attempts: 'int', lockout_duration: 'int', two_factor_enabled: 'boolean',
    password_require_uppercase: 'boolean', password_require_lowercase: 'boolean', password_require_number: 'boolean', password_require_special: 'boolean' },
  notifications: { email_notifications: 'boolean', push_notifications: 'boolean', sms_notifications: 'boolean', admin_email: 'string', notification_frequency: 'string' },
  bookings: { auto_confirm_bookings: 'boolean', booking_cancellation_hours: 'int', max_advance_booking_days: 'int', require_payment_upfront: 'boolean', allow_double_booking: 'boolean' },
  businesses: { require_verification: 'boolean', auto_approve_businesses: 'boolean', max_businesses_per_user: 'int', require_business_documents: 'boolean' }
};
const BOUNDS = { session_timeout: [5, 1440], password_min_length: [8, 128], max_login_attempts: [3, 50], lockout_duration: [1, 1440],
  booking_cancellation_hours: [0, 720], max_advance_booking_days: [1, 730], max_businesses_per_user: [1, 100] };
const KEY_TYPES = Object.assign({}, ...Object.values(SETTINGS_SCHEMA));

function cleanSettings(input) {
  const out = {};
  for (const [key, value] of Object.entries(input || {})) {
    const type = KEY_TYPES[key];
    if (!type) continue;
    if (type === 'boolean' && typeof value === 'boolean') out[key] = value;
    else if (type === 'int' && Number.isInteger(Number(value))) {
      const [lo, hi] = BOUNDS[key] || [0, 1e6];
      out[key] = Math.min(hi, Math.max(lo, Number(value)));
    } else if (type === 'string' && typeof value === 'string' && value.length <= 200) out[key] = value.trim();
  }
  if (out.admin_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.admin_email)) delete out.admin_email;
  return out;
}

async function loadTenant() {
  const { rows } = await pool.query("SELECT id, name, slug, domain, logo_url, status, settings FROM tenants WHERE slug = 'itiyum' LIMIT 1");
  return rows[0];
}

function shapeSettings(t) {
  const s = t.settings || {};
  const out = {};
  for (const [section, keys] of Object.entries(SETTINGS_SCHEMA)) {
    out[section] = {};
    for (const key of Object.keys(keys)) if (s[key] !== undefined) out[section][key] = s[key];
  }
  Object.assign(out.general, { platform_name: t.name, platform_slug: t.slug, platform_domain: t.domain, logo_url: t.logo_url });
  return out;
}

router.get('/settings', async (req, res) => {
  try {
    const t = await loadTenant();
    if (!t) return res.status(404).json({ error: 'Platform workspace not found' });
    res.json({
      tenant: { id: t.id, name: t.name, slug: t.slug, domain: t.domain, logo_url: t.logo_url, status: t.status },
      settings: shapeSettings(t),
      notificationTemplates: []
    });
  } catch (error) {
    console.error('Error loading settings:', error.message);
    res.status(500).json({ error: 'Failed to load settings' });
  }
});

async function saveSettings(req, res, patch, tenantFields = {}) {
  try {
    const t = await loadTenant();
    if (!t) return res.status(404).json({ error: 'Platform workspace not found' });
    const cleaned = cleanSettings(patch);
    const name = typeof tenantFields.name === 'string' && tenantFields.name.trim() ? tenantFields.name.trim().slice(0, 255) : null;
    const domain = typeof tenantFields.domain === 'string' ? tenantFields.domain.trim().slice(0, 255) : null;
    const logo = typeof tenantFields.logo_url === 'string' && (tenantFields.logo_url === '' || /^(https?:\/\/|\/)/.test(tenantFields.logo_url))
      ? tenantFields.logo_url.slice(0, 2048) : null;
    const { rows } = await pool.query(`
      UPDATE tenants SET
        settings = COALESCE(settings, '{}'::jsonb) || $1::jsonb,
        name = COALESCE($2, name), domain = COALESCE($3, domain), logo_url = COALESCE($4, logo_url),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $5
      RETURNING id, name, slug, domain, logo_url, status, settings`,
      [JSON.stringify(cleaned), name, domain, logo, t.id]);
    clearCache();
    await audit(req, 'admin_settings_update', { keys: Object.keys(cleaned) });
    res.json({ message: 'Settings saved', settings: shapeSettings(rows[0]) });
  } catch (error) {
    console.error('Error saving settings:', error.message);
    res.status(500).json({ error: 'Failed to save settings' });
  }
}

// Body: { settings: {flat keys}, name?, domain?, logo_url? }  or flat keys directly
router.patch('/settings', (req, res) => {
  const body = req.body || {};
  const flat = body.settings && typeof body.settings === 'object'
    ? Object.assign({}, ...Object.values(body.settings).map(v => (v && typeof v === 'object' ? v : {})), body.settings)
    : body;
  return saveSettings(req, res, flat, body);
});
router.patch('/settings/:key', (req, res) => saveSettings(req, res, { [req.params.key]: req.body?.value }));

// ---------------------------------------------------------------- ads moderation
const AD_SELECT = `
  SELECT ac.id, ac.title, ac.description, ac.status, ac.is_active, ac.is_approved,
         COALESCE(p.display_name, ac.placement) AS placement, ac.type AS category,
         COALESCE(ac.total_budget, ac.budget, 0) AS total_budget, COALESCE(ac.spent, 0) AS spent,
         COALESCE(ac.impressions, 0) AS impressions, COALESCE(ac.clicks, 0) AS clicks,
         CASE WHEN COALESCE(ac.impressions, 0) > 0 THEN ROUND(ac.clicks::numeric * 100 / ac.impressions, 2) ELSE 0 END AS ctr,
         ac.start_date, ac.end_date, ac.created_at, ac.payment_required,
         COALESCE(ac.image_url, ac.media_urls[1]) AS image_url, COALESCE(ac.cta_url, ac.link_url) AS target_url,
         ac.user_id AS advertiser_id, TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) AS advertiser_name,
         u.email AS advertiser_email, b.business_name
  FROM ad_campaigns ac
  LEFT JOIN users u ON u.id = ac.user_id
  LEFT JOIN businesses b ON b.id = ac.business_id
  LEFT JOIN ad_placements p ON p.id = ac.placement_id`;
const shapeAd = (r) => ({ ...r, budget: Number(r.total_budget), total_budget: Number(r.total_budget), spent: Number(r.spent),
  spent_amount: Number(r.spent), impressions: Number(r.impressions), clicks: Number(r.clicks), ctr: Number(r.ctr) });

router.get('/ads/stats', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'active' AND is_active)::int AS active,
             COALESCE(SUM(impressions), 0)::bigint AS impressions, COALESCE(SUM(clicks), 0)::bigint AS clicks,
             COALESCE(SUM(spent), 0)::numeric AS spent
      FROM ad_campaigns`);
    const r = rows[0];
    const imp = Number(r.impressions); const clk = Number(r.clicks);
    res.json({
      totalAds: r.total, activeAds: r.active, totalImpressions: imp, totalClicks: clk,
      totalSpent: Number(r.spent), averageCTR: imp > 0 ? Math.round((clk * 10000) / imp) / 100 : 0
    });
  } catch (error) {
    console.error('Error loading ad stats:', error.message);
    res.status(500).json({ error: 'Failed to load ad statistics' });
  }
});

router.get('/ads/advertisers', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT u.id, TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) AS name, u.email,
             MAX(b.business_name) AS business_name, COUNT(ac.id)::int AS ad_count
      FROM ad_campaigns ac JOIN users u ON u.id = ac.user_id
      LEFT JOIN businesses b ON b.id = ac.business_id
      GROUP BY u.id, u.first_name, u.last_name, u.email
      ORDER BY ad_count DESC, name`);
    res.json({ advertisers: rows });
  } catch (error) {
    console.error('Error loading advertisers:', error.message);
    res.status(500).json({ error: 'Failed to load advertisers' });
  }
});

router.get('/ads', async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const where = []; const params = [];
    if (req.query.search) { params.push(`%${String(req.query.search).slice(0, 100)}%`); where.push(`(ac.title ILIKE $${params.length} OR b.business_name ILIKE $${params.length} OR u.email ILIKE $${params.length})`); }
    if (req.query.status) { params.push(String(req.query.status)); where.push(`ac.status = $${params.length}`); }
    if (req.query.placement) { params.push(String(req.query.placement)); where.push(`(ac.placement = $${params.length} OR p.name = $${params.length} OR p.position = $${params.length})`); }
    if (req.query.advertiser_id && UUID_RE.test(String(req.query.advertiser_id))) { params.push(req.query.advertiser_id); where.push(`ac.user_id = $${params.length}`); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = await pool.query(`SELECT COUNT(*)::int AS n FROM ad_campaigns ac LEFT JOIN users u ON u.id = ac.user_id
      LEFT JOIN businesses b ON b.id = ac.business_id LEFT JOIN ad_placements p ON p.id = ac.placement_id ${clause}`, params);
    params.push(limit, (page - 1) * limit);
    const { rows } = await pool.query(`${AD_SELECT} ${clause} ORDER BY ac.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    const n = total.rows[0].n;
    res.json({ ads: rows.map(shapeAd), total: n, pagination: { page, limit, total: n, totalPages: Math.max(1, Math.ceil(n / limit)) } });
  } catch (error) {
    console.error('Error fetching ads:', error.message);
    res.status(500).json({ error: 'Failed to fetch ads' });
  }
});

router.get('/ads/:id', validId, async (req, res) => {
  try {
    const { rows } = await pool.query(`${AD_SELECT} WHERE ac.id = $1`, [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Ad not found' });
    res.json({ ad: shapeAd(rows[0]) });
  } catch (error) {
    console.error('Error fetching ad:', error.message);
    res.status(500).json({ error: 'Failed to fetch ad' });
  }
});

// House ads created by the platform are free drafts (no payment involved).
router.post('/ads', async (req, res) => {
  try {
    const { validateAdContent } = require('../utils/adContent');
    const b = req.body || {};
    const err = validateAdContent({ title: b.title, description: b.description, ctaUrl: b.targetUrl || b.target_url, imageUrl: b.imageUrl || b.image_url });
    if (err) return res.status(400).json({ error: err });
    if (typeof b.title !== 'string' || !b.title.trim()) return res.status(400).json({ error: 'Title is required' });
    const { rows } = await pool.query(`
      INSERT INTO ad_campaigns (tenant_id, user_id, title, description, image_url, cta_url, status, is_active,
                                total_budget, remaining_amount, payment_required, start_date, end_date)
      VALUES ($1, $2, $3, $4, $5, $6, 'draft', false, 0, 0, false, COALESCE($7::date, CURRENT_DATE), $8::date)
      RETURNING id`,
      [req.user.tenant_id, req.user.id, b.title.trim(), b.description || null, b.imageUrl || b.image_url || null,
       b.targetUrl || b.target_url || null, b.startDate || b.start_date || null, b.endDate || b.end_date || null]);
    await audit(req, 'admin_ad_create', { ad: rows[0].id });
    res.status(201).json({ message: 'Ad created', id: rows[0].id });
  } catch (error) {
    console.error('Error creating ad:', error.message);
    res.status(500).json({ error: 'Failed to create ad' });
  }
});

router.patch('/ads/:id', validId, async (req, res) => {
  try {
    const b = req.body || {};
    const sets = []; const params = [req.params.id];
    const add = (sql, v) => { params.push(v); sets.push(sql.replace('?', `$${params.length}`)); };
    if (b.status !== undefined) {
      if (!['active', 'paused', 'rejected', 'completed', 'cancelled', 'draft'].includes(b.status)) return res.status(400).json({ error: 'Invalid status' });
      if (b.status === 'active') {
        // MONEY: moderation cannot switch on an unpaid paid campaign
        const cur = await pool.query('SELECT payment_required, total_budget FROM ad_campaigns WHERE id = $1', [req.params.id]);
        if (cur.rows[0] && cur.rows[0].payment_required && Number(cur.rows[0].total_budget) > 0) {
          return res.status(402).json({ error: 'This ad has not been paid for yet' });
        }
      }
      add('status = ?', b.status);
      add('is_active = ?', b.status === 'active');
    }
    if (typeof b.is_approved === 'boolean' || typeof b.isApproved === 'boolean') add('is_approved = ?', b.is_approved ?? b.isApproved);
    if (typeof b.title === 'string' && b.title.trim()) add('title = ?', b.title.trim().slice(0, 200));
    if (typeof b.description === 'string') add('description = ?', b.description.slice(0, 2000));
    if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });
    const { rowCount } = await pool.query(`UPDATE ad_campaigns SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = $1`, params);
    if (!rowCount) return res.status(404).json({ error: 'Ad not found' });
    await audit(req, 'admin_ad_update', { ad: req.params.id, changes: Object.keys(b) });
    const { rows } = await pool.query(`${AD_SELECT} WHERE ac.id = $1`, [req.params.id]);
    res.json({ message: 'Ad updated', ad: shapeAd(rows[0]) });
  } catch (error) {
    console.error('Error updating ad:', error.message);
    res.status(500).json({ error: 'Failed to update ad' });
  }
});

// Soft delete: keeps billing history intact
router.delete('/ads/:id', validId, async (req, res) => {
  try {
    const { rowCount } = await pool.query(
      "UPDATE ad_campaigns SET status = 'cancelled', is_active = false, updated_at = CURRENT_TIMESTAMP WHERE id = $1", [req.params.id]);
    if (!rowCount) return res.status(404).json({ error: 'Ad not found' });
    await audit(req, 'admin_ad_delete', { ad: req.params.id });
    res.json({ message: 'Ad removed' });
  } catch (error) {
    console.error('Error deleting ad:', error.message);
    res.status(500).json({ error: 'Failed to delete ad' });
  }
});

module.exports = router;
