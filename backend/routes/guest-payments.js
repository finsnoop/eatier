const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { v4: uuidv4 } = require('uuid');
const orchestrator = require('../services/payments/orchestrator');

/**
 * POST /api/payments/guest/initialize  { orderId, guestInfo: { email } , returnTo? }
 * Pay (or retry paying) an unpaid guest order online. The payment goes to the
 * restaurant's own gateway account through the payment orchestrator; the guest's email
 * must match the order.
 */
router.post('/initialize', async (req, res) => {
  try {
    const { orderId, guestInfo, paymentMethod = 'online' } = req.body || {};
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(orderId || '')) || !guestInfo?.email) {
      return res.status(400).json({ error: 'Missing required fields' });
    }
    const { rows } = await pool.query(`
      SELECT o.*, b.business_name FROM orders o JOIN businesses b ON b.id = o.business_id
      WHERE o.id = $1 AND o.user_id IS NULL AND LOWER(o.guest_email) = LOWER($2)
        AND o.payment_status IN ('pending', 'failed') AND o.status IN ('pending', 'confirmed')`, [orderId, String(guestInfo.email)]);
    const order = rows[0];
    if (!order) return res.status(404).json({ error: 'Order not found or already paid' });
    const methods = await orchestrator.methodsFor(order.business_id);
    const chosen = methods.find((m) => (paymentMethod === 'online' || paymentMethod === 'credit_card' || paymentMethod === 'ewallet' ? m.online : m.id === paymentMethod));
    if (!chosen || !chosen.online) return res.status(409).json({ error: 'This restaurant takes cash only at the moment.', code: 'PAYMENT_METHOD_UNAVAILABLE' });
    const started = await orchestrator.start({
      purpose: 'order', purposeId: order.id, businessId: order.business_id, email: order.guest_email,
      amount: parseFloat(order.total_amount), provider: chosen.id,
      platformFee: chosen.settlement === 'split' ? parseFloat(order.commission_amount || 0) : 0,
      siteName: order.business_name, returnTo: req.body.returnTo === 'app' ? 'app' : 'web',
      webReturnPath: `/order-confirmation/${order.id}`, metadata: { order_number: order.order_number }
    });
    await pool.query('UPDATE orders SET payment_intent_id = $2, payment_provider = $3 WHERE id = $1', [order.id, started.intent.id, chosen.id]);
    res.json({ success: true, reference: started.intent.reference, paymentUrl: started.checkoutUrl,
      amount: parseFloat(order.total_amount), currency: 'ZAR', provider: chosen.id });
  } catch (error) {
    res.status(error.status && error.status < 600 ? error.status : 500).json({ error: error.status ? error.message : 'Failed to initialize payment' });
  }
});

/**
 * POST /api/payments/guest/webhook
 * Webhook for payment gateway callbacks
 */
router.post('/webhook', async (req, res) => {
  // SECURITY: retired. This endpoint was unauthenticated and unsigned, so anyone could
  // mark any order as paid. Payment results now arrive only through the signature-
  // validated Zapper notification (/api/payments/zapper/webhook).
  return res.status(410).json({ error: 'Payment confirmations are received directly from the payment provider.' });
  /* eslint-disable no-unreachable */
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { transactionId, status, reference } = req.body;

    // Validate webhook (in production, verify signature from payment gateway)
    if (!transactionId || !status) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Invalid webhook data' });
    }

    // Get transaction
    const transactionResult = await client.query(
      `SELECT * FROM payment_transactions WHERE id = $1`,
      [transactionId]
    );

    if (transactionResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Transaction not found' });
    }

    const transaction = transactionResult.rows[0];

    // Update transaction status
    const paymentStatus = status === 'success' ? 'success' : 'failed';
    await client.query(
      `UPDATE payment_transactions
       SET status = $1, updated_at = NOW()
       WHERE id = $2`,
      [paymentStatus, transactionId]
    );

    // Update order payment status
    if (paymentStatus === 'success') {
      await client.query(
        `UPDATE orders
         SET payment_status = 'paid', status = 'confirmed', updated_at = NOW()
         WHERE id = $1`,
        [transaction.order_id]
      );
    } else {
      await client.query(
        `UPDATE orders
         SET payment_status = 'failed', status = 'cancelled', updated_at = NOW()
         WHERE id = $1`,
        [transaction.order_id]
      );
    }

    await client.query('COMMIT');

    res.json({ success: true });

  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error processing payment webhook:', error);
    res.status(500).json({ error: 'Failed to process webhook' });
  } finally {
    client.release();
  }
  /* eslint-enable no-unreachable */
});

/**
 * GET /api/payments/guest/status/:transactionId
 * Get payment status for guest transaction
 */
router.get('/status/:transactionId', async (req, res) => {
  try {
    const { transactionId } = req.params;

    const result = await pool.query(
      `SELECT pt.*, o.order_number, o.total_amount
       FROM payment_transactions pt
       JOIN orders o ON pt.order_id = o.id
       WHERE pt.id = $1`,
      [transactionId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    const transaction = result.rows[0];

    res.json({
      transactionId: transaction.id,
      status: transaction.status,
      amount: transaction.amount,
      currency: transaction.currency,
      orderNumber: transaction.order_number,
      createdAt: transaction.created_at
    });

  } catch (error) {
    console.error('Error fetching payment status:', error);
    res.status(500).json({ error: 'Failed to fetch payment status' });
  }
});

module.exports = router;
