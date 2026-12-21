/**
 * Paystack adapter (South Africa, ZAR). Amounts passed in are rand; Paystack takes
 * the currency's subunit (cents), so everything is converted here.
 *
 * Marketplace orders: each restaurant has a Paystack subaccount (its own bank account);
 * the transaction is initialised with `subaccount` and a flat `transaction_charge`
 * (Itiyum's commission, in cents) so Paystack settles the restaurant's share to the
 * restaurant and only Itiyum's fee to Itiyum. `bearer: 'subaccount'` makes the restaurant
 * bear Paystack's processing fee, as on a direct integration.
 *
 * Config: PAYSTACK_SECRET_KEY (Itiyum's account), PAYSTACK_BASE_URL (tests only).
 */
const crypto = require('crypto');

const cents = (rand) => Math.round(Number(rand) * 100);
const rand = (c) => Math.round(Number(c || 0)) / 100;

function base() { return (process.env.PAYSTACK_BASE_URL || 'https://api.paystack.co').replace(/\/+$/, ''); }
function isConfigured() { return Boolean(process.env.PAYSTACK_SECRET_KEY); }

async function call(method, path, body) {
  if (!isConfigured()) throw Object.assign(new Error('Paystack is not configured'), { status: 503 });
  let res;
  try {
    res = await fetch(base() + path, {
      method,
      headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000)
    });
  } catch (e) {
    throw Object.assign(new Error('Could not reach Paystack'), { status: 502, cause: e });
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.status === false) {
    throw Object.assign(new Error(json.message || `Paystack error ${res.status}`), { status: res.status >= 500 ? 502 : 400, provider: json });
  }
  return json.data;
}

/** South African banks that Paystack can settle to / verify. */
async function listBanks() {
  const data = await call('GET', '/bank?country=south%20africa&currency=ZAR&perPage=100');
  return (data || []).filter((b) => b.active !== false).map((b) => ({ code: b.code, name: b.name, slug: b.slug }));
}

/**
 * Verify that a South African account belongs to the named holder (POST /bank/validate).
 * documentType: identityNumber | passportNumber | businessRegistrationNumber.
 */
async function validateAccount({ bankCode, accountNumber, accountName, accountType, documentType, documentNumber }) {
  const data = await call('POST', '/bank/validate', {
    bank_code: bankCode, country_code: 'ZA', account_number: accountNumber, account_name: accountName,
    account_type: accountType, document_type: documentType, document_number: documentNumber
  });
  return {
    verified: data?.verified === true,
    message: data?.verificationMessage || null,
    accountOpen: data?.accountOpen ?? null,
    holderMatch: data?.accountHolderMatch ?? null,
    acceptsCredits: data?.accountAcceptsCredits ?? null
  };
}

/** Create the restaurant's subaccount. percentage_charge 0: Itiyum's fee is set per transaction. */
async function createSubaccount({ businessName, bankCode, accountNumber, email, phone, contactName }) {
  const data = await call('POST', '/subaccount', {
    business_name: businessName.slice(0, 100), settlement_bank: bankCode, account_number: accountNumber,
    percentage_charge: 0, primary_contact_email: email, primary_contact_name: contactName, primary_contact_phone: phone
  });
  return { subaccountCode: data.subaccount_code, accountName: data.account_name || null, bankName: data.settlement_bank || null };
}

async function updateSubaccount(code, { bankCode, accountNumber, businessName }) {
  const body = {};
  if (bankCode) body.settlement_bank = bankCode;
  if (accountNumber) body.account_number = accountNumber;
  if (businessName) body.business_name = businessName.slice(0, 100);
  const data = await call('PUT', `/subaccount/${encodeURIComponent(code)}`, body);
  return { subaccountCode: data.subaccount_code || code };
}

/**
 * Start a hosted checkout. split: { subaccount, platformFee (rand) } for marketplace payments.
 * Returns { checkoutUrl, providerReference }.
 */
