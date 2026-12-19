const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { v4: uuidv4 } = require('uuid');
const zapperService = require('../services/zapperService');

/**
 * POST /api/payments/guest/initialize
 * Initialize payment for guest order using Zapper
 */
router.post('/initialize', async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { orderId, amount, paymentMethod, guestInfo } = req.body;
    // SECURITY: only allow redirects back to our own frontend (no open redirect via the
    // payment provider).
    const frontend = (process.env.FRONTEND_URL || 'https://itiyum.com').split(',')[0].trim().replace(/\/+$/, '');
    const sameOrigin = (u) => { try { return new URL(u).origin === new URL(frontend).origin; } catch { return false; } };
    const returnUrl = sameOrigin(req.body.returnUrl) ? req.body.returnUrl : `${frontend}/payment/callback?provider=zapper`;
    const cancelUrl = sameOrigin(req.body.cancelUrl) ? req.body.cancelUrl : `${frontend}/`;

    // Validate required fields
    if (!orderId || !amount || !paymentMethod || !returnUrl || !cancelUrl) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    if (!guestInfo || !guestInfo.name || !guestInfo.email || !guestInfo.phone) {
      return res.status(400).json({ error: 'Guest information required' });
    }

    // Get order details
    const orderResult = await client.query(
      `SELECT o.*, b.business_name, b.tenant_id
       FROM orders o
       JOIN businesses b ON o.business_id = b.id
       WHERE o.id = $1 AND o.payment_status = 'pending'`,
      [orderId]
    );

    if (orderResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Order not found or already paid' });
    }

    const order = orderResult.rows[0];

    // Verify order amount matches
    if (parseFloat(order.total_amount) !== parseFloat(amount)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Amount mismatch' });
    }

    // Create payment transaction
    const transactionId = uuidv4();
    // Zapper merchantOrderId limit is 60 chars: GUEST_ + uuid-prefix + timestamp
    const reference = `GUEST_${orderId.replace(/-/g, '').substring(0, 12)}_${Date.now()}`;

    // Initialize Zapper payment session
    let paymentUrl = '';
    let sessionId = '';

    if (paymentMethod === 'ewallet' || paymentMethod === 'credit_card') {
      if (!zapperService.isConfigured()) {
        await client.query('ROLLBACK');
        return res.status(503).json({ error: 'Payment service not configured' });
      }

      // Create Zapper session (Zapper supports both eWallet and credit card payments)
      const session = await zapperService.createSession({
        requestId: zapperService.uuid(),
        merchantOrderId: reference,
        amountZAR: parseFloat(amount),
        notificationUrl: process.env.ZAPPER_WEBHOOK_URL || `${process.env.API_BASE_URL}/api/payments/zapper/webhook`,
        returnUrl: returnUrl,
        cancelUrl: cancelUrl,
        origin: process.env.FRONTEND_URL || 'https://itiyum.com',
        siteName: 'Itiyum',
        customFields: [
          { key: 'Payment Type', value: 'guest_order' },
          { key: 'Order ID', value: orderId },
          { key: 'Guest Email', value: guestInfo.email },
          { key: 'Guest Name', value: guestInfo.name },
          { key: 'Payment Method', value: paymentMethod }
        ]
      });

      sessionId = session.sessionId;
      paymentUrl = session.redirectUrl;
    } else {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Invalid payment method for guest checkout' });
    }

    // Store pending transaction
    await client.query(
      `INSERT INTO payment_transactions (
        id, order_id, tenant_id, email, amount, currency, channel,
        status, reference, metadata, created_at
      ) VALUES ($1, $2, $3, $4, $5, 'ZAR', $6, 'pending', $7, $8, NOW())`,
      [
        transactionId,
        orderId,
        order.tenant_id,
        guestInfo.email,
        amount,
        paymentMethod,
        reference,
        JSON.stringify({
          guestName: guestInfo.name,
          guestEmail: guestInfo.email,
          guestPhone: guestInfo.phone,
          type: 'guest_order',
          order_id: orderId,
          expected_amount: parseFloat(order.total_amount),
          orderNumber: order.order_number,
          businessName: order.business_name,
          zapper_session_id: sessionId
        })
      ]
    );

    await client.query('COMMIT');

    res.json({
      success: true,
      transactionId,
      reference,
      sessionId,
      paymentUrl,
      amount,
      currency: 'ZAR',
      provider: 'zapper'
    });

  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error initializing guest payment:', error);
    res.status(500).json({ error: 'Failed to initialize payment' });
  } finally {
    client.release();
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
