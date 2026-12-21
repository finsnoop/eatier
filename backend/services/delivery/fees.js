/**
 * Delivery pricing and the money it carries (management proposal slide 13).
 *
 *   courier fee  what the restaurant charges for delivery (its own drivers), from its
 *                delivery settings; Itiyum's default distance pricing when it has none
 *   margin       Itiyum's service margin on top (finance settings: %, min, max)
 *   diner pays   courier fee + margin, shown as one delivery fee
 *
 * Paid by card through the restaurant's Paystack subaccount, the margin is split off at
 * payment together with the commission. Cash and the restaurant's own Zapper: the margin
 * is added to the monthly invoice when the order is delivered, with the dispatch fee.
 */
const pool = require('../../config/database');
const ledger = require('../finance/ledger');
const settings = require('../finance/settings');
const { calculateDeliveryFee, formatAddress } = require('../distanceCalculator');
const { getBusinessPlanLimits } = require('../subscriptionService');

const round2 = ledger.round2;
const DEFAULT = { fee_mode: 'distance', flat_fee: 30, base_fee: 25, per_km: 8, min_fee: 25, max_fee: 150, max_distance_km: 10, min_order: 0, free_over: null, prep_minutes: 25 };

async function settingsFor(businessId, db = pool) {
  const { rows } = await db.query('SELECT * FROM delivery_settings WHERE business_id = $1', [businessId]);
  const s = rows[0] || DEFAULT;
  const n = (v) => (v == null ? null : parseFloat(v));
  return { configured: !!rows[0], fee_mode: s.fee_mode, flat_fee: n(s.flat_fee), base_fee: n(s.base_fee), per_km: n(s.per_km), min_fee: n(s.min_fee),
    max_fee: n(s.max_fee), max_distance_km: n(s.max_distance_km), min_order: n(s.min_order), free_over: n(s.free_over), prep_minutes: s.prep_minutes };
}

async function marginOn(courierFee) {
  if (!(courierFee > 0)) return 0;
  const s = await settings.getAll();
  const m = courierFee * (s.delivery_margin_percent / 100);
  return round2(Math.min(s.delivery_margin_max, Math.max(s.delivery_margin_min, m)));
}

class DeliveryError extends Error {
  constructor(message, code) { super(message); this.status = 400; this.code = code; }
}

/**
 * Delivery fee for an address. Throws DeliveryError when the address is out of range or the
 * order is below the restaurant's minimum. foodValue: subtotal less discounts.
 */
async function quote(businessId, address, foodValue = 0, db = pool) {
  const s = await settingsFor(businessId, db);
  if (s.min_order > 0 && foodValue < s.min_order) {
    throw new DeliveryError(`Delivery orders need at least R${s.min_order.toFixed(2)} of food.`, 'DELIVERY_MIN_ORDER');
  }
  let distanceKm = null;
  let estimated = true;
  let duration = null;
  const { rows } = await db.query('SELECT address FROM businesses WHERE id = $1', [businessId]);
  if (rows[0]?.address && address) {
    const info = await calculateDeliveryFee(rows[0].address, formatAddress({
      street: address.addressLine1 || address.street, city: address.city, state: address.state || address.province,
      postalCode: address.postalCode, country: address.country || 'South Africa'
    }));
    distanceKm = Number.isFinite(info?.distanceKm) ? info.distanceKm : null;
    estimated = !!info?.error;
    duration = info?.duration || null;
  }
  if (distanceKm == null) distanceKm = 5;
  if (!estimated && s.max_distance_km > 0 && distanceKm > s.max_distance_km) {
    throw new DeliveryError(`This address is ${distanceKm.toFixed(1)} km away. The restaurant delivers up to ${s.max_distance_km} km.`, 'DELIVERY_OUT_OF_RANGE');
  }
  let courierFee = s.fee_mode === 'flat' ? s.flat_fee
    : Math.min(s.max_fee, Math.max(s.min_fee, s.base_fee + distanceKm * s.per_km));
  courierFee = Math.round(courierFee); // whole rands, as before
  const free = s.free_over != null && foodValue >= s.free_over;
  if (free) courierFee = 0;
  const margin = await marginOn(courierFee);
  return {
    courierFee, margin, fee: round2(courierFee + margin), distanceKm, estimated, free,
    duration, etaMinutes: s.prep_minutes + Math.round(distanceKm * 3) + 5
  };
}

/** Record the fee split on the order and open its delivery (inside the checkout transaction). */
async function stamp(db, orderId, businessId, q, mode) {
  await db.query(`
    UPDATE orders SET delivery_courier_fee = $2::numeric, delivery_margin = $3::numeric, delivery_margin_status = CASE WHEN $3::numeric > 0 THEN 'pending' END
    WHERE id = $1`, [orderId, q.courierFee, q.margin]);
  await require('./tracking').open(db, { orderId, businessId, distanceKm: q.distanceKm, etaMinutes: q.etaMinutes });
  void mode;
}

