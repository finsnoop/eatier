/**
 * Payment orchestration (management proposal, slides 19–21): one gateway-independent
 * layer between Itiyum's commerce (orders, deposits, invoices, ads, subscriptions) and
 * the payment providers.
 *
 *   - Restaurant payments settle to the restaurant: a Paystack subaccount (Itiyum's fee
 *     split at source) or the restaurant's own Zapper account (fee invoiced), or cash.
 *     A restaurant that has connected nothing takes cash only; Itiyum never holds
 *     restaurant money (no APPROVED_MANAGED_SETTLEMENT without approval).
 *   - Itiyum's own sales (invoices, ads, subscriptions, card setup) are paid to Itiyum's
 *     Paystack account.
 *   - Every payment has an immutable reference; every verified gateway event is stored
 *     once (payment_events) and applied once, so retries and duplicates are harmless.
 *
 * Purposes register what happens on success/failure/refund with onPurpose().
 */
const crypto = require('crypto');
const pool = require('../../config/database');
const paystack = require('./gateways/paystack');
const zapper = require('./gateways/zapper');

const GATEWAYS = { paystack, zapper };
const handlers = {};
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

function onPurpose(purpose, h) { handlers[purpose] = { ...(handlers[purpose] || {}), ...h }; }

function newReference(prefix) {
  return `ITY-${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function apiBase() { return (process.env.API_BASE_URL || 'https://itiyum.com/api').replace(/\/+$/, ''); }
function webBase() { return ((process.env.FRONTEND_URL || 'https://itiyum.com').split(',')[0] || '').trim().replace(/\/+$/, ''); }

// ------------------------------------------------------------------ restaurant methods

async function merchantAccounts(businessId, db = pool) {
  const { rows } = await db.query(
    `SELECT * FROM merchant_payment_accounts WHERE business_id = $1 AND status = 'active'`, [businessId]);
  return Object.fromEntries(rows.map((r) => [r.provider, r]));
}

/**
 * Payment methods a diner can use at a restaurant right now, best first.
 * [{ id: 'paystack'|'zapper'|'cash', label, online, settlement }]
 */
async function methodsFor(businessId, db = pool) {
  const { rows } = await db.query('SELECT settlement_strategy FROM businesses WHERE id = $1', [businessId]);
  const strategy = rows[0]?.settlement_strategy || 'AUTO';
  const accounts = await merchantAccounts(businessId, db);
  const out = [];
  if (accounts.paystack?.subaccount_code && paystack.isConfigured()) {
    out.push({ id: 'paystack', label: 'Card, EFT and more', online: true,
      settlement: ['DEFERRED_COMMISSION', 'MERCHANT_DIRECT', 'SUBSCRIPTION_ONLY'].includes(strategy) ? 'merchant_direct' : 'split' });
  }
  if (accounts.zapper && zapper.credentialsOf(accounts.zapper) && strategy !== 'GATEWAY_SPLIT') {
    out.push({ id: 'zapper', label: 'Zapper', online: true, settlement: 'merchant_direct' });
  }
  out.push({ id: 'cash', label: 'Cash', online: false, settlement: 'merchant_direct' });
  return out;
}

// ------------------------------------------------------------------ starting a payment

/**
 * Create a payment intent and the gateway checkout.
 *   purpose: order | booking_deposit | invoice | ad_purchase | subscription | card_setup
 *   provider: paystack | zapper (restaurant purposes use the restaurant's account)
 *   platformFee: Itiyum's share to split at source (restaurant purposes, Paystack only)
 *   returnTo: 'web' | 'app' (where the diner lands after paying)
 * Returns { intent, checkoutUrl }.
 */
async function start({ purpose, purposeId, businessId = null, userId = null, email, amount, provider, platformFee = 0,
  metadata = {}, returnTo = 'web', webReturnPath = null, siteName = null }) {
  const restaurantPurpose = purpose === 'order' || purpose === 'booking_deposit';
  if (!GATEWAYS[provider]) throw Object.assign(new Error('Unsupported payment method'), { status: 400 });
  if (!(amount > 0)) throw Object.assign(new Error('Nothing to pay'), { status: 400 });
  if (!email) throw Object.assign(new Error('An email address is needed for the payment receipt'), { status: 400 });

  let account = null;
  let settlement = 'platform';
  let fee = 0;
  if (restaurantPurpose) {
    const methods = await methodsFor(businessId);
    const method = methods.find((m) => m.id === provider);
    if (!method) throw Object.assign(new Error('This restaurant does not accept that payment method'), { status: 409 });
    account = (await merchantAccounts(businessId))[provider];
    settlement = method.settlement;
    fee = settlement === 'split' ? round2(Math.min(platformFee, amount)) : 0;
  } else if (provider !== 'paystack') {
    throw Object.assign(new Error('Itiyum payments are made by card through Paystack'), { status: 400 });
  }

  const reference = newReference(purpose === 'booking_deposit' ? 'DEP' : purpose.slice(0, 3).toUpperCase());
  const { rows } = await pool.query(`
    INSERT INTO payment_intents (reference, purpose, purpose_id, business_id, user_id, customer_email, provider,
      merchant_account_id, amount, platform_fee, settlement_mode, status, metadata)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'initiated',$12) RETURNING *`,
  [reference, purpose, purposeId, businessId, userId, email, provider, account?.id || null, round2(amount), fee,
    settlement, JSON.stringify({ ...metadata, returnTo, webReturnPath })]);
  const intent = rows[0];

  const returnUrl = `${apiBase()}/payments/return/${encodeURIComponent(reference)}`;
  try {
    let checkout;
    if (provider === 'paystack') {
      checkout = await paystack.createCheckout({
        reference, amount: intent.amount, email, callbackUrl: returnUrl,
        metadata: { purpose, purpose_id: purposeId, business_id: businessId },
        split: settlement === 'split' || settlement === 'merchant_direct' ? { subaccount: account?.subaccount_code, platformFee: fee } : null
      });
    } else {
      checkout = await zapper.createCheckout({
        reference, amount: intent.amount, merchantAccount: account, metadata: { purpose }, siteName,
        urls: { notification: `${apiBase()}/payments/webhooks/zapper/${account.id}`, success: returnUrl, cancel: returnUrl, origin: webBase() }
      });
    }
    await pool.query(`UPDATE payment_intents SET status = 'pending', provider_reference = $2, checkout_url = $3, updated_at = NOW() WHERE id = $1`,
      [intent.id, checkout.providerReference || null, checkout.checkoutUrl]);
    return { intent: { ...intent, status: 'pending', provider_reference: checkout.providerReference }, checkoutUrl: checkout.checkoutUrl };
  } catch (e) {
    await pool.query(`UPDATE payment_intents SET status = 'failed', metadata = metadata || $2, updated_at = NOW() WHERE id = $1`,
      [intent.id, JSON.stringify({ start_error: String(e.message).slice(0, 200) })]);
    throw Object.assign(new Error(`The payment could not be started: ${e.message}`), { status: e.status || 502 });
  }
}

// ------------------------------------------------------------------ applying results

async function loadIntent(reference, db = pool) {
  const { rows } = await db.query('SELECT * FROM payment_intents WHERE reference = $1', [reference]);
  return rows[0] || null;
}

/**
 * Apply a normalised gateway result once. ev: { key, type, reference, status, data }.
 * Returns 'applied' | 'duplicate' | 'ignored' | 'unknown'.
 */
async function applyEvent(provider, ev, payload) {
  const ins = await pool.query(`
    INSERT INTO payment_events (provider, event_key, event_type, reference, payload)
    VALUES ($1, $2, $3, $4, $5) ON CONFLICT (provider, event_key) DO NOTHING RETURNING id`,
  [provider, String(ev.key).slice(0, 200), ev.type, ev.reference, JSON.stringify(payload || ev)]);
  if (!ins.rows[0]) return 'duplicate';
  const eventId = ins.rows[0].id;
  const mark = (outcome, error = null) =>
    pool.query('UPDATE payment_events SET outcome = $2, error = $3 WHERE id = $1', [eventId, outcome, error]);

  try {
    const intent = ev.reference ? await loadIntent(ev.reference) : null;
    if (!intent) { await mark('ignored', 'unknown reference'); return 'unknown'; }

    if (ev.type === 'payment') {
      const result = await settle(intent, ev.status, ev.data || {});
      await mark(result ? 'applied' : 'ignored');
      return result ? 'applied' : 'ignored';
    }
    if (ev.type === 'refund') {
      await pool.query(`
        UPDATE payment_refunds SET status = $2, updated_at = NOW()
        WHERE payment_intent_id = $1 AND status = 'pending' AND ($3::text IS NULL OR provider_refund_id IS NULL OR provider_refund_id = $3)`,
      [intent.id, ev.status === 'processed' ? 'processed' : ev.status === 'failed' ? 'failed' : 'pending', ev.data?.providerRefundId || null]);
      await mark('applied');
      return 'applied';
    }
    await mark('ignored');
    return 'ignored';
  } catch (e) {
    await mark('error', String(e.message).slice(0, 500));
    throw e;
  }
}

/** Move an intent to its final state and run the purpose's handler once. */
async function settle(intent, status, data) {
  if (status === 'succeeded') {
    // Amount check: never mark an order paid for less than it costs.
    if (data.amount != null && round2(data.amount) + 0.01 < round2(intent.amount)) {
      await pool.query(`UPDATE payment_intents SET status = 'failed', metadata = metadata || $2, updated_at = NOW() WHERE id = $1`,
        [intent.id, JSON.stringify({ amount_mismatch: data.amount })]);
      return false;
    }
    const upd = await pool.query(`
      UPDATE payment_intents SET status = 'succeeded', paid_at = COALESCE($2, NOW()), gateway_fee = $3,
        authorization_code_encrypted = COALESCE($4, authorization_code_encrypted), updated_at = NOW()
      WHERE id = $1 AND status IN ('initiated', 'pending', 'failed') RETURNING *`,
    [intent.id, data.paidAt || null, data.gatewayFee ?? null,
      data.authorization ? require('./secrets').seal(data.authorization) : null]);
    if (!upd.rows[0]) return false; // already settled
    await handlers[intent.purpose]?.succeeded?.(upd.rows[0], data);
    return true;
  }
  if (status === 'failed') {
    const upd = await pool.query(`
      UPDATE payment_intents SET status = 'failed', updated_at = NOW()
      WHERE id = $1 AND status IN ('initiated', 'pending') RETURNING *`, [intent.id]);
    if (!upd.rows[0]) return false;
    await handlers[intent.purpose]?.failed?.(upd.rows[0], data);
    return true;
  }
  return false;
}

/** Ask the gateway for the current state (return page, reconciliation). */
async function confirm(reference) {
  const intent = await loadIntent(reference);
  if (!intent) return null;
  if (['succeeded', 'refunded', 'partially_refunded', 'cancelled'].includes(intent.status)) return intent;
  let result;
  if (intent.provider === 'paystack') result = await paystack.verify(reference);
  else {
    const account = intent.merchant_account_id
      ? (await pool.query('SELECT * FROM merchant_payment_accounts WHERE id = $1', [intent.merchant_account_id])).rows[0] : null;
    result = await zapper.verify(reference, { merchantAccount: account, providerReference: intent.provider_reference });
  }
  if (result.status !== 'pending') {
    await applyEvent(intent.provider, {
      key: `verify:${reference}:${result.status}`, type: 'payment', reference, status: result.status, data: result
    }, { source: 'verify', result });
  }
  return loadIntent(reference);
}

// ------------------------------------------------------------------ refunds

/**
 * Refund all or part of a payment. Paystack refunds are sent to Paystack; Zapper and
 * cash refunds are made by the restaurant and recorded here as 'manual'.
 */
async function refund(intentId, { amount = null, reason = 'Refund', actorId = null } = {}) {
  const { rows } = await pool.query('SELECT * FROM payment_intents WHERE id = $1', [intentId]);
  const intent = rows[0];
  if (!intent) throw Object.assign(new Error('Payment not found'), { status: 404 });
  if (!['succeeded', 'partially_refunded'].includes(intent.status)) throw Object.assign(new Error('Only completed payments can be refunded'), { status: 409 });
  // NUMERIC columns arrive as strings: convert before any arithmetic.
  const paid = parseFloat(intent.amount);
  const alreadyRefunded = parseFloat(intent.amount_refunded || 0);
  const refundable = round2(paid - alreadyRefunded);
  const value = amount == null ? refundable : round2(amount);
  if (!(value > 0) || value > refundable) throw Object.assign(new Error(`You can refund up to R${refundable.toFixed(2)}`), { status: 400 });

  let status = 'manual';
  let providerRefundId = null;
  if (intent.provider === 'paystack') {
    const r = await paystack.refund({ reference: intent.reference, amount: value, note: reason });
    status = r.status;
    providerRefundId = r.providerRefundId;
  }
  const ins = await pool.query(`
    INSERT INTO payment_refunds (payment_intent_id, amount, reason, status, provider_refund_id, requested_by)
    VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`, [intent.id, value, reason, status, providerRefundId, actorId]);
  const refunded = round2(alreadyRefunded + value);
  const upd = await pool.query(`
    UPDATE payment_intents SET amount_refunded = $2, status = $3, updated_at = NOW() WHERE id = $1 RETURNING *`,
  [intent.id, refunded, refunded >= paid ? 'refunded' : 'partially_refunded']);
  await handlers[intent.purpose]?.refunded?.(upd.rows[0], { refund: ins.rows[0], share: value / paid });
  return ins.rows[0];
}

/** Where to send the payer after the gateway (web page or the app). */
function returnUrlFor(intent) {
  const m = intent?.metadata || {};
  const status = intent?.status === 'succeeded' ? 'success' : intent?.status === 'failed' ? 'failed' : 'pending';
  const q = `reference=${encodeURIComponent(intent?.reference || '')}&status=${status}`;
  if (m.returnTo === 'app') {
    const target = intent?.purpose === 'booking_deposit' ? 'bookings' : 'orders';
    return `itiyum://${target}?${q}`;
  }
  const path = m.webReturnPath || '/payment/callback';
  return `${webBase()}${path}${path.includes('?') ? '&' : '?'}${q}`;
}

module.exports = {
  GATEWAYS, onPurpose, methodsFor, merchantAccounts, start, applyEvent, confirm, refund, loadIntent, returnUrlFor,
  newReference, apiBase, webBase
};
