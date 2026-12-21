/**
 * Gateway-independent payment endpoints (mounted at /api/payments).
 *
 *   POST /webhooks/paystack             Paystack events (signed: x-paystack-signature)
 *   POST /webhooks/zapper/:accountId    a restaurant's Zapper notifications (signed with its key)
 *   GET  /return/:reference             where gateways send the payer back; confirms, then
 *                                       redirects to the website or the app
 *   GET  /status/:reference             payment status for polling (no personal data)
 *   GET  /methods/:businessId           how diners can pay at a restaurant
 */
const express = require('express');
const pool = require('../config/database');
const orchestrator = require('../services/payments/orchestrator');
const paystack = require('../services/payments/gateways/paystack');
const zapper = require('../services/payments/gateways/zapper');
require('../services/payments/orderPayments');
require('../services/payments/purposes');

const router = express.Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF_RE = /^[A-Za-z0-9._=-]{6,80}$/;

router.post('/webhooks/paystack', async (req, res) => {
  const raw = req.rawBody ? req.rawBody.toString('utf8') : null;
  if (!paystack.verifySignature(raw, req.headers['x-paystack-signature'])) {
    return res.status(401).json({ error: 'Invalid signature' });
  }
  try {
    const body = JSON.parse(raw);
    for (const ev of paystack.parseWebhook(body)) await orchestrator.applyEvent('paystack', ev, body);
    res.json({ received: true });
  } catch (e) {
    console.error('Paystack webhook failed:', e.message);
    res.status(500).json({ error: 'Webhook processing failed' }); // Paystack retries
  }
});

router.post('/webhooks/zapper/:accountId', async (req, res) => {
  if (!UUID_RE.test(req.params.accountId)) return res.status(404).json({ error: 'Unknown account' });
  try {
    const { rows } = await pool.query('SELECT * FROM merchant_payment_accounts WHERE id = $1 AND provider = $2', [req.params.accountId, 'zapper']);
    const notification = req.body || {};
    if (!rows[0] || !zapper.verifyWebhook(notification, rows[0])) return res.status(401).json({ error: 'Invalid signature' });
    for (const ev of zapper.parseWebhook(notification)) {
      // The reference must belong to this restaurant's account.
      const intent = await orchestrator.loadIntent(ev.reference);
      if (!intent || intent.merchant_account_id !== rows[0].id) continue;
      await orchestrator.applyEvent('zapper', ev, notification);
    }
    res.json({ received: true });
  } catch (e) {
    console.error('Zapper webhook failed:', e.message);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
});

router.get('/return/:reference', async (req, res) => {
  if (!REF_RE.test(req.params.reference)) return res.status(404).send('Unknown payment');
  let intent = await orchestrator.loadIntent(req.params.reference);
  if (!intent) return res.status(404).send('Unknown payment');
  try { intent = (await orchestrator.confirm(intent.reference)) || intent; } catch (e) { console.error('Payment confirm failed:', e.message); }
  res.redirect(302, orchestrator.returnUrlFor(intent));
});

router.get('/status/:reference', async (req, res) => {
  if (!REF_RE.test(req.params.reference)) return res.status(404).json({ error: 'Unknown payment' });
  let intent = await orchestrator.loadIntent(req.params.reference);
  if (!intent) return res.status(404).json({ error: 'Unknown payment' });
  if (intent.status === 'pending' && req.query.refresh === '1') {
    try { intent = (await orchestrator.confirm(intent.reference)) || intent; } catch (_) { /* keep pending */ }
  }
  res.set('Cache-Control', 'no-store');
  res.json({
    reference: intent.reference, status: intent.status, purpose: intent.purpose, amount: parseFloat(intent.amount),
    orderId: intent.purpose === 'order' ? intent.purpose_id : undefined,
    bookingId: intent.purpose === 'booking_deposit' ? intent.purpose_id : undefined
  });
});

router.get('/methods/:businessId', async (req, res) => {
  if (!UUID_RE.test(req.params.businessId)) return res.status(400).json({ error: 'Invalid business' });
  try {
    const methods = await orchestrator.methodsFor(req.params.businessId);
    res.json({ methods: methods.map(({ id, label, online }) => ({ id, label, online })) });
  } catch (e) {
    res.status(500).json({ error: 'Could not load payment methods' });
  }
});

module.exports = router;
