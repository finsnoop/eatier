/**
 * Admin finance control plane (mounted at /api/admin/finance, Itiyum admins only).
 * Management proposal slides 9, 19–21: merchant onboarding and risk, settlement terms,
 * payments and refunds, verified events, reconciliation, ledger and revenue reporting.
 */
const express = require('express');
const pool = require('../config/database');
const { authenticateToken, requireAdmin } = require('../middleware/auth');
const orchestrator = require('../services/payments/orchestrator');
const ledger = require('../services/finance/ledger');
const financeSettings = require('../services/finance/settings');
const { getBusinessCommission, clearEntitlementCache } = require('../services/subscriptionService');
require('../services/payments/purposes');

const router = express.Router();
router.use(authenticateToken, requireAdmin);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STRATEGIES = ['AUTO', 'GATEWAY_SPLIT', 'DEFERRED_COMMISSION', 'MERCHANT_DIRECT', 'SUBSCRIPTION_ONLY'];

const h = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) {
    if (e.status && e.status < 500) return res.status(e.status).json({ error: e.message });
    console.error('Admin finance error', req.method, req.path, e.message);
    res.status(500).json({ error: 'Request failed' });
  }
};
const monthStart = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));

// ------------------------------------------------------------------ overview
router.get('/overview', h(async (req, res) => {
  const now = new Date();
  const thisMonth = monthStart(now);
  const lastMonth = monthStart(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)));
  const [cur, prev, receivables, gmv, pending, exceptions] = await Promise.all([
    ledger.revenueByStream(thisMonth, new Date(Date.now() + 1000)),
    ledger.revenueByStream(lastMonth, thisMonth),
    pool.query(`
      SELECT COALESCE(SUM(le.debit - le.credit), 0) AS owed
      FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.account_id WHERE la.code LIKE 'receivable:%'`),
    pool.query(`
      SELECT COALESCE(SUM(total_amount), 0) AS gmv, COUNT(*)::int AS orders,
             COALESCE(SUM(commission_amount) FILTER (WHERE commission_status IN ('collected', 'accrued')), 0) AS commission
      FROM orders WHERE created_at >= $1 AND status IN ('completed', 'delivered')`, [thisMonth]),
    pool.query(`SELECT status, COUNT(*)::int AS n FROM merchant_payment_accounts GROUP BY status`),
    pool.query(`SELECT COUNT(*)::int AS n FROM payment_events WHERE outcome = 'error'`)
  ]);
  res.json({
    revenueThisMonth: cur, revenueLastMonth: prev,
    receivablesOutstanding: ledger.round2(parseFloat(receivables.rows[0].owed)),
    ordersThisMonth: { completed: gmv.rows[0].orders, gmv: parseFloat(gmv.rows[0].gmv), commission: parseFloat(gmv.rows[0].commission) },
    merchantAccounts: Object.fromEntries(pending.rows.map((r) => [r.status, r.n])),
    eventErrors: exceptions.rows[0].n
  });
}));

// ------------------------------------------------------------------ merchant accounts and terms
router.get('/merchant-accounts', h(async (req, res) => {
  const status = ['pending', 'active', 'rejected', 'disabled'].includes(req.query.status) ? req.query.status : null;
  const { rows } = await pool.query(`
    SELECT a.id, a.business_id, a.provider, a.status, a.status_reason, a.bank_name, a.account_last4, a.account_name,
           a.external_merchant_id, a.verification, a.created_at, a.updated_at, b.business_name,
           v.status AS verification_status, v.legal_name, v.registration_number
    FROM merchant_payment_accounts a
    JOIN businesses b ON b.id = a.business_id
    LEFT JOIN merchant_verifications v ON v.business_id = a.business_id
    WHERE ($1::text IS NULL OR a.status = $1)
    ORDER BY (a.status = 'pending') DESC, a.updated_at DESC LIMIT 200`, [status]);
  res.json({ accounts: rows });
}));

