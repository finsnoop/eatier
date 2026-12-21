/**
 * A restaurant's payments and money with Itiyum (mounted at /api/business-owner/payments).
 * Works on the owner's active venue (X-Business-Id).
 *
 *   GET    /                      accounts, methods diners see, verification, balance, commission terms
 *   GET    /banks                 South African banks (Paystack)
 *   POST   /paystack              connect Paystack: verify the bank account, create the subaccount
 *   POST   /zapper                connect the restaurant's own Zapper account (admin reviews it)
 *   DELETE /:provider             disconnect
 *   PUT    /verification          business details for onboarding (FICA) and terms acceptance
 *   GET    /commissions           commission per order (paged)
 */
const express = require('express');
const pool = require('../config/database');
const { authenticateToken, requireBusinessOwner } = require('../middleware/auth');
const { activeBusinessOrder } = require('../utils/activeBusiness');
const paystack = require('../services/payments/gateways/paystack');
const orchestrator = require('../services/payments/orchestrator');
const ledger = require('../services/finance/ledger');
const { getBusinessCommission } = require('../services/subscriptionService');
const { seal } = require('../services/payments/secrets');

const router = express.Router();
router.use(authenticateToken, requireBusinessOwner);

const TERMS_VERSION = '2026-12';
const ENTITY_TYPES = ['sole_proprietor', 'company', 'partnership', 'npo', 'other'];

async function activeBusiness(req) {
  const { rows } = await pool.query(
    `SELECT id, business_name, email, phone, settlement_strategy, orders_restricted_at, orders_restricted_reason
     FROM businesses WHERE owner_id = $1 ${activeBusinessOrder(req)} LIMIT 1`, [req.user.userId]);
  return rows[0] || null;
}

function wrap(handler) {
  return async (req, res) => {
    try {
      const business = await activeBusiness(req);
      if (!business) return res.status(404).json({ error: 'Create your business profile first', code: 'BUSINESS_PROFILE_MISSING' });
      await handler(req, res, business);
    } catch (e) {
      if (e.status && e.status < 500) return res.status(e.status).json({ error: e.message });
      console.error('Merchant payments error', req.method, req.path, e.message);
      res.status(e.status || 500).json({ error: e.status === 502 ? e.message : 'Request failed' });
    }
  };
}

const publicAccount = (a) => ({
  provider: a.provider, status: a.status, statusReason: a.status_reason, bankName: a.bank_name,
  accountLast4: a.account_last4, accountName: a.account_name, merchantId: a.external_merchant_id,
  connected: a.status === 'active', updatedAt: a.updated_at
});

router.get('/', wrap(async (req, res, business) => {
  const [accounts, verification, methods, terms, balance] = await Promise.all([
    pool.query('SELECT * FROM merchant_payment_accounts WHERE business_id = $1 ORDER BY provider', [business.id]),
    pool.query('SELECT * FROM merchant_verifications WHERE business_id = $1', [business.id]),
    orchestrator.methodsFor(business.id),
    getBusinessCommission(business.id),
    ledger.merchantBalance(business.id)
  ]);
  const v = verification.rows[0] || null;
  res.json({
    business: { id: business.id, name: business.business_name },
    accounts: accounts.rows.map(publicAccount),
    dinerPaymentMethods: methods.map(({ id, label }) => ({ id, label })),
    paystackAvailable: paystack.isConfigured(),
    commission: { rate: terms?.rate || 0, source: terms?.source || 'plan', plan: terms?.plan_name || null },
    settlementStrategy: business.settlement_strategy,
    balanceOwed: balance,
    ordersRestricted: business.orders_restricted_at ? { since: business.orders_restricted_at, reason: business.orders_restricted_reason } : null,
    verification: v ? {
      status: v.status, legalName: v.legal_name, tradingName: v.trading_name, entityType: v.entity_type,
      registrationNumber: v.registration_number, vatNumber: v.vat_number, contactPhone: v.contact_phone,
      physicalAddress: v.physical_address, termsAccepted: Boolean(v.terms_accepted_at), termsVersion: v.terms_version
    } : { status: 'not_started', termsAccepted: false },
    termsVersion: TERMS_VERSION
  });
}));

router.get('/banks', wrap(async (req, res) => {
  if (!paystack.isConfigured()) return res.status(503).json({ error: 'Card payments are not available yet' });
  res.set('Cache-Control', 'private, max-age=3600');
  res.json({ banks: await paystack.listBanks() });
}));

