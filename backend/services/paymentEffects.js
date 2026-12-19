/**
 * What happens after a payment is confirmed, shared by the Zapper webhook/verify
 * flow and admin-confirmed bank transfers so both activate things identically.
 * `payment.amount` is in cents.
 */
const pool = require('../config/database');
const billing = require('./subscriptionBilling');

async function applySuccess(metadata, reference, payment) {
  if (!metadata || !metadata.type) return;

  if (metadata.type === 'subscription') {
    // Upgrades/renewals/new subscriptions all go through the lifecycle service so
    // scheduled downgrades are cleared, periods extend correctly and events are logged.
    const amount = Math.round(Number(payment.amount || 0)) / 100;
    const result = await billing.activatePaidPlan({
      userId: metadata.user_id,
      tenantId: metadata.tenant_id,
      planId: metadata.plan_id,
      cycle: metadata.billing_cycle || 'monthly',
      amountPaid: amount,
      reference,
      actorId: metadata.confirmed_by || null
    });
    await pool.query('UPDATE payment_transactions SET subscription_id = $1 WHERE reference = $2', [result.subscriptionId, reference]);

  } else if (metadata.type === 'ad_campaign') {
    const paidAmount = Math.round(((payment.amount || 0) / 100) * 100) / 100;

    // Idempotent: only fund/activate a campaign that has not been paid for yet,
    // so duplicate webhooks cannot refill a partially spent budget.
    const funded = await pool.query(`
      UPDATE ad_campaigns
      SET payment_required = false,
          payment_completed_at = CURRENT_TIMESTAMP,
          amount_paid = $1,
          total_budget = $1,
          remaining_amount = $1,
          spent = 0,
          status = 'active',
          is_active = true,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $2 AND payment_required = true
      RETURNING id
    `, [paidAmount, metadata.ad_campaign_id]);

    if (funded.rows.length === 0) {
      console.warn(`Ad campaign ${metadata.ad_campaign_id} already funded; skipping duplicate activation for ${reference}`);
    }

    await pool.query('UPDATE payment_transactions SET ad_campaign_id = $1 WHERE reference = $2', [metadata.ad_campaign_id, reference]);

  } else if (metadata.type === 'guest_order' && metadata.order_id) {
    await pool.query(`
      UPDATE orders SET payment_status = 'paid', status = 'confirmed', updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND payment_status IS DISTINCT FROM 'paid'
    `, [metadata.order_id]);

  } else if (metadata.type === 'booking') {
    await pool.query(`
      UPDATE bookings SET status = 'confirmed', updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [metadata.booking_id]);
    await pool.query('UPDATE payment_transactions SET booking_id = $1 WHERE reference = $2', [metadata.booking_id, reference]);
  }
}


module.exports = { applySuccess };