async function createCheckout({ reference, amount, email, callbackUrl, metadata, split, channels }) {
  const body = {
    email, amount: cents(amount), currency: 'ZAR', reference, callback_url: callbackUrl,
    metadata: { ...metadata, reference }
  };
  if (channels) body.channels = channels;
  if (split?.subaccount) {
    body.subaccount = split.subaccount;
    body.transaction_charge = cents(split.platformFee || 0);
    body.bearer = 'subaccount';
  }
  const data = await call('POST', '/transaction/initialize', body);
  return { checkoutUrl: data.authorization_url, providerReference: data.reference || reference, accessCode: data.access_code };
}

/** Normalised transaction status. */
async function verify(reference) {
  const d = await call('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
  return normalise(d);
}

function normalise(d) {
  const status = d.status === 'success' ? 'succeeded' : ['failed', 'abandoned', 'reversed'].includes(d.status) ? 'failed' : 'pending';
  return {
    status,
    reference: d.reference,
    amount: rand(d.amount),
    currency: d.currency,
    paidAt: d.paid_at || d.paidAt || null,
    gatewayFee: d.fees != null ? rand(d.fees) : null,
    channel: d.channel || null,
    authorization: d.authorization && d.authorization.reusable ? {
      code: d.authorization.authorization_code, brand: d.authorization.brand || d.authorization.card_type,
      last4: d.authorization.last4, expMonth: d.authorization.exp_month, expYear: d.authorization.exp_year,
      reusable: true
    } : null,
    customerEmail: d.customer?.email || null,
    metadata: d.metadata || {}
  };
}

/** Charge a saved card (monthly invoices). */
async function chargeAuthorization({ authorizationCode, email, amount, reference, metadata }) {
  const d = await call('POST', '/transaction/charge_authorization', {
    authorization_code: authorizationCode, email, amount: cents(amount), currency: 'ZAR', reference, metadata
  });
  return normalise(d);
}

async function refund({ reference, amount, note }) {
  const d = await call('POST', '/refund', { transaction: reference, amount: amount != null ? cents(amount) : undefined, currency: 'ZAR', merchant_note: note?.slice(0, 200) });
  return { providerRefundId: d?.id != null ? String(d.id) : null, status: d?.status === 'processed' ? 'processed' : 'pending' };
}

/** Webhook: HMAC-SHA512 of the raw body with the secret key, in x-paystack-signature. */
function verifySignature(rawBody, signature) {
  if (!isConfigured() || !signature || !rawBody) return false;
  const expected = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(rawBody).digest('hex');
  const a = Buffer.from(expected); const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Webhook body → normalised events [{ key, type, reference, status, data }]. */
function parseWebhook(body) {
  const event = body?.event || '';
  const d = body?.data || {};
  if (event === 'charge.success') {
    return [{ key: `charge.success:${d.id || d.reference}`, type: 'payment', reference: d.reference, status: 'succeeded', data: normalise({ ...d, status: 'success' }) }];
  }
  if (event === 'charge.failed') {
    return [{ key: `charge.failed:${d.id || d.reference}`, type: 'payment', reference: d.reference, status: 'failed', data: normalise({ ...d, status: 'failed' }) }];
  }
  if (event.startsWith('refund.')) {
    const ref = d.transaction_reference || d.transaction?.reference || d.reference;
    const status = event === 'refund.processed' ? 'processed' : event === 'refund.failed' ? 'failed' : 'pending';
    return [{ key: `${event}:${d.id || ref}`, type: 'refund', reference: ref, status, data: { providerRefundId: d.id != null ? String(d.id) : null, amount: rand(d.amount) } }];
  }
  return [{ key: `${event}:${d.id || d.reference || Date.now()}`, type: 'other', reference: d.reference || null, status: null, data: {} }];
}

module.exports = {
  id: 'paystack', label: 'Card, EFT and more (Paystack)', supportsSplit: true, supportsRefund: true, supportsSavedCards: true,
  isConfigured, listBanks, validateAccount, createSubaccount, updateSubaccount, createCheckout, verify,
  chargeAuthorization, refund, verifySignature, parseWebhook, cents, rand
};
