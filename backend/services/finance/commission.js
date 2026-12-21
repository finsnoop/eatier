/**
 * Commission on completed orders (management proposal, slides 5, 7 and 21).
 *
 *   base   = food value: order subtotal less discounts (never delivery, tips or the diner's VAT)
 *   rate   = the merchant's negotiated override, else its plan's rate (SUBSCRIPTION_ONLY → 0)
 *   mode   = 'split'    Paystack took Itiyum's fee at payment (collected)
 *            'deferred' cash or the merchant's own Zapper: accrued on completion, invoiced monthly
 *
 * Itiyum's fee carries VAT on top when VAT is switched on in finance settings.
 */
const pool = require('../../config/database');
const ledger = require('./ledger');
const settings = require('./settings');
const { getBusinessCommission } = require('../subscriptionService');

const round2 = ledger.round2;

/** Split a net fee into { net, vat, gross } using the current VAT setting. */
async function withVat(net) {
  const s = await settings.getAll();
  const vat = s.vat_enabled ? round2(net * (s.vat_rate / 100)) : 0;
  return { net: round2(net), vat, gross: round2(net + vat) };
}

/** Rate and amount for a food value at a business. */
async function quote(businessId, foodValue) {
  const terms = await getBusinessCommission(businessId);
  const { rows } = await pool.query('SELECT settlement_strategy FROM businesses WHERE id = $1', [businessId]);
  const strategy = rows[0]?.settlement_strategy || 'AUTO';
  const rate = strategy === 'SUBSCRIPTION_ONLY' ? 0 : (terms?.rate || 0);
  const base = Math.max(0, round2(foodValue));
  const net = round2(base * rate / 100);
  const fee = await withVat(net);
  return { rate, base, amount: net, vat: fee.vat, gross: fee.gross, source: strategy === 'SUBSCRIPTION_ONLY' ? 'subscription_only' : terms?.source, strategy };
}

/** Record the commission terms on a new order (called at checkout, inside its transaction). */
async function stampOrder(db, orderId, businessId, foodValue, mode) {
  const q = await quote(businessId, foodValue);
  await db.query(`
    UPDATE orders SET commission_rate = $2, commission_base = $3, commission_amount = $4,
      commission_mode = $5, commission_status = 'pending'
    WHERE id = $1`, [orderId, q.rate, q.base, q.amount, q.amount > 0 ? mode : 'none']);
  return q;
}

function ledgerLines(debitAccount, fee) {
  const lines = [{ account: debitAccount, debit: fee.gross }, { account: 'revenue:commission', credit: fee.net }];
  if (fee.vat > 0) lines.push({ account: 'vat:output', credit: fee.vat });
  return lines;
}

/** Split payment succeeded: Itiyum's fee was collected by Paystack. */
async function recordCollected(orderId, db = pool) {
  const { rows } = await db.query(
    `SELECT id, business_id, order_number, commission_amount, commission_status FROM orders WHERE id = $1`, [orderId]);
  const o = rows[0];
  if (!o || !(parseFloat(o.commission_amount) > 0) || o.commission_status === 'collected') return false;
  const fee = await withVat(parseFloat(o.commission_amount));
  await ledger.post({
    key: `commission:${o.id}`, kind: 'commission', businessId: o.business_id, sourceType: 'order', sourceId: o.id,
    description: `Commission on order ${o.order_number} (collected by split payment)`,
    lines: ledgerLines('clearing:paystack', fee)
  }, db);
  await db.query(`UPDATE orders SET commission_status = 'collected' WHERE id = $1`, [o.id]);
  return true;
}

/** Order completed: accrue a deferred commission to the merchant's receivable. Idempotent. */
async function accrueOnCompletion(orderId, db = pool) {
  const { rows } = await db.query(`
    SELECT id, business_id, order_number, commission_amount, commission_mode, commission_status, subtotal, discount_amount
    FROM orders WHERE id = $1`, [orderId]);
  const o = rows[0];
  if (!o) return false;
  if (o.commission_status == null) {
    // Orders created before commission tracking: work the terms out now.
    const base = parseFloat(o.subtotal || 0) - parseFloat(o.discount_amount || 0);
    await stampOrder(db, o.id, o.business_id, base, 'deferred');
    return accrueOnCompletion(orderId, db);
  }
  if (o.commission_mode !== 'deferred' || o.commission_status !== 'pending' || !(parseFloat(o.commission_amount) > 0)) return false;
  // Billable item + ledger posting; invoiced with the merchant's next monthly invoice.
  await require('./billing').addCharge({
    businessId: o.business_id, kind: 'commission', amount: parseFloat(o.commission_amount),
    description: `Commission on order ${o.order_number}`, sourceType: 'order', sourceId: o.id, key: `commission:${o.id}`
  }, db);
  await db.query(`UPDATE orders SET commission_status = 'accrued' WHERE id = $1`, [o.id]);
  return true;
}

/**
 * Reverse commission after a cancellation or refund. share = refunded fraction (0–1].
 * A commission that was never booked is simply cancelled.
 */
async function reverse(orderId, { share = 1, reason = 'Order refunded', key = null } = {}, db = pool) {
  const { rows } = await db.query(
    `SELECT id, business_id, order_number, commission_amount, commission_mode, commission_status FROM orders WHERE id = $1`, [orderId]);
  const o = rows[0];
  if (!o || !(parseFloat(o.commission_amount) > 0)) return false;
  if (o.commission_status === 'pending') {
    await db.query(`UPDATE orders SET commission_status = 'reversed' WHERE id = $1`, [o.id]);
    return true;
  }
  if (!['collected', 'accrued', 'partially_reversed'].includes(o.commission_status)) return false;
  const portion = Math.min(1, Math.max(0, share));
  if (o.commission_mode === 'deferred') {
    // A credit that nets off on the merchant's next invoice.
    await require('./billing').addCharge({
      businessId: o.business_id, kind: 'commission', amount: -round2(parseFloat(o.commission_amount) * portion),
      description: `${reason}: commission on order ${o.order_number} credited`, sourceType: 'order', sourceId: o.id,
      key: key || `commission-reversal:${o.id}:full`
    }, db);
    await db.query(`UPDATE orders SET commission_status = $2 WHERE id = $1`, [o.id, portion >= 1 ? 'reversed' : 'partially_reversed']);
    return true;
  }
  const fee = await withVat(round2(parseFloat(o.commission_amount) * portion));
  const debitAccount = o.commission_mode === 'split' ? 'clearing:paystack' : `receivable:${o.business_id}`;
  const lines = [{ account: 'revenue:commission', debit: fee.net }, { account: debitAccount, credit: fee.gross }];
  if (fee.vat > 0) lines.push({ account: 'vat:output', debit: fee.vat });
  await ledger.post({
    key: key || `commission-reversal:${o.id}:full`, kind: 'commission_reversal', businessId: o.business_id,
    sourceType: 'order', sourceId: o.id, description: `${reason}: commission on order ${o.order_number} reversed`, lines
  }, db);
  await db.query(`UPDATE orders SET commission_status = $2 WHERE id = $1`, [o.id, portion >= 1 ? 'reversed' : 'partially_reversed']);
  return true;
}

module.exports = { quote, stampOrder, recordCollected, accrueOnCompletion, reverse, withVat };