router.post('/merchant-accounts/:id/:decision', h(async (req, res) => {
  if (!UUID_RE.test(req.params.id) || !['approve', 'reject', 'disable'].includes(req.params.decision)) return res.status(404).json({ error: 'Not found' });
  const status = { approve: 'active', reject: 'rejected', disable: 'disabled' }[req.params.decision];
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 300) : null;
  if (status !== 'active' && !reason) return res.status(400).json({ error: 'Give a reason the restaurant will see.' });
  const { rows } = await pool.query(`
    UPDATE merchant_payment_accounts SET status = $2, status_reason = $3, reviewed_by = $4, reviewed_at = NOW(), updated_at = NOW()
    WHERE id = $1 RETURNING id, business_id, provider, status`, [req.params.id, status, reason, req.user.userId]);
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });
  res.json({ account: rows[0] });
}));

router.get('/merchants/:businessId', h(async (req, res) => {
  if (!UUID_RE.test(req.params.businessId)) return res.status(400).json({ error: 'Invalid business' });
  const b = (await pool.query(`
    SELECT id, business_name, owner_id, settlement_strategy, commission_rate_override, commission_notes, credit_limit,
           orders_restricted_at, orders_restricted_reason FROM businesses WHERE id = $1`, [req.params.businessId])).rows[0];
  if (!b) return res.status(404).json({ error: 'Not found' });
  const [terms, balance, verification, accounts, methods] = await Promise.all([
    getBusinessCommission(b.id), ledger.merchantBalance(b.id),
    pool.query('SELECT * FROM merchant_verifications WHERE business_id = $1', [b.id]),
    pool.query('SELECT id, provider, status, status_reason, bank_name, account_last4 FROM merchant_payment_accounts WHERE business_id = $1', [b.id]),
    orchestrator.methodsFor(b.id)
  ]);
  res.json({
    business: b, commission: { rate: terms?.rate, source: terms?.source, plan: terms?.plan_name },
    balanceOwed: balance, verification: verification.rows[0] || null, accounts: accounts.rows,
    dinerPaymentMethods: methods.map((m) => m.id)
  });
}));

router.patch('/merchants/:businessId', h(async (req, res) => {
  if (!UUID_RE.test(req.params.businessId)) return res.status(400).json({ error: 'Invalid business' });
  const b = req.body || {};
  const sets = []; const vals = [req.params.businessId];
  const add = (sql, v) => { vals.push(v); sets.push(sql.replace('?', `$${vals.length}`)); };
  if ('commissionRateOverride' in b) {
    const v = b.commissionRateOverride;
    if (v !== null && !(Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 50)) return res.status(400).json({ error: 'Commission must be between 0 and 50%' });
    add('commission_rate_override = ?', v === null ? null : Number(v));
  }
  if ('commissionNotes' in b) add('commission_notes = ?', typeof b.commissionNotes === 'string' ? b.commissionNotes.slice(0, 500) : null);
  if ('settlementStrategy' in b) {
    if (!STRATEGIES.includes(b.settlementStrategy)) return res.status(400).json({ error: `Settlement strategy must be one of ${STRATEGIES.join(', ')}` });
    add('settlement_strategy = ?', b.settlementStrategy);
  }
  if ('creditLimit' in b) {
    if (b.creditLimit !== null && !(Number(b.creditLimit) >= 0)) return res.status(400).json({ error: 'Invalid credit limit' });
    add('credit_limit = ?', b.creditLimit === null ? null : Number(b.creditLimit));
  }
  if ('restricted' in b) {
    if (b.restricted) {
      add('orders_restricted_at = COALESCE(orders_restricted_at, NOW()), orders_restricted_reason = ?',
        typeof b.restrictionReason === 'string' && b.restrictionReason ? b.restrictionReason.slice(0, 300) : 'Restricted by Itiyum');
    } else sets.push('orders_restricted_at = NULL, orders_restricted_reason = NULL');
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change' });
  const { rows } = await pool.query(`UPDATE businesses SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1
    RETURNING id, owner_id, settlement_strategy, commission_rate_override, credit_limit, orders_restricted_at`, vals);
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });
  clearEntitlementCache(rows[0].owner_id);
  res.json({ business: rows[0] });
}));

