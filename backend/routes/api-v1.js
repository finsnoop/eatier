/**
 * Itiyum public API v1 (Enterprise plan: apiAccess).
 * Authenticate with `x-api-key: itiyum_live_...` (or `Authorization: ApiKey ...`).
 * The plan is checked on every request, so a downgrade stops access immediately.
 * All data is scoped to the venues owned by the key's user.
 *
 *   GET   /api/v1/me
 *   GET   /api/v1/businesses
 *   GET   /api/v1/businesses/:id/menu
 *   GET   /api/v1/businesses/:id/bookings?from=YYYY-MM-DD&to=YYYY-MM-DD&status=
 *   PATCH /api/v1/bookings/:id   { status: confirmed|cancelled|completed|no_show }
 *   GET   /api/v1/businesses/:id/orders?status=
 *   GET   /api/v1/businesses/:id/reviews
 */
const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const pool = require('../config/database');
const { hashKey } = require('./api-access');
const { getUserPlanLimits, hasFeature } = require('../services/subscriptionService');
const webhooks = require('../services/webhookDispatcher');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

router.use(express.json({ limit: '50kb' }));

async function apiKeyAuth(req, res, next) {
  try {
    const header = req.headers['x-api-key'] || (/^ApiKey\s+(.+)$/i.exec(req.headers.authorization || '') || [])[1];
    if (typeof header !== 'string' || !/^itiyum_[a-z]*_?[0-9a-f]{48}$/.test(header.trim())) {
      return res.status(401).json({ error: 'Missing or malformed API key', code: 'API_KEY_REQUIRED' });
    }
    const { rows } = await pool.query(
      `SELECT ak.user_id, u.account_status FROM api_keys ak JOIN users u ON u.id = ak.user_id
       WHERE ak.key_hash = $1 AND ak.revoked_at IS NULL`, [hashKey(header.trim())]);
    const k = rows[0];
    if (!k || ['suspended', 'deleted', 'banned'].includes(k.account_status)) {
      return res.status(401).json({ error: 'Invalid API key', code: 'API_KEY_INVALID' });
    }
    const limits = await getUserPlanLimits(k.user_id);
    if (!hasFeature(limits.features, 'apiAccess')) {
      return res.status(403).json({ error: `API access is not included in your current plan (${limits.plan_name}).`, requiredFeature: 'apiAccess', plan: limits.plan_name });
    }
    req.apiUser = { userId: k.user_id, plan: limits.plan_name };
    pool.query('UPDATE api_keys SET last_used_at = NOW() WHERE user_id = $1', [k.user_id]).catch(() => {});
    next();
  } catch (e) {
    console.error('API key auth failed', e.message);
    res.status(500).json({ error: 'Authentication failed' });
  }
}

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: parseInt(process.env.API_V1_RATE_LIMIT || '120', 10),
  keyGenerator: (req) => req.apiUser?.userId || req.ip,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Rate limit exceeded (120 requests per minute)' }
});

router.use(apiKeyAuth, apiLimiter);

async function ownedBusiness(req, res) {
  if (!UUID_RE.test(req.params.id)) { res.status(400).json({ error: 'Invalid business id' }); return null; }
  const { rows } = await pool.query('SELECT id, business_name FROM businesses WHERE id = $1 AND owner_id = $2',
    [req.params.id, req.apiUser.userId]);
  if (!rows[0]) { res.status(404).json({ error: 'Business not found' }); return null; }
  return rows[0];
}

const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  console.error('API v1 error', req.method, req.path, e.message);
  if (!res.headersSent) res.status(500).json({ error: 'Request failed' });
});

router.get('/me', wrap(async (req, res) => {
  const u = await pool.query('SELECT id, email, first_name, last_name FROM users WHERE id = $1', [req.apiUser.userId]);
  res.json({ api: 'itiyum/v1', plan: req.apiUser.plan, user: u.rows[0] });
}));

