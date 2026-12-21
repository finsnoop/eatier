/**
 * Growth products for the owner's active venue (mounted at /api/business-owner/revenue).
 *
 *   GET    /promotions/products        catalogue with prices and this month's plan credits
 *   POST   /promotions/quote           { productCode, quantity, budget, target } → total, credits, amount due
 *   GET    /promotions                 the venue's promotions with impressions and clicks
 *   POST   /promotions                 { productCode, quantity, budget, bid, dailyCap, startDate, target, creative,
 *                                        payment: card|invoice, returnTo } → promotion (+ paymentUrl for card)
 *   POST   /promotions/:id/cancel      ends it; unspent sponsored-search budget is returned
 *   GET    /leads                      event / catering / group requests offered to the venue
 *   POST   /leads/:id/accept|decline   accepting adds the lead fee to the next invoice and shows the contact
 *   GET    /deposits                   booking deposit settings (+ whether premium reservations are on)
 *   PUT    /deposits                   { enabled, amountPerGuest, minPartySize, refundWindowHours, policyText }
 *   GET    /reservations/usage         this month's online bookings against the plan limit
 */
const express = require('express');
const pool = require('../config/database');
const { authenticateToken, requireBusinessOwner } = require('../middleware/auth');
const { activeBusinessOrder } = require('../utils/activeBusiness');
const ads = require('../services/revenue/advertising');
const leads = require('../services/revenue/leads');
const bookingFees = require('../services/revenue/bookingFees');
require('../services/payments/purposes');

const router = express.Router();
router.use(authenticateToken, requireBusinessOwner);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const h = (fn) => async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT id, business_name FROM businesses WHERE owner_id = $1 ${activeBusinessOrder(req)} LIMIT 1`, [req.user.userId]);
    if (!rows[0]) return res.status(404).json({ error: 'Create your business profile first', code: 'BUSINESS_PROFILE_MISSING' });
    if (req.params.id && !UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
    await fn(req, res, rows[0]);
  } catch (e) {
    if (e.status && e.status < 500) return res.status(e.status).json({ error: e.message, ...(e.code ? { code: e.code } : {}) });
    console.error('Merchant revenue error', req.method, req.path, e.message);
    res.status(e.status || 500).json({ error: e.status === 502 || e.status === 503 ? e.message : 'Request failed' });
  }
};

// ------------------------------------------------------------------ promotions
router.get('/promotions/products', h(async (req, res, b) => {
  const [products, credits, biz] = await Promise.all([ads.products(), ads.creditsAvailable(b.id),
    pool.query('SELECT city FROM businesses WHERE id = $1', [b.id])]);
  res.json({ products, creditsAvailable: credits, business: { id: b.id, name: b.business_name, city: biz.rows[0]?.city || null } });
}));

router.post('/promotions/quote', h(async (req, res, b) => {
  res.json(await ads.quote(b.id, req.body || {}));
}));

router.get('/promotions', h(async (req, res, b) => {
  const { rows } = await pool.query(`
    SELECT p.id, p.product_code, ap.name AS product_name, p.status, p.start_date, p.end_date, p.quantity, p.target, p.creative,
      p.price_total, p.credits_applied, p.payment_mode, p.bid_cpc, p.budget, p.daily_cap, p.spent, p.recipients, p.sent_at,
      p.impressions, p.clicks, p.review_note, p.created_at
    FROM venue_promotions p JOIN ad_products ap ON ap.code = p.product_code
    WHERE p.business_id = $1 ORDER BY p.created_at DESC LIMIT 200`, [b.id]);
  res.json({ promotions: rows });
}));

router.post('/promotions', h(async (req, res, b) => {
  const out = await ads.create(b.id, req.user.userId, req.user.email, req.body || {});
  res.status(201).json(out);
}));

router.post('/promotions/:id/cancel', h(async (req, res, b) => {
  res.json(await ads.cancel(req.params.id, b.id, req.user.userId));
}));

// ------------------------------------------------------------------ leads
router.get('/leads', h(async (req, res, b) => {
  res.json({ leads: await leads.forBusiness(b.id) });
}));
router.post('/leads/:id/accept', h(async (req, res, b) => res.json({ lead: await leads.respond(req.params.id, b.id, true) })));
router.post('/leads/:id/decline', h(async (req, res, b) => res.json({ lead: await leads.respond(req.params.id, b.id, false) })));

// ------------------------------------------------------------------ reservations
router.get('/deposits', h(async (req, res, b) => {
  const [{ rows }, premium] = await Promise.all([
    pool.query('SELECT enabled, amount_per_guest, min_party_size, refund_window_hours, policy_text FROM booking_deposit_settings WHERE business_id = $1', [b.id]),
    bookingFees.hasPremiumReservations(b.id)
  ]);
  const s = rows[0] || { enabled: false, amount_per_guest: 0, min_party_size: 1, refund_window_hours: 24, policy_text: null };
  res.json({ premiumReservations: premium, settings: { ...s, amount_per_guest: parseFloat(s.amount_per_guest) } });
}));

router.put('/deposits', h(async (req, res, b) => {
  const body = req.body || {};
  const enabled = body.enabled === true;
  if (enabled && !(await bookingFees.hasPremiumReservations(b.id))) {
    return res.status(403).json({ error: 'Booking deposits are part of premium reservations (Business plan or the add-on).', code: 'FEATURE_NOT_IN_PLAN' });
  }
  const amount = Number(body.amountPerGuest);
  const minParty = parseInt(body.minPartySize, 10);
  const window = parseInt(body.refundWindowHours, 10);
  if (enabled && !(amount >= 10 && amount <= 5000)) return res.status(400).json({ error: 'Set a deposit between R10 and R5000 per guest' });
  const values = [b.id, enabled, Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0,
    minParty >= 1 && minParty <= 500 ? minParty : 1, window >= 0 && window <= 336 ? window : 24,
    typeof body.policyText === 'string' ? body.policyText.trim().slice(0, 1000) || null : null];
  const { rows } = await pool.query(`
    INSERT INTO booking_deposit_settings (business_id, enabled, amount_per_guest, min_party_size, refund_window_hours, policy_text)
    VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (business_id) DO UPDATE SET enabled = $2, amount_per_guest = $3, min_party_size = $4, refund_window_hours = $5,
      policy_text = $6, updated_at = NOW()
    RETURNING enabled, amount_per_guest, min_party_size, refund_window_hours, policy_text`, values);
  res.json({ settings: { ...rows[0], amount_per_guest: parseFloat(rows[0].amount_per_guest) } });
}));

router.get('/reservations/usage', h(async (req, res, b) => {
  res.json(await bookingFees.checkLimit(b.id));
}));

module.exports = router;