router.patch('/verifications/:businessId', h(async (req, res) => {
  if (!UUID_RE.test(req.params.businessId)) return res.status(400).json({ error: 'Invalid business' });
  const status = ['submitted', 'verified', 'rejected'].includes(req.body?.status) ? req.body.status : null;
  const risk = ['low', 'normal', 'high'].includes(req.body?.riskLevel) ? req.body.riskLevel : null;
  const { rows } = await pool.query(`
    UPDATE merchant_verifications SET status = COALESCE($2, status), risk_level = COALESCE($3, risk_level),
      notes = COALESCE($4, notes), reviewed_by = $5, reviewed_at = NOW(), updated_at = NOW()
    WHERE business_id = $1 RETURNING business_id, status, risk_level`,
  [req.params.businessId, status, risk, typeof req.body?.notes === 'string' ? req.body.notes.slice(0, 1000) : null, req.user.userId]);
  if (!rows[0]) return res.status(404).json({ error: 'The restaurant has not submitted its details yet' });
  res.json({ verification: rows[0] });
}));

// ------------------------------------------------------------------ settings
router.get('/settings', h(async (req, res) => res.json({ settings: await financeSettings.getAll() })));
router.put('/settings', h(async (req, res) => res.json({ settings: await financeSettings.setMany(req.body || {}, req.user.userId) })));

// ------------------------------------------------------------------ payments, refunds, events
router.get('/payments', h(async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : null;
  const purpose = typeof req.query.purpose === 'string' ? req.query.purpose : null;
  const businessId = UUID_RE.test(String(req.query.businessId || '')) ? req.query.businessId : null;
  const { rows } = await pool.query(`
    SELECT p.id, p.reference, p.purpose, p.purpose_id, p.provider, p.amount, p.platform_fee, p.settlement_mode, p.status,
           p.amount_refunded, p.gateway_fee, p.customer_email, p.created_at, p.paid_at, b.business_name
    FROM payment_intents p LEFT JOIN businesses b ON b.id = p.business_id
    WHERE ($1::text IS NULL OR p.status = $1) AND ($2::text IS NULL OR p.purpose = $2) AND ($3::uuid IS NULL OR p.business_id = $3)
    ORDER BY p.created_at DESC LIMIT 200`, [status, purpose, businessId]);
  res.json({ payments: rows });
}));

router.post('/payments/:id/refund', h(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
  const amount = req.body?.amount == null ? null : Number(req.body.amount);
  const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.slice(0, 300) : null;
  if (!reason) return res.status(400).json({ error: 'Give a reason for the refund' });
  const refund = await orchestrator.refund(req.params.id, { amount, reason, actorId: req.user.userId });
  res.status(201).json({ refund });
}));

router.get('/events', h(async (req, res) => {
  const outcome = typeof req.query.outcome === 'string' ? req.query.outcome : null;
  const { rows } = await pool.query(`
    SELECT id, provider, event_type, reference, outcome, error, received_at FROM payment_events
    WHERE ($1::text IS NULL OR outcome = $1) ORDER BY received_at DESC LIMIT 200`, [outcome]);
  res.json({ events: rows });
}));

// ------------------------------------------------------------------ reconciliation
router.get('/reconciliation', h(async (req, res) => {
  const [stale, paidWithoutOrder, onlineUnpaid, completedUnbooked] = await Promise.all([
    pool.query(`SELECT reference, purpose, provider, amount, created_at FROM payment_intents
      WHERE status = 'pending' AND created_at < NOW() - INTERVAL '1 hour' ORDER BY created_at LIMIT 200`),
    pool.query(`SELECT p.reference, p.purpose_id AS order_id, p.amount FROM payment_intents p JOIN orders o ON o.id = p.purpose_id
      WHERE p.purpose = 'order' AND p.status = 'succeeded' AND o.payment_status IS DISTINCT FROM 'paid'
        AND o.payment_status NOT IN ('refunded', 'partially_refunded') LIMIT 200`),
    pool.query(`SELECT id, order_number, payment_provider, total_amount, created_at FROM orders
      WHERE payment_provider IN ('paystack', 'zapper') AND payment_status <> 'paid' AND status IN ('completed', 'delivered') LIMIT 200`),
    pool.query(`SELECT id, order_number, commission_amount, commission_mode FROM orders
      WHERE status IN ('completed', 'delivered') AND commission_status = 'pending' AND commission_amount > 0 LIMIT 200`)
  ]);
  res.json({
    stalePendingPayments: stale.rows,
    paidButOrderNotMarked: paidWithoutOrder.rows,
    completedOnlineOrdersWithoutPayment: onlineUnpaid.rows,
    completedOrdersWithoutCommission: completedUnbooked.rows
  });
}));

