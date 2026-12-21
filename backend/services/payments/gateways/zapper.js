/**
 * Zapper adapter for marketplace orders: the payment goes to the RESTAURANT's own
 * Zapper merchant account (its credentials are stored encrypted on its merchant
 * payment account). Zapper has no split payments, so Itiyum's commission on these
 * orders is accrued and invoiced. Zapper refunds are made by the restaurant in its
 * Zapper portal; Itiyum records them.
 *
 * Webhooks arrive at /api/payments/webhooks/zapper/<merchant account id> so the
 * signature is checked with that restaurant's own key.
 */
const zapperService = require('../../zapperService');
const { open } = require('../secrets');

function credentialsOf(account) {
  if (!account?.credentials_encrypted) return null;
  const c = open(account.credentials_encrypted) || {};
  return c.merchantId && c.siteId && c.apiKey ? { merchantId: c.merchantId, merchantSiteId: c.siteId, apiKey: c.apiKey } : null;
}

function normaliseStatus(raw) {
  const s = String(raw || '').toLowerCase();
  if (['success', 'paid', 'completed', 'approved'].includes(s)) return 'succeeded';
  if (['failed', 'cancelled', 'canceled', 'declined', 'expired', 'error'].includes(s)) return 'failed';
  return 'pending';
}

async function createCheckout({ reference, amount, merchantAccount, metadata, urls, siteName }) {
  const credentials = credentialsOf(merchantAccount);
  if (!credentials) throw Object.assign(new Error('This restaurant has not connected Zapper'), { status: 409 });
  const session = await zapperService.createSession({
    merchantOrderId: reference,
    amountZAR: Number(amount),
    notificationUrl: urls.notification,
    returnUrl: urls.success,
    cancelUrl: urls.cancel,
    origin: urls.origin,
    siteName: (siteName || 'Itiyum').slice(0, 60),
    customFields: [
      { key: 'Payment Type', value: metadata?.purpose || 'order' },
      { key: 'Reference', value: reference }
    ],
    credentials
  });
  return { checkoutUrl: session.redirectUrl, providerReference: session.sessionId };
}

async function verify(reference, { merchantAccount, providerReference }) {
  const credentials = credentialsOf(merchantAccount);
  if (!credentials || !providerReference) return { status: 'pending', reference };
  const res = await zapperService.getPaymentBySession(providerReference, credentials);
  const p = Array.isArray(res.payments) ? res.payments[0] : (res.payment || res);
  return {
    status: normaliseStatus(p?.paymentStatus || p?.status),
    reference,
    amount: p?.amount != null ? Number(p.amount) / 100 : null,
    paidAt: p?.paymentUTCDate || null,
    gatewayFee: null
  };
}

function verifyWebhook(notification, merchantAccount) {
  const credentials = credentialsOf(merchantAccount);
  return Boolean(credentials) && zapperService.verifyWebhookSignature(notification, notification?.signature, credentials);
}

function parseWebhook(n) {
  return [{
    key: `zapper:${n.paymentReference || n.sessionId}:${n.paymentStatus}`,
    type: 'payment',
    reference: n.merchantOrderId,
    status: normaliseStatus(n.paymentStatus),
    data: { amount: Number(n.amount || 0) / 100, paidAt: n.paymentUTCDate || null, providerReference: n.sessionId }
  }];
}

module.exports = {
  id: 'zapper', label: 'Zapper (scan or card)', supportsSplit: false, supportsRefund: false, supportsSavedCards: false,
  credentialsOf, createCheckout, verify, verifyWebhook, parseWebhook, normaliseStatus
};
