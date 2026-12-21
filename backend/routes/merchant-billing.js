/**
 * A restaurant's Itiyum invoices (mounted at /api/business-owner/billing), for the
 * owner's active venue (X-Business-Id).
 *
 *   GET    /                    balance owed, fees not yet invoiced, invoices, saved card
 *   GET    /invoices/:id        invoice with grouped lines and payments
 *   GET    /invoices/:id/html   printable invoice (save as PDF from the browser)
 *   POST   /invoices/:id/pay    { saveCard, returnTo } → Paystack page
 *   DELETE /card                stop automatic card payments
 */
const express = require('express');
const pool = require('../config/database');
const { authenticateToken, requireBusinessOwner } = require('../middleware/auth');
const { activeBusinessOrder } = require('../utils/activeBusiness');
const billing = require('../services/finance/billing');
const ledger = require('../services/finance/ledger');
const settings = require('../services/finance/settings');
require('../services/payments/purposes');

const router = express.Router();
router.use(authenticateToken, requireBusinessOwner);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function activeBusiness(req) {
  const { rows } = await pool.query(`SELECT id, business_name FROM businesses WHERE owner_id = $1 ${activeBusinessOrder(req)} LIMIT 1`, [req.user.userId]);
  return rows[0] || null;
}
const h = (fn) => async (req, res) => {
  try {
    const business = await activeBusiness(req);
    if (!business) return res.status(404).json({ error: 'Create your business profile first', code: 'BUSINESS_PROFILE_MISSING' });
    await fn(req, res, business);
  } catch (e) {
    if (e.status && e.status < 500) return res.status(e.status).json({ error: e.message });
    console.error('Merchant billing error', req.method, req.path, e.message);
    res.status(e.status || 500).json({ error: e.status === 502 || e.status === 503 ? e.message : 'Request failed' });
  }
};

async function ownInvoice(businessId, id) {
  if (!UUID_RE.test(id)) return null;
  const { rows } = await pool.query('SELECT id FROM merchant_invoices WHERE id = $1 AND business_id = $2', [id, businessId]);
  return rows[0] ? billing.invoiceDetail(id) : null;
}

router.get('/', h(async (req, res, business) => {
  const [balance, unbilled, invoices, card, s] = await Promise.all([
    ledger.merchantBalance(business.id),
    pool.query(`SELECT kind, COUNT(*)::int AS count, COALESCE(SUM(amount), 0) AS amount, COALESCE(SUM(vat_amount), 0) AS vat
      FROM billable_items WHERE business_id = $1 AND invoice_id IS NULL GROUP BY kind`, [business.id]),
    pool.query(`SELECT id, invoice_number, period_start, period_end, issue_date, due_date, total, amount_paid, status
      FROM merchant_invoices WHERE business_id = $1 AND status <> 'void' ORDER BY issue_date DESC LIMIT 36`, [business.id]),
    pool.query('SELECT brand, last4, exp_month, exp_year FROM merchant_billing_cards WHERE business_id = $1', [business.id]),
    settings.getAll()
  ]);
  const now = new Date();
  const nextIssue = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + (now.getUTCDate() >= s.invoice_day ? 1 : 0), s.invoice_day));
  res.json({
    balanceOwed: balance,
    notYetInvoiced: unbilled.rows.map((r) => ({ kind: r.kind, label: billing.KIND_LABEL[r.kind] || r.kind, count: r.count,
      amount: parseFloat(r.amount), vat: parseFloat(r.vat) })),
    nextInvoiceDate: nextIssue.toISOString().slice(0, 10),
    paymentTermsDays: s.payment_terms_days,
    savedCard: card.rows[0] ? { brand: card.rows[0].brand, last4: card.rows[0].last4, expires: `${card.rows[0].exp_month}/${card.rows[0].exp_year}` } : null,
    invoices: invoices.rows.map((i) => ({ ...i, total: parseFloat(i.total), amount_paid: parseFloat(i.amount_paid),
      outstanding: Math.round((parseFloat(i.total) - parseFloat(i.amount_paid)) * 100) / 100 }))
  });
}));

router.get('/invoices/:id', h(async (req, res, business) => {
  const d = await ownInvoice(business.id, req.params.id);
  if (!d) return res.status(404).json({ error: 'Invoice not found' });
  res.json({ invoice: d.invoice, lines: d.groups, items: d.items, payments: d.payments });
}));

router.get('/invoices/:id/html', h(async (req, res, business) => {
  const d = await ownInvoice(business.id, req.params.id);
  if (!d) return res.status(404).send('Invoice not found');
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  res.type('html').send(billing.renderHtml(d));
}));

router.post('/invoices/:id/pay', h(async (req, res, business) => {
  const d = await ownInvoice(business.id, req.params.id);
  if (!d) return res.status(404).json({ error: 'Invoice not found' });
  const started = await billing.payInvoice(d.invoice.id, {
    userId: req.user.userId, email: req.user.email, saveCard: req.body?.saveCard === true,
    returnTo: req.body?.returnTo === 'app' ? 'app' : 'web'
  });
  res.status(201).json({ paymentUrl: started.checkoutUrl, reference: started.intent.reference });
}));

router.delete('/card', h(async (req, res, business) => {
  await pool.query('DELETE FROM merchant_billing_cards WHERE business_id = $1', [business.id]);
  res.json({ removed: true });
}));

module.exports = router;
