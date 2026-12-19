const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken } = require('../middleware/auth');

// The platform's business banking details for manual EFT/wire payments.
// Clients transfer to this account and quote the reference so we can match it.
const BANK_DETAILS = {
  bankName: process.env.BANK_NAME || 'FNB / RMB',
  accountHolder: process.env.BANK_ACCOUNT_HOLDER || 'Itiyum (Pty) Ltd',
  accountType: process.env.BANK_ACCOUNT_TYPE || 'Gold Business Account',
  accountNumber: process.env.BANK_ACCOUNT_NUMBER || '63170832159',
  branchCode: process.env.BANK_BRANCH_CODE || '250655'
};

function newRef(prefix) {
  return `BANK_${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * GET /api/payments/bank/details
 * Public - returns the business banking details clients use for EFT.
 */
router.get('/details', (req, res) => {
  res.json({ ...BANK_DETAILS, currency: 'ZAR' });
});

/**
 * POST /api/payments/bank/initialize
 * Record an intent to pay via bank transfer and return the reference + bank details.
 * Body: { type: 'subscription'|'ad_campaign'|'booking', amountZAR, planId?, adCampaignId?, bookingId?, billingCycle? }
 */
router.post('/initialize', authenticateToken, async (req, res) => {
  try {
    const { type, amountZAR, planId, adCampaignId, bookingId, billingCycle } = req.body;
    const userId = req.user.userId;
    const tenantId = req.user.tenant_id;

    if (!type || ![ 'subscription', 'ad_campaign', 'booking' ].includes(type)) {
      return res.status(400).json({ error: 'A valid payment type is required' });
    }
    // MONEY: the amount owed is computed here; the browser's figure is never trusted
    let amountDue;
    const cycle = billingCycle === 'yearly' ? 'yearly' : 'monthly';
    if (type === 'subscription') {
      const billing = require('../services/subscriptionBilling');
      const plan = planId && await billing.resolvePlan(planId);
      if (!plan) return res.status(404).json({ error: 'Plan not found' });
      const q = await billing.quote(userId, plan, cycle);
      if (['downgrade', 'switch_free', 'current'].includes(q.action) || q.amountDue <= 0) {
        return res.status(409).json({ error: 'This change does not need a bank payment.', quote: q });
      }
      amountDue = q.amountDue;
      req.body.planId = plan.id;
    } else if (type === 'ad_campaign') {
      const { rows } = await pool.query(
        'SELECT total_budget FROM ad_campaigns WHERE id::text = $1 AND user_id = $2 AND payment_required = true', [String(adCampaignId || ''), userId]);
      if (!rows.length) return res.status(404).json({ error: 'Ad campaign not found or already paid' });
      amountDue = parseFloat(rows[0].total_budget);
    } else {
      const { rows } = await pool.query(
        'SELECT COALESCE(NULLIF(total_amount, 0), tier_price) AS amount FROM bookings WHERE id::text = $1 AND user_id = $2', [String(bookingId || ''), userId]);
      if (!rows.length) return res.status(404).json({ error: 'Booking not found' });
      amountDue = parseFloat(rows[0].amount);
    }
    if (!Number.isFinite(amountDue) || amountDue <= 0) return res.status(400).json({ error: 'Nothing to pay' });

    const metadata = {
      type,
      method: 'bank_transfer',
      user_id: userId,
      tenant_id: tenantId,
      expected_amount: amountDue,
      ...(type === 'subscription' ? { plan_id: req.body.planId, billing_cycle: cycle } : {}),
      ...(adCampaignId ? { ad_campaign_id: adCampaignId } : {}),
      ...(bookingId ? { booking_id: bookingId } : {})
    };

    const reference = newRef(type.toUpperCase());

    // Store a pending transaction. It is activated only once the bank transfer
    // is matched (reference in narration) - typically confirmed by an admin.
    await pool.query(`
      INSERT INTO payment_transactions (tenant_id, user_id, reference, email, amount, currency, status, metadata)
      VALUES ($1, $2, $3, $4, $5, 'ZAR', 'pending', $6)
      ON CONFLICT (reference) DO UPDATE
      SET amount = EXCLUDED.amount, metadata = EXCLUDED.metadata, updated_at = CURRENT_TIMESTAMP
    `, [tenantId, userId, reference, req.user.email, amountDue, metadata]);

    res.json({
      success: true,
      provider: 'bank_transfer',
      reference,
      amount: amountDue,
      bankDetails: BANK_DETAILS,
      instructions: `Please transfer R${amountDue.toFixed(2)} to the account below using "${reference}" as the payment reference, and we'll activate your ${type} once it reflects. Allow up to 24 working hours.`
    });
  } catch (error) {
    console.error('Bank transfer init error:', error);
    res.status(500).json({ error: 'Failed to create bank transfer instruction' });
  }
});

/**
 * POST /api/payments/bank/confirm
 * The customer confirms they have made the EFT. Moves the pending transaction
 * to 'processing' (awaiting reconciliation) so it is clearly queued for review
 * and returns the tracking reference.
 */
router.post('/confirm', authenticateToken, async (req, res) => {
  try {
    const { reference } = req.body;
    const userId = req.user.userId;

    if (!reference) {
      return res.status(400).json({ error: 'reference is required' });
    }

    const result = await pool.query(`
      UPDATE payment_transactions
      SET status = 'processing',
          metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
            'awaiting_verification', true,
            'user_confirmed_at', NOW()::text
          ),
          updated_at = CURRENT_TIMESTAMP
      WHERE reference = $1
        AND user_id = $2
        AND status IN ('pending', 'processing')
      RETURNING id, reference, status, amount, currency
    `, [reference, userId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Pending bank transfer not found' });
    }

    res.json({
      success: true,
      message: 'Thank you. Your bank transfer has been logged and will be activated once the payment reflects.',
      transaction: result.rows[0]
    });
  } catch (error) {
    console.error('Bank transfer confirm error:', error);
    res.status(500).json({ error: 'Failed to confirm bank transfer' });
  }
});

module.exports = router;