router.post('/paystack', wrap(async (req, res, business) => {
  if (!paystack.isConfigured()) return res.status(503).json({ error: 'Card payments are not available yet' });
  const b = req.body || {};
  const bankCode = String(b.bankCode || '').trim();
  const accountNumber = String(b.accountNumber || '').replace(/\s+/g, '');
  const accountName = String(b.accountName || '').trim().slice(0, 160);
  const accountType = b.accountType === 'personal' ? 'personal' : 'business';
  const documentType = ['identityNumber', 'passportNumber', 'businessRegistrationNumber'].includes(b.documentType) ? b.documentType : null;
  const documentNumber = String(b.documentNumber || '').trim().slice(0, 40);
  if (!bankCode || !/^\d{6,16}$/.test(accountNumber) || accountName.length < 2) {
    return res.status(400).json({ error: 'Choose your bank and enter the account number and account holder name.' });
  }
  if (!documentType || !documentNumber) {
    return res.status(400).json({ error: 'Enter the ID, passport or company registration number of the account holder.' });
  }
  const v = await pool.query('SELECT terms_accepted_at FROM merchant_verifications WHERE business_id = $1', [business.id]);
  if (!v.rows[0]?.terms_accepted_at) return res.status(409).json({ error: 'Accept the merchant terms first.', code: 'TERMS_REQUIRED' });

  // 1) The account must belong to the named holder.
  let check;
  try {
    check = await paystack.validateAccount({ bankCode, accountNumber, accountName, accountType, documentType, documentNumber });
  } catch (e) {
    check = { verified: false, message: e.message };
  }
  if (check.verified === false && check.holderMatch === false) {
    return res.status(400).json({ error: 'The bank says this account does not belong to the name and ID you entered.', code: 'ACCOUNT_MISMATCH' });
  }

  // 2) The restaurant's subaccount (new, or updated with the new bank details).
  const existing = await pool.query(`SELECT * FROM merchant_payment_accounts WHERE business_id = $1 AND provider = 'paystack'`, [business.id]);
  const owner = await pool.query('SELECT email, phone, first_name, last_name FROM users WHERE id = $1', [req.user.userId]);
  let sub;
  if (existing.rows[0]?.subaccount_code) {
    sub = await paystack.updateSubaccount(existing.rows[0].subaccount_code, { bankCode, accountNumber, businessName: business.business_name });
  } else {
    sub = await paystack.createSubaccount({
      businessName: business.business_name, bankCode, accountNumber,
      email: business.email || owner.rows[0]?.email, phone: business.phone || owner.rows[0]?.phone,
      contactName: `${owner.rows[0]?.first_name || ''} ${owner.rows[0]?.last_name || ''}`.trim()
    });
  }
  const banks = await paystack.listBanks().catch(() => []);
  // Verified accounts go live at once; ones the bank could not confirm wait for an admin check.
  const status = check.verified ? 'active' : 'pending';
  const { rows } = await pool.query(`
    INSERT INTO merchant_payment_accounts (business_id, provider, status, subaccount_code, bank_code, bank_name, account_last4,
      account_name, account_type, verification, status_reason, created_by, updated_at)
    VALUES ($1, 'paystack', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())
    ON CONFLICT (business_id, provider) DO UPDATE SET status = EXCLUDED.status, subaccount_code = EXCLUDED.subaccount_code,
      bank_code = EXCLUDED.bank_code, bank_name = EXCLUDED.bank_name, account_last4 = EXCLUDED.account_last4,
      account_name = EXCLUDED.account_name, account_type = EXCLUDED.account_type, verification = EXCLUDED.verification,
      status_reason = EXCLUDED.status_reason, updated_at = NOW()
    RETURNING *`,
  [business.id, status, sub.subaccountCode, bankCode, banks.find((x) => x.code === bankCode)?.name || null,
    accountNumber.slice(-4), accountName, accountType,
    JSON.stringify({ verified: check.verified, message: check.message || null, documentType, checkedAt: new Date().toISOString() }),
    check.verified ? null : 'Waiting for an Itiyum check because the bank could not confirm the account automatically.',
    req.user.userId]);
  res.status(201).json({ account: publicAccount(rows[0]) });
}));

