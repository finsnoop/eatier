/**
 * Reconciliation (management proposal slide 20: "Settlement / reconciliation"):
 * match Itiyum's records to verified gateway results and repair gaps.
 *
 *   1. payments still pending after 15 minutes are re-checked with the gateway
 *   2. completed orders whose commission was never booked are accrued
 *   3. payments that succeeded but whose order was not marked paid are re-applied
 * Runs from the scheduler and from Admin → Finance → Reconciliation.
 */
const pool = require('../../config/database');
const orchestrator = require('../payments/orchestrator');
const commission = require('./commission');
require('../payments/purposes');

async function reconcile({ limit = 100 } = {}) {
  const summary = { checked: 0, settled: 0, commissionsBooked: 0, ordersRepaired: 0, errors: 0 };

  const stale = await pool.query(`
    SELECT reference FROM payment_intents
    WHERE status = 'pending' AND created_at < NOW() - INTERVAL '15 minutes' AND created_at > NOW() - INTERVAL '7 days'
    ORDER BY created_at LIMIT $1`, [limit]);
  for (const r of stale.rows) {
    summary.checked++;
    try {
      const after = await orchestrator.confirm(r.reference);
      if (after && after.status !== 'pending') summary.settled++;
    } catch (_) { summary.errors++; }
  }

  const unbooked = await pool.query(`
    SELECT id FROM orders WHERE status IN ('completed', 'delivered') AND commission_mode = 'deferred'
      AND commission_status = 'pending' AND commission_amount > 0 LIMIT $1`, [limit]);
  for (const r of unbooked.rows) {
    try { if (await commission.accrueOnCompletion(r.id)) summary.commissionsBooked++; } catch (_) { summary.errors++; }
  }

  const unmarked = await pool.query(`
    SELECT p.purpose_id FROM payment_intents p JOIN orders o ON o.id = p.purpose_id
    WHERE p.purpose = 'order' AND p.status = 'succeeded' AND o.payment_status IN ('pending', 'failed') LIMIT $1`, [limit]);
  for (const r of unmarked.rows) {
    await pool.query(`UPDATE orders SET payment_status = 'paid',
      status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE status END, updated_at = NOW() WHERE id = $1`, [r.purpose_id]);
    summary.ordersRepaired++;
  }
  return summary;
}

module.exports = { reconcile };