/** Re-check stale payments with the gateways and book missing commissions. */
router.post('/reconciliation/run', h(async (req, res) => {
  const { reconcile } = require('../services/finance/reconciliation');
  res.json(await reconcile());
}));

// ------------------------------------------------------------------ invoices and credit control
const billing = require('../services/finance/billing');
const KINDS = Object.keys(billing.KIND_LABEL);

router.get('/invoices', h(async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : null;
  const businessId = UUID_RE.test(String(req.query.businessId || '')) ? req.query.businessId : null;
  const { rows } = await pool.query(`
    SELECT i.id, i.invoice_number, i.business_id, b.business_name, i.period_start, i.period_end, i.issue_date, i.due_date,
           i.total, i.amount_paid, i.status, i.reminder_count, i.auto_charge_error
    FROM merchant_invoices i JOIN businesses b ON b.id = i.business_id
    WHERE ($1::text IS NULL OR i.status = $1) AND ($2::uuid IS NULL OR i.business_id = $2)
    ORDER BY i.issue_date DESC, i.invoice_number DESC LIMIT 300`, [status, businessId]);
  res.json({ invoices: rows });
}));

router.get('/invoices/:id', h(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
  const d = await billing.invoiceDetail(req.params.id);
  if (!d) return res.status(404).json({ error: 'Not found' });
  if (req.query.format === 'html') {
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    return res.type('html').send(billing.renderHtml(d));
  }
  res.json({ invoice: d.invoice, lines: d.groups, items: d.items, payments: d.payments });
}));

/** Issue invoices now for last month (force re-runs a period that was already run). */
router.post('/invoices/run', h(async (req, res) => {
  const asOf = req.body?.asOf ? new Date(req.body.asOf) : new Date();
  if (!Number.isFinite(asOf.getTime())) return res.status(400).json({ error: 'Invalid date' });
  res.json(await billing.runMonthly(asOf, { force: req.body?.force === true }));
}));

router.post('/billing/daily', h(async (req, res) => {
  const now = req.body?.asOf ? new Date(req.body.asOf) : new Date();
  res.json(await billing.runDaily(now));
}));

router.post('/invoices/:id/mark-paid', h(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
  const amount = Number(req.body?.amount);
  const reference = typeof req.body?.reference === 'string' ? req.body.reference.trim().slice(0, 100) : '';
  if (!(amount > 0) || !reference) return res.status(400).json({ error: 'Enter the amount received and the bank reference' });
  const r = await billing.recordPayment(req.params.id, { amount, method: 'eft', reference, actorId: req.user.userId, clearing: 'bank' });
  res.json(r);
}));

router.post('/invoices/:id/void', h(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
  const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.slice(0, 300) : null;
  if (!reason) return res.status(400).json({ error: 'Give a reason' });
  res.json(await billing.voidInvoice(req.params.id, reason, req.user.userId));
}));

router.post('/invoices/:id/write-off', h(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
  const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.slice(0, 300) : null;
  if (!reason) return res.status(400).json({ error: 'Give a reason' });
  res.json(await billing.writeOff(req.params.id, reason, req.user.userId));
}));

router.get('/aging', h(async (req, res) => res.json(await billing.aging())));

/** Manual charge or credit (negative) on a merchant's next invoice. */
router.post('/charges', h(async (req, res) => {
  const b = req.body || {};
  if (!UUID_RE.test(String(b.businessId || ''))) return res.status(400).json({ error: 'Choose a merchant' });
  if (!KINDS.includes(b.kind)) return res.status(400).json({ error: `Kind must be one of ${KINDS.join(', ')}` });
  const amount = Number(b.amount);
  const description = typeof b.description === 'string' ? b.description.trim().slice(0, 200) : '';
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 1000000 || !description) {
    return res.status(400).json({ error: 'Enter a non-zero amount and a description' });
  }
  const item = await billing.addCharge({ businessId: b.businessId, kind: b.kind, amount, description,
    sourceType: 'manual', key: `manual:${req.user.userId}:${Date.now()}` });
  res.status(201).json({ item });
}));