router.post('/zapper', wrap(async (req, res, business) => {
  const b = req.body || {};
  const merchantId = String(b.merchantId || '').trim();
  const siteId = String(b.siteId || '').trim();
  const apiKey = String(b.apiKey || '').trim();
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(merchantId) || !/^[A-Za-z0-9_-]{1,40}$/.test(siteId) || apiKey.length < 8 || apiKey.length > 200) {
    return res.status(400).json({ error: 'Enter your Zapper merchant ID, site ID and site API key (from the Zapper merchant portal).' });
  }
  const v = await pool.query('SELECT terms_accepted_at FROM merchant_verifications WHERE business_id = $1', [business.id]);
  if (!v.rows[0]?.terms_accepted_at) return res.status(409).json({ error: 'Accept the merchant terms first.', code: 'TERMS_REQUIRED' });
  const { rows } = await pool.query(`
    INSERT INTO merchant_payment_accounts (business_id, provider, status, credentials_encrypted, external_merchant_id, status_reason, created_by, updated_at)
    VALUES ($1, 'zapper', 'pending', $2, $3, 'Waiting for an Itiyum check of your Zapper details.', $4, NOW())
    ON CONFLICT (business_id, provider) DO UPDATE SET status = 'pending', credentials_encrypted = EXCLUDED.credentials_encrypted,
      external_merchant_id = EXCLUDED.external_merchant_id, status_reason = EXCLUDED.status_reason, updated_at = NOW()
    RETURNING *`, [business.id, seal({ merchantId, siteId, apiKey }), merchantId, req.user.userId]);
  res.status(201).json({ account: publicAccount(rows[0]) });
}));

router.delete('/:provider', wrap(async (req, res, business) => {
  if (!['paystack', 'zapper'].includes(req.params.provider)) return res.status(404).json({ error: 'Unknown provider' });
  await pool.query(`UPDATE merchant_payment_accounts SET status = 'disabled', status_reason = 'Disconnected by the restaurant', updated_at = NOW()
    WHERE business_id = $1 AND provider = $2`, [business.id, req.params.provider]);
  res.json({ disconnected: true });
}));

router.put('/verification', wrap(async (req, res, business) => {
  const b = req.body || {};
  const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : null) || null;
  const entityType = ENTITY_TYPES.includes(b.entityType) ? b.entityType : null;
  const legalName = str(b.legalName, 200);
  if (!legalName || !entityType) return res.status(400).json({ error: 'Enter the legal name and business type.' });
  if (entityType === 'company' && !str(b.registrationNumber, 60)) return res.status(400).json({ error: 'Enter the CIPC registration number.' });
  const idNumber = str(b.ownerIdNumber, 20);
  const acceptTerms = b.acceptTerms === true;
  const { rows } = await pool.query(`
    INSERT INTO merchant_verifications (business_id, legal_name, trading_name, entity_type, registration_number, vat_number,
      owner_id_number_last4, contact_phone, physical_address, status, terms_version, terms_accepted_at, terms_accepted_by, updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'submitted',
      CASE WHEN $10 THEN $11 ELSE NULL END, CASE WHEN $10 THEN NOW() ELSE NULL END, CASE WHEN $10 THEN $12::uuid ELSE NULL END, NOW())
    ON CONFLICT (business_id) DO UPDATE SET legal_name = EXCLUDED.legal_name, trading_name = EXCLUDED.trading_name,
      entity_type = EXCLUDED.entity_type, registration_number = EXCLUDED.registration_number, vat_number = EXCLUDED.vat_number,
      owner_id_number_last4 = COALESCE(EXCLUDED.owner_id_number_last4, merchant_verifications.owner_id_number_last4),
      contact_phone = EXCLUDED.contact_phone, physical_address = EXCLUDED.physical_address,
      status = CASE WHEN merchant_verifications.status = 'verified' THEN 'verified' ELSE 'submitted' END,
      terms_version = COALESCE(EXCLUDED.terms_version, merchant_verifications.terms_version),
      terms_accepted_at = COALESCE(EXCLUDED.terms_accepted_at, merchant_verifications.terms_accepted_at),
      terms_accepted_by = COALESCE(EXCLUDED.terms_accepted_by, merchant_verifications.terms_accepted_by),
      updated_at = NOW()
    RETURNING status, terms_accepted_at`,
  [business.id, legalName, str(b.tradingName, 200), entityType, str(b.registrationNumber, 60), str(b.vatNumber, 30),
    idNumber ? idNumber.slice(-4) : null, str(b.contactPhone, 40), str(b.physicalAddress, 500),
    acceptTerms, TERMS_VERSION, req.user.userId]);
  res.json({ status: rows[0].status, termsAccepted: Boolean(rows[0].terms_accepted_at) });
}));

router.get('/commissions', wrap(async (req, res, business) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const { rows } = await pool.query(`
    SELECT id, order_number, status, payment_method, payment_provider, payment_status, subtotal, discount_amount,
      total_amount, commission_rate, commission_base, commission_amount, commission_mode, commission_status, created_at
    FROM orders WHERE business_id = $1 AND commission_status IS NOT NULL
    ORDER BY created_at DESC LIMIT $2 OFFSET $3`, [business.id, limit, offset]);
  res.json({ commissions: rows });
}));

module.exports = router;
