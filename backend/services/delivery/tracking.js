/**
 * Delivery tracking for restaurant drivers.
 *
 *   pending → assigned → picked_up → on_the_way → delivered
 *                                               ↘ failed
 *   (cancelled when the order is cancelled)
 *
 * The driver needs no Itiyum account: the restaurant shares a private driver link
 * (/driver/<token>) by WhatsApp or SMS. The diner follows a separate tracking link.
 * The driver's position is shown to the diner only while the food is on its way, and
 * is not kept after delivery.
 */
const crypto = require('crypto');
const pool = require('../../config/database');
const { createNotification } = require('../../utils/notificationHelper');

const FLOW = {
  pending: ['assigned', 'cancelled'],
  assigned: ['assigned', 'picked_up', 'cancelled', 'pending'],
  picked_up: ['on_the_way', 'delivered', 'failed'],
  on_the_way: ['delivered', 'failed'],
  delivered: [],
  failed: [],
  cancelled: []
};
const LABEL = {
  pending: 'Waiting for a driver', assigned: 'Driver assigned', picked_up: 'Picked up', on_the_way: 'On the way',
  delivered: 'Delivered', failed: 'Delivery failed', cancelled: 'Cancelled'
};
const token = () => crypto.randomBytes(20).toString('hex');
const err = (status, message, code) => Object.assign(new Error(message), { status, code });

async function open(db, { orderId, businessId, distanceKm = null, etaMinutes = null, provider = 'merchant' }) {
  await db.query(`
    INSERT INTO deliveries (order_id, business_id, provider, driver_token, tracking_token, distance_km, eta_at)
    VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7::int IS NULL THEN NULL ELSE NOW() + make_interval(mins => $7::int) END)
    ON CONFLICT (order_id) DO NOTHING`, [orderId, businessId, provider, token(), token(), distanceKm, etaMinutes]);
}

async function event(deliveryId, status, actor, note = null) {
  await pool.query('INSERT INTO delivery_events (delivery_id, status, note, actor) VALUES ($1, $2, $3, $4)', [deliveryId, status, note, actor]);
}

async function notifyDiner(d, status) {
  if (!d.user_id || !['assigned', 'picked_up', 'on_the_way', 'delivered', 'failed'].includes(status)) return;
  const msg = {
    assigned: `${d.driver_name || 'A driver'} will bring your order from ${d.business_name}.`,
    picked_up: `${d.driver_name || 'Your driver'} has collected your order.`,
    on_the_way: `Your order from ${d.business_name} is on its way.`,
    delivered: `Your order from ${d.business_name} was delivered. Enjoy!`,
    failed: `${d.business_name} could not complete the delivery. They will contact you.`
  }[status];
  const { rows } = await pool.query('SELECT tenant_id FROM users WHERE id = $1', [d.user_id]);
  await createNotification({ userId: d.user_id, tenantId: rows[0]?.tenant_id, type: 'order', title: `Order ${d.order_number}: ${LABEL[status].toLowerCase()}`,
    message: msg, actionUrl: `/track/${d.tracking_token}`, resolveRoute: false }).catch(() => {});
}

async function load(where, params) {
  const { rows } = await pool.query(`
    SELECT d.*, o.order_number, o.user_id, o.status AS order_status, o.total_amount, o.payment_method, o.payment_status,
      o.delivery_address, o.delivery_instructions, o.items, o.guest_name, o.guest_phone,
      b.business_name, b.address AS business_address, b.phone AS business_phone, b.owner_id,
      dr.name AS driver_name, dr.phone AS driver_phone, dr.vehicle AS driver_vehicle,
      COALESCE(u.first_name, o.guest_name) AS customer_name, COALESCE(u.phone, o.guest_phone) AS customer_phone
    FROM deliveries d JOIN orders o ON o.id = d.order_id JOIN businesses b ON b.id = d.business_id
    LEFT JOIN delivery_drivers dr ON dr.id = d.driver_id LEFT JOIN users u ON u.id = o.user_id
    WHERE ${where}`, params);
  return rows[0] || null;
}

