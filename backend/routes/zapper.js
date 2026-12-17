const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const zapperService = require('../services/zapperService');
const { authenticateToken } = require('../middleware/auth');

// Helper: webhook URL / return / cancel / origin
function zapperUrls() {
  const callback = process.env.ZAPPER_CALLBACK_URL || 'https://itiyum.com/payment/callback';
  let origin = 'https://itiyum.com';
  try { origin = new URL(callback).origin; } catch (_) { /* keep default */ }
  return {
    notificationUrl: process.env.ZAPPER_WEBHOOK_URL || 'https://itiyum.com/api/payments/zapper/webhook',
    returnUrl: `${callback}?provider=zapper`,
    cancelUrl: `${callback}?provider=zapper&cancelled=1`,
    origin
  };
}

function newRef(prefix) {
  return `ZAP_${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Zapper only ever reports Success or Failed. Anything else (including an
 * undefined status while the payment is still being processed) is treated as
 * pending and must NOT finalise the transaction.
 */
function normalizeZapperStatus(rawStatus) {
  if (rawStatus === 'Success') return 'Success';
  if (rawStatus === 'Failed') return 'Failed';
  return 'Pending';
}

/**
 * Update a payment transaction exactly once. A transaction that has already
 * succeeded is never downgraded to failed/pending (avoids the "successful then
 * unsuccessful" flip caused by out-of-order webhook + verify calls).
 * Returns true when this call performed the finalisation.
 */
async function finalizeTransaction(reference, status, { paidAt, amount } = {}) {
  if (status === 'Pending') return false;

  const result = await pool.query(`
    UPDATE payment_transactions
    SET status = $1,
        paid_at = CASE WHEN $1 = 'success' THEN COALESCE($2, CURRENT_TIMESTAMP) ELSE paid_at END,
        channel = 'zapper',
        amount = COALESCE($3, amount),
        updated_at = CURRENT_TIMESTAMP
    WHERE reference = $4
      AND status IS DISTINCT FROM 'success'
    RETURNING id, metadata
  `, [status === 'Success' ? 'success' : 'failed', paidAt || null, amount ?? null, reference]);

  return result.rows.length > 0;
}

/**
 * GET /api/payments/zapper/config
 * Whether Zapper is configured.
 */
router.get('/config', (req, res) => {
  res.json({ enabled: zapperService.isConfigured(), provider: 'zapper', currency: 'ZAR' });
});

/**
 * GET /api/payments/zapper/health
 * Smoke test: attempts to create a Zapper session with a small amount to prove
 * the credentials are valid and reachable. No money is moved by creating a session.
 */
router.get('/health', async (req, res) => {
  try {
    if (!zapperService.isConfigured()) {
      return res.status(503).json({ ok: false, error: 'Zapper not configured (ZAPPER_MERCHANT_ID / ZAPPER_SITE_ID / ZAPPER_SITE_API_KEY missing)' });
    }
    const urls = zapperUrls();
    const result = await zapperService.createSession({
      requestId: zapperService.uuid(),
      merchantOrderId: newRef('HEALTH'),
      amountZAR: 0.01,
      notificationUrl: urls.notificationUrl,
      returnUrl: urls.returnUrl,
      cancelUrl: urls.cancelUrl,
      origin: urls.origin,
      siteName: 'Itiyum Health Check'
    });
    res.json({ ok: true, sessionId: result.sessionId, message: 'Zapper reachable and credentials valid' });
  } catch (error) {
    res.status(503).json({ ok: false, error: error.message });
  }
});

/**
 * POST /api/payments/zapper/initialize
 * Create a Zapper session for a subscription / ad campaign / booking.
 * Body: { type, amountZAR, planId?, adCampaignId?, bookingId?, billingCycle? }
 */
router.post('/initialize', authenticateToken, async (req, res) => {
  try {
    if (!zapperService.isConfigured()) {
      return res.status(503).json({ error: 'Zapper is not configured' });
    }

    const { type, amountZAR, planId, adCampaignId, bookingId, billingCycle } = req.body;
    const userId = req.user.userId;
    const tenantId = req.user.tenant_id;

    if (!type || !amountZAR || amountZAR <= 0 || ![ 'subscription', 'ad_campaign', 'booking' ].includes(type)) {
      return res.status(400).json({ error: 'type and a positive amountZAR are required' });
    }

    // MONEY/SECURITY: for ad campaigns, only the owner may pay, and the amount
    // must match the campaign budget (no funding arbitrary campaigns / amounts).
    let adAmount = amountZAR;
    if (type === 'ad_campaign') {
      if (!adCampaignId) {
        return res.status(400).json({ error: 'adCampaignId is required for an ad campaign payment' });
      }
      const adResult = await pool.query(
        'SELECT id, total_budget, payment_required FROM ad_campaigns WHERE id = $1 AND user_id = $2',
        [adCampaignId, userId]
      );
      if (adResult.rows.length === 0) {
        return res.status(404).json({ error: 'Ad campaign not found' });
      }
      const ad = adResult.rows[0];
      if (ad.payment_required === false) {
        return res.status(400).json({ error: 'This ad campaign has already been paid for' });
      }
      adAmount = parseFloat(ad.total_budget) || amountZAR;
      if (Math.abs(adAmount - amountZAR) > 0.01) {
        return res.status(400).json({ error: 'Payment amount does not match the ad campaign budget' });
      }
    }

    const metadata = {
      type,
      user_id: userId,
      tenant_id: tenantId,
      ...(planId ? { plan_id: planId, billing_cycle: billingCycle || 'monthly' } : {}),
      ...(adCampaignId ? { ad_campaign_id: adCampaignId } : {}),
      ...(bookingId ? { booking_id: bookingId } : {})
    };

    const reference = newRef(type.toUpperCase());
    const urls = zapperUrls();

    const session = await zapperService.createSession({
      requestId: zapperService.uuid(),
      merchantOrderId: reference,
      amountZAR: adAmount,
      notificationUrl: urls.notificationUrl,
      returnUrl: urls.returnUrl,
      cancelUrl: urls.cancelUrl,
      origin: urls.origin,
      siteName: 'Itiyum',
      customFields: [
        { key: 'Payment Type', value: type },
        { key: 'User', value: userId }
      ]
    });

    // Store pending transaction
    await pool.query(`
      INSERT INTO payment_transactions (tenant_id, user_id, reference, email, amount, currency, status, metadata)
      VALUES ($1, $2, $3, $4, $5, 'ZAR', 'pending', $6)
      ON CONFLICT (reference) DO UPDATE
      SET amount = EXCLUDED.amount, metadata = EXCLUDED.metadata, updated_at = CURRENT_TIMESTAMP
    `, [
      tenantId, userId, reference, req.user.email, adAmount,
      { ...metadata, zapper_session_id: session.sessionId }
    ]);

    res.json({
      success: true,
      provider: 'zapper',
      reference,
      sessionId: session.sessionId,
      redirectUrl: session.redirectUrl,
      amount: adAmount
    });
  } catch (error) {
    console.error('Zapper initialize error:', error);
    res.status(500).json({ error: error.message || 'Failed to initialize Zapper payment' });
  }
});

/**
 * POST /api/payments/zapper/webhook
 * Zapper payment notification. Signature-validated.
 */
router.post('/webhook', async (req, res) => {
  try {
    // The global express.json() already parses the body; guard against raw/buffer too.
    const notification = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const signature = notification.signature;

    if (!zapperService.verifyWebhookSignature(notification, signature)) {
      console.warn('Zapper webhook signature invalid');
      return res.status(400).json({ error: 'Invalid signature' });
    }

    const status = normalizeZapperStatus(notification.paymentStatus);
    const reference = notification.merchantOrderId;

    // Find the transaction
    const tx = await pool.query('SELECT * FROM payment_transactions WHERE reference = $1', [reference]);
    if (tx.rows.length === 0) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    if (tx.rows[0].status === 'success') {
      return res.status(200).json({ received: true, alreadyProcessed: true });
    }

    const amount = (notification.amount || 0) / 100; // cents -> ZAR
    const finalized = await finalizeTransaction(reference, status, {
      paidAt: notification.paymentUTCDate || null,
      amount
    });

    if (finalized && status === 'Success') {
      await applySuccess(tx.rows[0].metadata, reference, notification);
    }

    res.status(200).json({ received: true });
  } catch (error) {
    console.error('Zapper webhook error:', error);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
});

/**
 * GET /api/payments/zapper/verify?sessionId=...&reference=...
 * Poll payment status from Zapper and update the ledger.
 */
router.get('/verify', authenticateToken, async (req, res) => {
  try {
    const { sessionId, reference } = req.query;
    let payment;

    if (sessionId) {
      payment = await zapperService.getPaymentBySession(sessionId);
    } else if (reference) {
      payment = await zapperService.getPaymentByReference(reference);
    } else {
      return res.status(400).json({ error: 'sessionId or reference is required' });
    }

    const status = normalizeZapperStatus(payment.paymentStatus);

    if (payment.merchantOrderId) {
      const tx = await pool.query('SELECT * FROM payment_transactions WHERE reference = $1', [payment.merchantOrderId]);
      if (tx.rows.length > 0) {
        const amount = (payment.amount || 0) / 100;

        if (tx.rows[0].status !== 'success') {
          const finalized = await finalizeTransaction(payment.merchantOrderId, status, {
            paidAt: payment.paymentUTCDate || null,
            amount
          });

          if (finalized && status === 'Success') {
            await applySuccess(tx.rows[0].metadata, payment.merchantOrderId, payment);
          }
        }
      }
    }

    res.json({
      success: status === 'Success',
      status,
      paymentReference: payment.paymentReference,
      userMessage: payment.userMessage
    });
  } catch (error) {
    console.error('Zapper verify error:', error);
    res.status(500).json({ error: error.message || 'Failed to verify payment' });
  }
});

/**
 * Activate a subscription / ad campaign / booking after a successful payment.
 */
async function applySuccess(metadata, reference, payment) {
  if (!metadata || !metadata.type) return;

  if (metadata.type === 'subscription') {
    const { user_id, plan_id, tenant_id, billing_cycle } = metadata;
    const cycle = billing_cycle || 'monthly';
    const startDate = new Date();
    const endDate = new Date();
    const nextBilling = new Date();
    if (cycle === 'yearly') {
      endDate.setFullYear(endDate.getFullYear() + 1);
      nextBilling.setFullYear(nextBilling.getFullYear() + 1);
    } else {
      endDate.setMonth(endDate.getMonth() + 1);
      nextBilling.setMonth(nextBilling.getMonth() + 1);
    }
    const amount = (payment.amount || 0) / 100;

    const sub = await pool.query(`
      INSERT INTO user_subscriptions (tenant_id, user_id, plan_id, status, billing_cycle, current_price, start_date, end_date, next_billing_date, payment_reference)
      VALUES ($1, $2, $3, 'active', $4, $5, $6, $7, $8, $9)
      ON CONFLICT (user_id) DO UPDATE SET
        plan_id = $3, status = 'active', billing_cycle = $4, current_price = $5,
        start_date = $6, end_date = $7, next_billing_date = $8, payment_reference = $9,
        updated_at = NOW()
      RETURNING id
    `, [tenant_id, user_id, plan_id, cycle, amount, startDate, endDate, nextBilling, reference]);

    await pool.query('UPDATE payment_transactions SET subscription_id = $1 WHERE reference = $2', [sub.rows[0].id, reference]);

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

  } else if (metadata.type === 'booking') {
    await pool.query(`
      UPDATE bookings SET status = 'confirmed', updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [metadata.booking_id]);
    await pool.query('UPDATE payment_transactions SET booking_id = $1 WHERE reference = $2', [metadata.booking_id, reference]);
  }
}

module.exports = router;
