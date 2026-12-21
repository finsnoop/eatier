/**
 * Delivery with the restaurant's own drivers (mounted at /api/business-owner/delivery),
 * for the owner's active venue. Needs a plan with delivery (Starter and up).
 *
 *   GET    /settings                    delivery charge, range, minimum, free-delivery threshold
 *   PUT    /settings                    { feeMode, flatFee, baseFee, perKm, minFee, maxFee, maxDistanceKm,
 *                                         minOrder, freeOver, prepMinutes }
 *   GET    /drivers | POST /drivers     { name, phone, vehicle }
 *   PATCH  /drivers/:id                 { name, phone, vehicle, isActive }
 *   GET    /deliveries?scope=active|all
 *   GET    /deliveries/:orderId         detail with the driver link to share
 *   POST   /deliveries/:orderId/assign  { driverId }
 *   POST   /deliveries/:orderId/status  { status: picked_up|on_the_way|delivered|failed, note }
 */
const express = require('express');
const pool = require('../config/database');
const { authenticateToken, requireBusinessOwner } = require('../middleware/auth');
const { requireFeature } = require('../middleware/featureGuard');
const { activeBusinessOrder } = require('../utils/activeBusiness');
const deliveryFees = require('../services/delivery/fees');
const tracking = require('../services/delivery/tracking');
const orchestrator = require('../services/payments/orchestrator');
const settings = require('../services/finance/settings');
require('../services/payments/purposes');