/**
 * Move a delivery on. actor: restaurant | driver | system.
 * Delivered marks the order delivered and runs the money steps (commission, margin, dispatch fee).
 */
async function setStatus(deliveryId, status, { actor, note = null, actorUserId = null } = {}) {
  const d = await load('d.id = $1', [deliveryId]);
  if (!d) throw err(404, 'Delivery not found');
  if (!(FLOW[d.status] || []).includes(status)) throw err(409, `A delivery that is ${LABEL[d.status].toLowerCase()} cannot become ${(LABEL[status] || status).toLowerCase()}.`);
  if (status === 'picked_up' && !d.driver_id && d.provider === 'merchant') throw err(409, 'Assign a driver first');
  const { rows } = await pool.query(`
    UPDATE deliveries SET status = $2::text, updated_at = NOW(),
      picked_up_at = CASE WHEN $2::text = 'picked_up' THEN NOW() ELSE picked_up_at END,
      delivered_at = CASE WHEN $2::text = 'delivered' THEN NOW() ELSE delivered_at END,
      failed_reason = CASE WHEN $2::text = 'failed' THEN $3::text ELSE failed_reason END,
      last_lat = CASE WHEN $2::text IN ('delivered', 'failed', 'cancelled') THEN NULL ELSE last_lat END,
      last_lng = CASE WHEN $2::text IN ('delivered', 'failed', 'cancelled') THEN NULL ELSE last_lng END
    WHERE id = $1 AND status = $4::text RETURNING *`, [d.id, status, note, d.status]);
  if (!rows[0]) throw err(409, 'The delivery was just updated. Refresh and try again.');
  await event(d.id, status, actor, note);
  if (status === 'delivered') await finishOrder(d, actorUserId);
  await notifyDiner({ ...d, ...rows[0], driver_name: d.driver_name }, status);
  return rows[0];
}

/** The order follows its delivery: delivered → order delivered (+ money steps). */
async function finishOrder(d, actorUserId) {
  if (['delivered', 'completed', 'cancelled'].includes(d.order_status)) return;
  await pool.query(`UPDATE orders SET status = 'delivered', actual_delivery_time = NOW(), updated_at = NOW() WHERE id = $1`, [d.order_id]);
  await pool.query(`
    INSERT INTO order_status_history (order_id, tenant_id, status, previous_status, changed_by, change_reason)
    SELECT id, tenant_id, 'delivered', $2, $3, 'Delivery completed' FROM orders WHERE id = $1`, [d.order_id, d.order_status, actorUserId || d.owner_id]).catch(() => {});
  await require('../payments/orderPayments').onOrderStatus(d.order_id, 'delivered', actorUserId);
}

async function assign(orderId, businessId, driverId) {
  const { rows: [driver] } = await pool.query('SELECT id FROM delivery_drivers WHERE id = $1 AND business_id = $2 AND is_active', [driverId, businessId]);
  if (!driver) throw err(400, 'Choose one of your drivers');
  const d = await load('d.order_id = $1 AND d.business_id = $2', [orderId, businessId]);
  if (!d) throw err(404, 'This order has no delivery');
  if (!['pending', 'assigned'].includes(d.status)) throw err(409, 'The driver can only be changed before pick-up');
  if (['cancelled', 'pending'].includes(d.order_status)) throw err(409, 'Confirm the order before sending a driver');
  await pool.query(`UPDATE deliveries SET driver_id = $2, assigned_at = NOW(), driver_token = $3, updated_at = NOW() WHERE id = $1`, [d.id, driver.id, token()]);
  // A new driver gets a fresh link, so the previous driver's link stops working.
  if (d.status === 'pending') return setStatus(d.id, 'assigned', { actor: 'restaurant' });
  await event(d.id, 'assigned', 'restaurant', 'Driver changed');
  return (await pool.query('SELECT * FROM deliveries WHERE id = $1', [d.id])).rows[0];
}

