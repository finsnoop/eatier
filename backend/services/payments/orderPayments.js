/**
 * What a payment result means for an order (registered with the orchestrator).
 */
const pool = require('../../config/database');
const orchestrator = require('./orchestrator');
const commission = require('../finance/commission');
const deliveryFees = require('../delivery/fees');
const tracking = require('../delivery/tracking');
const { createNotification } = require('../../utils/notificationHelper');

async function notifyBusiness(orderId, title, message) {
  try {
    const { rows } = await pool.query(`
      SELECT b.owner_id, u.tenant_id FROM orders o JOIN businesses b ON b.id = o.business_id
      JOIN users u ON u.id = b.owner_id WHERE o.id = $1`, [orderId]);
    if (rows[0]) await createNotification({ userId: rows[0].owner_id, tenantId: rows[0].tenant_id, type: 'order', title, message, actionUrl: '/business/orders', resolveRoute: false });
  } catch (_) { /* best effort */ }
}

orchestrator.onPurpose('order', {
  async succeeded(intent) {
    const { rows } = await pool.query(`
      UPDATE orders SET payment_status = 'paid',
        status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE status END, updated_at = NOW()
      WHERE id = $1 RETURNING id, order_number`, [intent.purpose_id]);
    if (!rows[0]) return;
    if (intent.settlement_mode === 'split') {
      await commission.recordCollected(intent.purpose_id);
      await deliveryFees.recordCollected(intent.purpose_id);
    }
    await notifyBusiness(intent.purpose_id, `New paid order ${rows[0].order_number}`, `R${Number(intent.amount).toFixed(2)} was paid online. Accept and prepare the order.`);
  },
  async failed(intent) {
    await pool.query(`
      UPDATE orders SET payment_status = 'failed', updated_at = NOW()
      WHERE id = $1 AND payment_status IS DISTINCT FROM 'paid'`, [intent.purpose_id]);
  },
  async refunded(intent, { share, refund }) {
    await pool.query(`UPDATE orders SET payment_status = $2, updated_at = NOW() WHERE id = $1`,
      [intent.purpose_id, intent.status === 'refunded' ? 'refunded' : 'partially_refunded']);
    await commission.reverse(intent.purpose_id, { share, reason: 'Order refunded', key: `commission-reversal:refund:${refund.id}` });
    await deliveryFees.reverse(intent.purpose_id, { share, key: `delivery-margin-reversal:refund:${refund.id}` });
  }
});

/** The latest successful online payment of an order, if any. */
async function paidIntentFor(orderId) {
  const { rows } = await pool.query(`
    SELECT * FROM payment_intents WHERE purpose = 'order' AND purpose_id = $1 AND status IN ('succeeded', 'partially_refunded')
    ORDER BY created_at DESC LIMIT 1`, [orderId]);
  return rows[0] || null;
}

/**
 * Order status changed (called by every route that changes it):
 *   completed / delivered → accrue deferred commission, delivery margin and dispatch fee
 *   cancelled             → refund an online payment in full and reverse commission
 */
async function onOrderStatus(orderId, status, actorId = null) {
  if (status === 'completed' || status === 'delivered') {
    await commission.accrueOnCompletion(orderId);
    await deliveryFees.accrueOnDelivered(orderId);
    // Marked delivered without using the driver flow: close the delivery too.
    await pool.query(`UPDATE deliveries SET status = 'delivered', delivered_at = COALESCE(delivered_at, NOW()), last_lat = NULL, last_lng = NULL, updated_at = NOW()
      WHERE order_id = $1 AND status NOT IN ('delivered', 'failed', 'cancelled')`, [orderId]);
  } else if (status === 'cancelled') {
    await tracking.onOrderStatus(orderId, 'cancelled');
    const intent = await paidIntentFor(orderId);
    if (intent) {
      try {
        await orchestrator.refund(intent.id, { reason: 'Order cancelled', actorId });
      } catch (e) {
        console.error('Automatic refund failed for order', orderId, e.message);
      }
    } else {
      await commission.reverse(orderId, { reason: 'Order cancelled', key: `commission-reversal:${orderId}:cancelled` });
      await deliveryFees.reverse(orderId, { key: `delivery-margin-reversal:${orderId}:cancelled` });
    }
  }
}

module.exports = { onOrderStatus, paidIntentFor };