router.get('/businesses', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, business_name, slug, business_type, email, phone, address, city, country, average_rating, total_reviews, created_at
     FROM businesses WHERE owner_id = $1 AND COALESCE(account_status, 'active') <> 'deleted' ORDER BY created_at`, [req.apiUser.userId]);
  res.json({ data: rows });
}));

router.get('/businesses/:id/menu', wrap(async (req, res) => {
  const b = await ownedBusiness(req, res); if (!b) return;
  const { rows } = await pool.query(
    `SELECT id, COALESCE(title, name) AS name, description, price, category, is_active AS is_available,
            background_image AS image_url, created_at, updated_at
     FROM menus WHERE business_id = $1 ORDER BY category NULLS LAST, COALESCE(title, name)`, [b.id]);
  res.json({ data: rows });
}));

router.get('/businesses/:id/bookings', wrap(async (req, res) => {
  const b = await ownedBusiness(req, res); if (!b) return;
  const params = [b.id];
  const where = ['business_id = $1'];
  if (DATE_RE.test(req.query.from || '')) { params.push(req.query.from); where.push(`booking_date >= $${params.length}`); }
  if (DATE_RE.test(req.query.to || '')) { params.push(req.query.to); where.push(`booking_date <= $${params.length}`); }
  if (typeof req.query.status === 'string' && /^[a-z_]{3,20}$/.test(req.query.status)) { params.push(req.query.status); where.push(`status = $${params.length}`); }
  const { rows } = await pool.query(
    `SELECT id, booking_reference, booking_date, booking_time, party_size, status, contact_name, contact_email, contact_phone,
            special_requests, occasion, created_at, updated_at
     FROM bookings WHERE ${where.join(' AND ')} ORDER BY booking_date DESC, booking_time DESC LIMIT 500`, params);
  res.json({ data: rows });
}));

const BOOKING_STATUSES = ['confirmed', 'cancelled', 'completed', 'no_show'];
router.patch('/bookings/:id', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid booking id' });
  const status = req.body?.status;
  if (!BOOKING_STATUSES.includes(status)) return res.status(400).json({ error: `status must be one of ${BOOKING_STATUSES.join(', ')}` });
  const { rows } = await pool.query(
    `UPDATE bookings bk SET status = $3::text, updated_at = NOW(),
        confirmed_at = CASE WHEN $3::text = 'confirmed' THEN NOW() ELSE confirmed_at END,
        cancelled_at = CASE WHEN $3::text = 'cancelled' THEN NOW() ELSE cancelled_at END,
        completed_at = CASE WHEN $3::text = 'completed' THEN NOW() ELSE completed_at END,
        no_show_at = CASE WHEN $3::text = 'no_show' THEN NOW() ELSE no_show_at END
     FROM businesses b WHERE bk.id = $1 AND b.id = bk.business_id AND b.owner_id = $2
     RETURNING bk.id, bk.business_id, bk.user_id, bk.status, bk.booking_reference`, [req.params.id, req.apiUser.userId, status]);
  if (!rows[0]) return res.status(404).json({ error: 'Booking not found' });
  await require('../services/revenue/bookingFees').onStatus(rows[0].id, status, { byDiner: false })
    .catch((e) => console.error('Booking fee step failed', rows[0].id, e.message));
  if (status === 'completed' && rows[0].user_id) {
    require('../services/loyaltyService').recordVisit({ businessId: rows[0].business_id, userId: rows[0].user_id, sourceType: 'booking', sourceId: rows[0].id });
  }
  webhooks.dispatch({ businessId: rows[0].business_id, ownerId: req.apiUser.userId,
    event: status === 'cancelled' ? 'booking.cancelled' : 'booking.updated', payload: { booking_id: rows[0].id, status, source: 'api' } });
  res.json({ data: rows[0] });
}));

router.get('/businesses/:id/orders', wrap(async (req, res) => {
  const b = await ownedBusiness(req, res); if (!b) return;
  const params = [b.id];
  let where = 'business_id = $1';
  if (typeof req.query.status === 'string' && /^[a-z_]{3,20}$/.test(req.query.status)) { params.push(req.query.status); where += ' AND status = $2'; }
  const { rows } = await pool.query(
    `SELECT id, order_number, status, order_type, items, subtotal, delivery_fee, discount_amount, total_amount,
            payment_status, created_at, updated_at
     FROM orders WHERE ${where} ORDER BY created_at DESC LIMIT 500`, params);
  res.json({ data: rows });
}));

router.get('/businesses/:id/reviews', wrap(async (req, res) => {
  const b = await ownedBusiness(req, res); if (!b) return;
  const { rows } = await pool.query(
    `SELECT r.id, r.rating, r.title, r.content, COALESCE(r.content, r.comment) AS content_text, r.created_at, r.response_from_owner, r.response_date
     FROM reviews r WHERE r.business_id = $1 ORDER BY r.created_at DESC LIMIT 500`, [b.id]);
  res.json({ data: rows });
}));

router.use((req, res) => res.status(404).json({ error: 'Unknown API endpoint', docs: '/api/v1/me' }));

module.exports = router;