/** Itiyum's share of an online payment: commission + delivery margin (VAT when on). */
async function platformFeeFor(commissionGross, margin) {
  const { gross } = await require('../finance/commission').withVat(margin || 0);
  return round2((commissionGross || 0) + gross);
}

/** Split payment succeeded: book the margin Paystack took for Itiyum. */
async function recordCollected(orderId, db = pool) {
  const { rows } = await db.query('SELECT id, business_id, order_number, delivery_margin, delivery_margin_status FROM orders WHERE id = $1', [orderId]);
  const o = rows[0];
  if (!o || !(parseFloat(o.delivery_margin) > 0) || o.delivery_margin_status !== 'pending') return false;
  const fee = await require('../finance/commission').withVat(parseFloat(o.delivery_margin));
  const lines = [{ account: 'clearing:paystack', debit: fee.gross }, { account: 'revenue:delivery', credit: fee.net }];
  if (fee.vat > 0) lines.push({ account: 'vat:output', credit: fee.vat });
  await ledger.post({ key: `delivery-margin:${o.id}`, kind: 'delivery_margin', businessId: o.business_id, sourceType: 'order', sourceId: o.id,
    description: `Delivery service fee on order ${o.order_number} (collected by split payment)`, lines }, db);
  await db.query(`UPDATE orders SET delivery_margin_status = 'collected' WHERE id = $1`, [o.id]);
  return true;
}

/** Delivered (or completed) delivery order: margin for cash/Zapper and the dispatch fee go on the invoice. */
async function accrueOnDelivered(orderId) {
  const { rows } = await pool.query(`
    SELECT id, business_id, order_number, order_type, delivery_margin, delivery_margin_status FROM orders WHERE id = $1`, [orderId]);
  const o = rows[0];
  if (!o || o.order_type !== 'delivery') return;
  const billing = require('../finance/billing');
  if (o.delivery_margin_status === 'pending' && parseFloat(o.delivery_margin) > 0) {
    const { rows: [paid] } = await pool.query(`SELECT 1 FROM payment_intents WHERE purpose = 'order' AND purpose_id = $1 AND settlement_mode = 'split' AND status IN ('succeeded', 'partially_refunded') LIMIT 1`, [o.id]);
    if (!paid) {
      await billing.addCharge({ businessId: o.business_id, kind: 'delivery_margin', amount: parseFloat(o.delivery_margin),
        description: `Delivery service fee, order ${o.order_number}`, sourceType: 'order', sourceId: o.id, key: `delivery-margin:${o.id}` });
      await pool.query(`UPDATE orders SET delivery_margin_status = 'accrued' WHERE id = $1`, [o.id]);
    }
  }
  const limits = await getBusinessPlanLimits(o.business_id);
  const dispatch = parseFloat(limits?.delivery_dispatch_fee || 0);
  if (dispatch > 0) {
    await billing.addCharge({ businessId: o.business_id, kind: 'delivery_dispatch', amount: dispatch,
      description: `Delivery dispatch, order ${o.order_number}`, sourceType: 'order', sourceId: o.id, key: `dispatch:${o.id}` });
  }
}

/** Cancellation or refund: the margin follows the money back. */
async function reverse(orderId, { share = 1, key = null } = {}) {
  const { rows } = await pool.query('SELECT id, business_id, order_number, delivery_margin, delivery_margin_status FROM orders WHERE id = $1', [orderId]);
  const o = rows[0];
  if (!o || !(parseFloat(o.delivery_margin) > 0)) return false;
  const portion = Math.min(1, Math.max(0, share));
  if (o.delivery_margin_status === 'pending') {
    await pool.query(`UPDATE orders SET delivery_margin_status = 'reversed' WHERE id = $1`, [o.id]);
    return true;
  }
  if (o.delivery_margin_status === 'accrued') {
    await require('../finance/billing').addCharge({ businessId: o.business_id, kind: 'delivery_margin', amount: -round2(parseFloat(o.delivery_margin) * portion),
      description: `Delivery service fee on order ${o.order_number} credited`, sourceType: 'order', sourceId: o.id, key: key || `delivery-margin-reversal:${o.id}` });
  } else if (o.delivery_margin_status === 'collected') {
    const fee = await require('../finance/commission').withVat(round2(parseFloat(o.delivery_margin) * portion));
    const lines = [{ account: 'revenue:delivery', debit: fee.net }, { account: 'clearing:paystack', credit: fee.gross }];
    if (fee.vat > 0) lines.push({ account: 'vat:output', debit: fee.vat });
    await ledger.post({ key: key || `delivery-margin-reversal:${o.id}`, kind: 'delivery_margin_reversal', businessId: o.business_id, sourceType: 'order',
      sourceId: o.id, description: `Delivery service fee on order ${o.order_number} refunded`, lines });
  } else return false;
  if (portion >= 1) await pool.query(`UPDATE orders SET delivery_margin_status = 'reversed' WHERE id = $1`, [o.id]);
  return true;
}

module.exports = { DEFAULT, settingsFor, quote, stamp, platformFeeFor, recordCollected, accrueOnDelivered, reverse, marginOn, DeliveryError };
