const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const zapperService = require('../services/zapperService');
const { applySuccess } = require('../services/paymentEffects');
const billing = require('../services/subscriptionBilling');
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
  return `ZAP_${prefix}_${Date.now()}_${require('crypto').randomBytes(6).toString('hex')}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * MONEY: a payment only counts if Zapper reports at least the amount we asked for.
 * Without this, a session created for R1 could activate a R999 plan.
 */
function amountCoversExpected(expected, paid) {
  const want = parseFloat(expected);
  if (!Number.isFinite(want) || want <= 0) return false;
  return Number.isFinite(paid) && paid + 0.01 >= want;
}

async function markAmountMismatch(reference, paid) {
  await pool.query(`
    UPDATE payment_transactions
    SET status = 'failed',
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('failure_reason', 'amount_mismatch', 'paid_amount', $2::numeric),
        updated_at = CURRENT_TIMESTAMP
    WHERE reference = $1 AND status IS DISTINCT FROM 'success'
  `, [reference, paid]);
  console.error(`Zapper payment ${reference} paid ${paid} which is less than the amount owed; not activated`);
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
    res.status(503).json({ ok: false, error: 'Zapper is unreachable' });
  }
});

/**
 * POST /api/payments/zapper/initialize
 * Create a Zapper session for a subscription / ad campaign / booking.
 * Body: { type, amountZAR, planId?, adCampaignId?, bookingId?, billingCycle? }
 */
router.post('/initialize', authenticateToken, async (req, res) => {
  try {
    const { type, amountZAR, planId, adCampaignId, bookingId, billingCycle } = req.body;
    const userId = req.user.userId;
    const tenantId = req.user.tenant_id;

    const requested = Number(amountZAR);
    if (!type || !Number.isFinite(requested) || requested <= 0 || ![ 'subscription', 'ad_campaign', 'booking' ].includes(type)) {
      return res.status(400).json({ error: 'type and a positive amountZAR are required' });
    }
    const cycle = billingCycle === 'yearly' ? 'yearly' : 'monthly';
    // Validate the request before reporting provider availability
    if (!zapperService.isConfigured()) {
      return res.status(503).json({ error: 'Zapper is not configured' });
    }

    // MONEY/SECURITY: the amount charged always comes from the database, never the client.
    let adAmount = requested;
    let resolvedPlanId = null;

    let subscriptionQuote = null;
    if (type === 'subscription') {
      if (!planId) return res.status(400).json({ error: 'planId is required for a subscription payment' });
      const plan = await billing.resolvePlan(planId);
      if (!plan) return res.status(404).json({ error: 'Plan not found' });
      // MONEY: the amount is always the server-side quote (price minus any upgrade
      // credit); whatever the browser sent is ignored.
      subscriptionQuote = await billing.quote(userId, plan, cycle);
      if (['downgrade', 'switch_free', 'current'].includes(subscriptionQuote.action)) {
        return res.status(409).json({
          error: subscriptionQuote.action === 'current' ? 'You are already on this plan.'
            : 'This change does not need a payment. Use the plan change option instead.',
          quote: subscriptionQuote
        });
      }
      if (subscriptionQuote.amountDue <= 0) {
        // Upgrade fully covered by the unused value of the current period
        await billing.activatePaidPlan({ userId, tenantId, planId: plan.id, cycle, amountPaid: 0, reference: null });
        return res.json({ success: true, activated: true, quote: subscriptionQuote });
      }
      adAmount = subscriptionQuote.amountDue;
      resolvedPlanId = plan.id;
    }

    if (type === 'booking') {
      if (!bookingId || !UUID_RE.test(String(bookingId))) {
        return res.status(400).json({ error: 'bookingId is required for a booking payment' });
      }
      const bookingResult = await pool.query(
        "SELECT COALESCE(NULLIF(total_amount, 0), tier_price) AS amount, status FROM bookings WHERE id = $1 AND user_id = $2",
        [bookingId, userId]
      );
      if (bookingResult.rows.length === 0) {
        return res.status(404).json({ error: 'Booking not found' });
      }
      const owed = parseFloat(bookingResult.rows[0].amount);
      if (!Number.isFinite(owed) || owed <= 0) {
        return res.status(400).json({ error: 'This booking does not require payment' });
      }
      if (Math.abs(owed - requested) > 0.01) {
        return res.status(400).json({ error: 'Payment amount does not match the booking amount' });
      }
      adAmount = owed;
    }

    if (type === 'ad_campaign') {
      if (!adCampaignId) {
        return res.status(400).json({ error: 'adCampaignId is required for an ad campaign payment' });
      }
      if (!UUID_RE.test(String(adCampaignId))) {
        return res.status(404).json({ error: 'Ad campaign not found' });
      }
      const adResult = await pool.query(
        'SELECT id, total_budget, payment_required FROM ad_campaigns WHERE id = $1 AND user_id = $2 AND tenant_id = $3',
        [adCampaignId, userId, tenantId]
      );
      if (adResult.rows.length === 0) {
        return res.status(404).json({ error: 'Ad campaign not found' });
      }
      const ad = adResult.rows[0];
      if (ad.payment_required === false) {
        return res.status(400).json({ error: 'This ad campaign has already been paid for' });
      }
      adAmount = parseFloat(ad.total_budget);
      if (!Number.isFinite(adAmount) || adAmount <= 0 || Math.abs(adAmount - requested) > 0.01) {
        return res.status(400).json({ error: 'Payment amount does not match the ad campaign budget' });
      }
    }

    const metadata = {
      type,
      user_id: userId,
      tenant_id: tenantId,
      expected_amount: adAmount,
      ...(type === 'subscription' ? { plan_id: resolvedPlanId, billing_cycle: cycle, quote_action: subscriptionQuote?.action, credit: subscriptionQuote?.credit } : {}),
      ...(type === 'ad_campaign' ? { ad_campaign_id: adCampaignId } : {}),
      ...(type === 'booking' ? { booking_id: bookingId } : {})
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
    console.error('Zapper initialize error:', error.message);
    res.status(500).json({ error: 'Failed to initialize Zapper payment' });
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

    const amount = (Number(notification.amount) || 0) / 100; // cents -> ZAR
    if (status === 'Success' && !amountCoversExpected(tx.rows[0].metadata?.expected_amount ?? tx.rows[0].amount, amount)) {
      await markAmountMismatch(reference, amount);
      return res.status(200).json({ received: true });
    }
    const finalized = await finalizeTransaction(reference, status, {
      paidAt: notification.paymentUTCDate || null,
      amount
    });

    if (finalized && status === 'Success') {
      await applySuccess(tx.rows[0].metadata, reference, notification);
    }

    res.status(200).json({ received: true });
  } catch (error) {
    console.error('Zapper webhook error:', error.message);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
});

/**
 * GET /api/payments/zapper/verify?sessionId=...&reference=...
 * Poll payment status from Zapper and update the ledger.
 */
router.get('/verify', authenticateToken, async (req, res) => {
  try {
    const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId : null;
    const reference = typeof req.query.reference === 'string' ? req.query.reference : null;
    const isAdmin = (req.user.roles || []).includes('Itiyum Admin');
    let payment;

    // SECURITY: look the transaction up first and require that it belongs to the caller.
    const own = await pool.query(
      `SELECT reference FROM payment_transactions
        WHERE (reference = $1 OR metadata->>'zapper_session_id' = $2)
          AND ($3::boolean OR user_id = $4)
        LIMIT 1`,
      [reference, sessionId, isAdmin, req.user.id]
    );
    if (!sessionId && !reference) {
      return res.status(400).json({ error: 'sessionId or reference is required' });
    }
    if (own.rows.length === 0) {
      return res.status(404).json({ error: 'Payment not found' });
    }

    if (sessionId) {
      payment = await zapperService.getPaymentBySession(sessionId);
    } else {
      payment = await zapperService.getPaymentByReference(reference);
    }

    const status = normalizeZapperStatus(payment.paymentStatus);

    if (payment.merchantOrderId && payment.merchantOrderId === own.rows[0].reference) {
      const tx = await pool.query('SELECT * FROM payment_transactions WHERE reference = $1', [payment.merchantOrderId]);
      if (tx.rows.length > 0) {
        const amount = (Number(payment.amount) || 0) / 100;

        if (status === 'Success' && tx.rows[0].status !== 'success' &&
            !amountCoversExpected(tx.rows[0].metadata?.expected_amount ?? tx.rows[0].amount, amount)) {
          await markAmountMismatch(payment.merchantOrderId, amount);
          return res.json({ success: false, status: 'Failed', userMessage: 'The amount paid does not match the amount owed.' });
        }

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
    console.error('Zapper verify error:', error.message);
    res.status(500).json({ error: 'Failed to verify payment' });
  }
});

module.exports = router;