/** Driver shares their position (only stored while carrying the order). */
async function location(driverToken, lat, lng) {
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) throw err(400, 'Invalid position');
  const { rowCount } = await pool.query(`
    UPDATE deliveries SET last_lat = $2, last_lng = $3, last_location_at = NOW(),
      status = CASE WHEN status = 'picked_up' THEN 'on_the_way' ELSE status END, updated_at = NOW()
    WHERE driver_token = $1 AND status IN ('picked_up', 'on_the_way')`, [driverToken, lat, lng]);
  if (!rowCount) throw err(409, 'Share your location after picking up the order');
}

const money = (v) => (v == null ? null : parseFloat(v));
function addressText(a) {
  if (!a) return null;
  const o = typeof a === 'string' ? (() => { try { return JSON.parse(a); } catch { return { addressLine1: a }; } })() : a;
  return [o.addressLine1 || o.street, o.addressLine2, o.city, o.postalCode].filter(Boolean).join(', ');
}

/** What the driver's page shows. Links stop working 2 hours after the delivery ends. */
async function forDriver(driverToken) {
  const d = await load('d.driver_token = $1', [driverToken]);
  if (!d || !d.driver_id) return null;
  const ended = ['delivered', 'failed', 'cancelled'].includes(d.status);
  if (ended && Date.now() - new Date(d.updated_at).getTime() > 2 * 3600 * 1000) return null;
  const items = Array.isArray(d.items) ? d.items : [];
  return {
    status: d.status, statusLabel: LABEL[d.status], next: FLOW[d.status].filter((s) => ['picked_up', 'on_the_way', 'delivered', 'failed'].includes(s)),
    orderNumber: d.order_number, restaurant: { name: d.business_name, address: d.business_address, phone: d.business_phone },
    customer: ended ? null : { name: d.customer_name, phone: d.customer_phone, address: addressText(d.delivery_address), instructions: d.delivery_instructions },
    items: items.map((i) => ({ name: i.name || i.item_name, quantity: i.quantity })),
    collectCash: d.payment_method === 'cash' && d.payment_status !== 'paid' ? money(d.total_amount) : 0,
    driver: { name: d.driver_name }
  };
}

/** What the diner's tracking page shows. */
async function forDiner(trackingToken) {
  const d = await load('d.tracking_token = $1', [trackingToken]);
  if (!d) return null;
  const { rows: timeline } = await pool.query('SELECT status, created_at FROM delivery_events WHERE delivery_id = $1 ORDER BY created_at', [d.id]);
  const moving = ['picked_up', 'on_the_way'].includes(d.status);
  return {
    status: d.status, statusLabel: LABEL[d.status], orderNumber: d.order_number, orderStatus: d.order_status,
    restaurant: { name: d.business_name, phone: d.business_phone },
    driver: d.driver_id ? { name: (d.driver_name || '').split(' ')[0], vehicle: d.driver_vehicle, phone: moving ? d.driver_phone : null } : null,
    etaAt: d.eta_at, distanceKm: money(d.distance_km),
    location: moving && d.last_lat != null && Date.now() - new Date(d.last_location_at).getTime() < 15 * 60 * 1000
      ? { lat: parseFloat(d.last_lat), lng: parseFloat(d.last_lng), at: d.last_location_at } : null,
    timeline: timeline.map((t) => ({ status: t.status, label: LABEL[t.status], at: t.created_at }))
  };
}

/** Order cancelled by the restaurant (or the diner): close the delivery. */
async function onOrderStatus(orderId, status) {
  if (status !== 'cancelled') return;
  const { rows } = await pool.query(`UPDATE deliveries SET status = 'cancelled', last_lat = NULL, last_lng = NULL, updated_at = NOW()
    WHERE order_id = $1 AND status IN ('pending', 'assigned') RETURNING id`, [orderId]);
  if (rows[0]) await event(rows[0].id, 'cancelled', 'system', 'Order cancelled');
}

module.exports = { FLOW, LABEL, open, setStatus, assign, location, forDriver, forDiner, onOrderStatus, load };