const router = express.Router();
router.use(authenticateToken, requireBusinessOwner, requireFeature('deliveryOrders'));
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const h = (fn) => async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT id, business_name FROM businesses WHERE owner_id = $1 ${activeBusinessOrder(req)} LIMIT 1`, [req.user.userId]);
    if (!rows[0]) return res.status(404).json({ error: 'Create your business profile first', code: 'BUSINESS_PROFILE_MISSING' });
    for (const p of ['id', 'orderId']) if (req.params[p] && !UUID_RE.test(req.params[p])) return res.status(404).json({ error: 'Not found' });
    await fn(req, res, rows[0]);
  } catch (e) {
    if (e.status && e.status < 500) return res.status(e.status).json({ error: e.message, ...(e.code ? { code: e.code } : {}) });
    console.error('Merchant delivery error', req.method, req.path, e.message);
    res.status(500).json({ error: 'Request failed' });
  }
};

const driverLink = (token) => `${orchestrator.webBase()}/driver/${token}`;
const trackLink = (token) => `${orchestrator.webBase()}/track/${token}`;

// ------------------------------------------------------------------ settings
router.get('/settings', h(async (req, res, b) => {
  const [s, fin] = await Promise.all([deliveryFees.settingsFor(b.id), settings.getAll()]);
  res.json({ settings: s, serviceFee: { percent: fin.delivery_margin_percent, min: fin.delivery_margin_min, max: fin.delivery_margin_max } });
}));

router.put('/settings', h(async (req, res, b) => {
  const x = req.body || {};
  const num = (v, min, max, dflt) => {
    if (v === undefined || v === null || v === '') return dflt;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw Object.assign(new Error('Check the delivery numbers'), { status: 400 });
    return Math.round(n * 100) / 100;
  };
  const cur = await deliveryFees.settingsFor(b.id);
  const v = {
    fee_mode: x.feeMode === 'flat' ? 'flat' : x.feeMode === 'distance' ? 'distance' : cur.fee_mode,
    flat_fee: num(x.flatFee, 0, 500, cur.flat_fee), base_fee: num(x.baseFee, 0, 500, cur.base_fee), per_km: num(x.perKm, 0, 100, cur.per_km),
    min_fee: num(x.minFee, 0, 500, cur.min_fee), max_fee: num(x.maxFee, 0, 1000, cur.max_fee),
    max_distance_km: num(x.maxDistanceKm, 0.5, 100, cur.max_distance_km), min_order: num(x.minOrder, 0, 5000, cur.min_order),
    free_over: x.freeOver === null ? null : num(x.freeOver, 0, 10000, cur.free_over), prep_minutes: Math.round(num(x.prepMinutes, 5, 180, cur.prep_minutes))
  };
  if (v.max_fee < v.min_fee) return res.status(400).json({ error: 'The largest delivery charge must be at least the smallest' });
  await pool.query(`
    INSERT INTO delivery_settings (business_id, fee_mode, flat_fee, base_fee, per_km, min_fee, max_fee, max_distance_km, min_order, free_over, prep_minutes)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT (business_id) DO UPDATE SET fee_mode = $2, flat_fee = $3, base_fee = $4, per_km = $5, min_fee = $6, max_fee = $7,
      max_distance_km = $8, min_order = $9, free_over = $10, prep_minutes = $11, updated_at = NOW()`,
  [b.id, v.fee_mode, v.flat_fee, v.base_fee, v.per_km, v.min_fee, v.max_fee, v.max_distance_km, v.min_order, v.free_over, v.prep_minutes]);
  res.json({ settings: await deliveryFees.settingsFor(b.id) });
}));

// ------------------------------------------------------------------ drivers
const cleanDriver = (x, partial) => {
  const out = {};
  if (x.name !== undefined || !partial) {
    if (typeof x.name !== 'string' || !x.name.trim()) throw Object.assign(new Error('Enter the driver\'s name'), { status: 400 });
    out.name = x.name.trim().slice(0, 120);
  }
  if (x.phone !== undefined || !partial) {
    if (typeof x.phone !== 'string' || !/^[+\d\s()-]{6,40}$/.test(x.phone)) throw Object.assign(new Error('Enter a valid phone number'), { status: 400 });
    out.phone = x.phone.trim();
  }
  if (x.vehicle !== undefined) out.vehicle = typeof x.vehicle === 'string' ? x.vehicle.trim().slice(0, 60) || null : null;
  if (partial && typeof x.isActive === 'boolean') out.is_active = x.isActive;
  return out;
};

router.get('/drivers', h(async (req, res, b) => {
  const { rows } = await pool.query(`
    SELECT dr.id, dr.name, dr.phone, dr.vehicle, dr.is_active, dr.created_at,
      (SELECT COUNT(*)::int FROM deliveries d WHERE d.driver_id = dr.id AND d.status IN ('assigned', 'picked_up', 'on_the_way')) AS active_deliveries
    FROM delivery_drivers dr WHERE dr.business_id = $1 ORDER BY dr.is_active DESC, dr.name`, [b.id]);
  res.json({ drivers: rows });
}));

router.post('/drivers', h(async (req, res, b) => {
  const d = cleanDriver(req.body || {}, false);
  const { rows: [{ n }] } = await pool.query('SELECT COUNT(*)::int AS n FROM delivery_drivers WHERE business_id = $1 AND is_active', [b.id]);
  if (n >= 50) return res.status(400).json({ error: 'You can have up to 50 active drivers' });
  const { rows } = await pool.query('INSERT INTO delivery_drivers (business_id, name, phone, vehicle) VALUES ($1,$2,$3,$4) RETURNING *', [b.id, d.name, d.phone, d.vehicle || null]);
  res.status(201).json({ driver: rows[0] });
}));

router.patch('/drivers/:id', h(async (req, res, b) => {
  const d = cleanDriver(req.body || {}, true);
  const keys = Object.keys(d);
  if (!keys.length) return res.status(400).json({ error: 'Nothing to change' });
  const { rows } = await pool.query(`UPDATE delivery_drivers SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}
    WHERE id = $1 AND business_id = $2 RETURNING *`, [req.params.id, b.id, ...keys.map((k) => d[k])]);
  if (!rows[0]) return res.status(404).json({ error: 'Driver not found' });
  res.json({ driver: rows[0] });
}));

// ------------------------------------------------------------------ deliveries
router.get('/deliveries', h(async (req, res, b) => {
  const active = req.query.scope !== 'all';
  const { rows } = await pool.query(`
    SELECT d.order_id, d.status, d.provider, d.distance_km, d.eta_at, d.assigned_at, d.picked_up_at, d.delivered_at, d.failed_reason,
      o.order_number, o.status AS order_status, o.total_amount, o.delivery_fee, o.delivery_courier_fee, o.payment_method, o.payment_status,
      o.delivery_address, o.delivery_instructions, o.created_at,
      COALESCE(NULLIF(TRIM(CONCAT(u.first_name, ' ', u.last_name)), ''), o.guest_name, 'Guest') AS customer_name,
      COALESCE(u.phone, o.guest_phone) AS customer_phone, dr.id AS driver_id, dr.name AS driver_name
    FROM deliveries d JOIN orders o ON o.id = d.order_id LEFT JOIN users u ON u.id = o.user_id
    LEFT JOIN delivery_drivers dr ON dr.id = d.driver_id
    WHERE d.business_id = $1 ${active ? `AND d.status IN ('pending', 'assigned', 'picked_up', 'on_the_way') AND o.status <> 'cancelled'` : ''}
    ORDER BY d.created_at DESC LIMIT 200`, [b.id]);
  res.json({ deliveries: rows.map((r) => ({ ...r, status_label: tracking.LABEL[r.status] })) });
}));

async function detail(orderId, businessId) {
  const d = await tracking.load('d.order_id = $1 AND d.business_id = $2', [orderId, businessId]);
  if (!d) throw Object.assign(new Error('This order has no delivery'), { status: 404 });
  const { rows: events } = await pool.query('SELECT status, note, actor, created_at FROM delivery_events WHERE delivery_id = $1 ORDER BY created_at', [d.id]);
  return {
    orderId: d.order_id, orderNumber: d.order_number, status: d.status, statusLabel: tracking.LABEL[d.status],
    driver: d.driver_id ? { id: d.driver_id, name: d.driver_name, phone: d.driver_phone } : null,
    driverLink: d.driver_id && !['delivered', 'failed', 'cancelled'].includes(d.status) ? driverLink(d.driver_token) : null,
    trackingLink: trackLink(d.tracking_token),
    customer: { name: d.customer_name, phone: d.customer_phone, address: d.delivery_address, instructions: d.delivery_instructions },
    events
  };
}

router.get('/deliveries/:orderId', h(async (req, res, b) => res.json(await detail(req.params.orderId, b.id))));

router.post('/deliveries/:orderId/assign', h(async (req, res, b) => {
  if (!UUID_RE.test(String(req.body?.driverId || ''))) return res.status(400).json({ error: 'Choose one of your drivers' });
  await tracking.assign(req.params.orderId, b.id, req.body.driverId);
  res.json(await detail(req.params.orderId, b.id));
}));

router.post('/deliveries/:orderId/status', h(async (req, res, b) => {
  const status = req.body?.status;
  if (!['picked_up', 'on_the_way', 'delivered', 'failed'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
  const { rows } = await pool.query('SELECT id FROM deliveries WHERE order_id = $1 AND business_id = $2', [req.params.orderId, b.id]);
  if (!rows[0]) return res.status(404).json({ error: 'This order has no delivery' });
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 300) || null : null;
  await tracking.setStatus(rows[0].id, status, { actor: 'restaurant', note, actorUserId: req.user.userId });
  res.json(await detail(req.params.orderId, b.id));
}));

module.exports = router;