// ------------------------------------------------------------------ ledger
router.get('/ledger', h(async (req, res) => {
  const businessId = UUID_RE.test(String(req.query.businessId || '')) ? req.query.businessId : null;
  const { rows } = await pool.query(`
    SELECT lt.id, lt.kind, lt.description, lt.business_id, lt.source_type, lt.source_id, lt.occurred_at,
           json_agg(json_build_object('account', la.code, 'debit', le.debit, 'credit', le.credit) ORDER BY le.id) AS entries
    FROM ledger_transactions lt
    JOIN ledger_entries le ON le.transaction_id = lt.id
    JOIN ledger_accounts la ON la.id = le.account_id
    WHERE ($1::uuid IS NULL OR lt.business_id = $1)
    GROUP BY lt.id ORDER BY lt.occurred_at DESC LIMIT 200`, [businessId]);
  res.json({ transactions: rows });
}));

// ------------------------------------------------------------------ advertising and leads
const ads = require('../services/revenue/advertising');
const leadsService = require('../services/revenue/leads');

router.get('/products', h(async (req, res) => res.json({ products: await ads.products({ all: true }) })));

/** Edit a product's price, slots or availability. */
router.put('/products/:code', h(async (req, res) => {
  const b = req.body || {};
  const num = (v, min, max) => (v === undefined ? undefined : (Number.isFinite(+v) && +v >= min && +v <= max ? +v : NaN));
  const fields = {
    name: typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 120) : undefined,
    description: typeof b.description === 'string' && b.description.trim() ? b.description.trim().slice(0, 500) : undefined,
    price: num(b.price, 0, 100000), included_units: num(b.includedUnits, 0, 1000000), extra_unit_price: num(b.extraUnitPrice, 0, 100000),
    max_concurrent: b.maxConcurrent === null ? null : num(b.maxConcurrent, 1, 1000),
    is_active: typeof b.isActive === 'boolean' ? b.isActive : undefined
  };
  if (Object.values(fields).some((v) => Number.isNaN(v))) return res.status(400).json({ error: 'Check the numbers' });
  const sets = []; const vals = [req.params.code];
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) { vals.push(v); sets.push(`${k} = $${vals.length}`); }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change' });
  const { rows } = await pool.query(`UPDATE ad_products SET ${sets.join(', ')}, updated_at = NOW() WHERE code = $1 RETURNING *`, vals);
  if (!rows[0]) return res.status(404).json({ error: 'Unknown product' });
  res.json({ product: rows[0] });
}));

router.get('/promotions', h(async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : null;
  const { rows } = await pool.query(`
    SELECT p.*, b.business_name, ap.name AS product_name FROM venue_promotions p
    JOIN businesses b ON b.id = p.business_id JOIN ad_products ap ON ap.code = p.product_code
    WHERE ($1::text IS NULL OR p.status = $1) ORDER BY p.created_at DESC LIMIT 300`, [status]);
  res.json({ promotions: rows });
}));

/** Moderation: pause, resume or reject (reject returns the unspent value). */
router.post('/promotions/:id/:action', h(async (req, res) => {
  const action = req.params.action;
  if (!['pause', 'resume', 'reject'].includes(action) || !UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 300) : null;
  const { rows: [p] } = await pool.query('SELECT * FROM venue_promotions WHERE id = $1', [req.params.id]);
  if (!p) return res.status(404).json({ error: 'Not found' });
  if (action === 'reject') {
    const out = await ads.cancel(p.id, p.business_id, req.user.userId);
    await pool.query(`UPDATE venue_promotions SET status = 'rejected', review_note = $2 WHERE id = $1`, [p.id, note || 'Rejected by Itiyum']);
    return res.json({ rejected: true, returned: out.returned });
  }
  const [from, to] = action === 'pause' ? ['active', 'paused'] : ['paused', 'active'];
  const { rows } = await pool.query(`UPDATE venue_promotions SET status = $3, review_note = COALESCE($4, review_note), updated_at = NOW()
    WHERE id = $1 AND status = $2 RETURNING *`, [p.id, from, to, note]);
  if (!rows[0]) return res.status(409).json({ error: `Only ${from} promotions can be changed this way` });
  res.json({ promotion: rows[0] });
}));

router.get('/leads', h(async (req, res) => {
  res.json({ leads: await leadsService.list({ status: typeof req.query.status === 'string' ? req.query.status : null }) });
}));
router.post('/leads/:id/spam', h(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
  res.json(await leadsService.markSpam(req.params.id));
}));

module.exports = router;
