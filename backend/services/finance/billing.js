/**
 * Merchant billing (management proposal slides 7–9, 20).
 *
 *   addCharge()        a fee Itiyum earned that was not split at payment: a billable item
 *                      plus its ledger posting (receivable ↔ revenue, VAT when switched on)
 *   runMonthly()       one invoice per merchant for last month's items (+ plan renewals),
 *                      then an automatic charge to a saved card where there is one
 *   runDaily()         overdue marking, reminders, credit control (restrict / lift)
 *   payInvoice()       hosted Paystack payment for an invoice (optionally saving the card)
 *   recordPayment()    any payment against an invoice (card, saved card, EFT recorded by admin)
 *
 * Itiyum's own fees are paid to Itiyum's Paystack account; no restaurant money is involved.
 */
const pool = require('../../config/database');
const ledger = require('./ledger');
const settings = require('./settings');
const orchestrator = require('../payments/orchestrator');
const paystack = require('../payments/gateways/paystack');
const { seal, open } = require('../payments/secrets');
const subscriptionBilling = require('../subscriptionBilling');
const { clearEntitlementCache } = require('../subscriptionService');
const { createNotification } = require('../../utils/notificationHelper');
const { sendMail } = require('../emailService');

const round2 = ledger.round2;
const STREAM = {
  commission: 'commission', subscription: 'subscription', booking_fee: 'booking_fees', seated_guest_fee: 'booking_fees',
  lead_fee: 'leads', delivery_dispatch: 'delivery', delivery_margin: 'delivery', advertising: 'advertising', white_label: 'white_label', adjustment: 'commission'
};
const KIND_LABEL = {
  commission: 'Order commission', subscription: 'Plan subscription', booking_fee: 'Booking fees', seated_guest_fee: 'Seated guest fees',
  lead_fee: 'Qualified leads', delivery_dispatch: 'Delivery dispatch', delivery_margin: 'Delivery service fees', advertising: 'Advertising', white_label: 'Branded ordering', adjustment: 'Adjustments'
};

const isoDate = (d) => d.toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.floor((Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate()) - Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate())) / 86400000);

// ------------------------------------------------------------------ charges

/**
 * Record a fee (or a credit, when amount < 0) owed by a merchant. Idempotent on key.
 * amount is net of VAT; VAT is added when switched on. Returns the billable item or null.
 */
async function addCharge({ businessId, kind, description, amount, quantity = 1, sourceType = null, sourceId = null, key, occurredAt = null }, db = pool) {
  if (!STREAM[kind]) throw new Error(`Unknown charge kind ${kind}`);
  const net = round2(amount);
  if (!net) return null;
  const s = await settings.getAll();
  const vat = s.vat_enabled ? round2(net * (s.vat_rate / 100)) : 0;
  const ins = await db.query(`
    INSERT INTO billable_items (idempotency_key, business_id, kind, description, quantity, amount, vat_amount, source_type, source_id, occurred_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10, NOW()))
    ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
  [key, businessId, kind, description.slice(0, 300), quantity, net, vat, sourceType, sourceId, occurredAt]);
  if (!ins.rows[0]) return null;
  const gross = round2(net + vat);
  const positive = net > 0;
  const lines = positive
    ? [{ account: `receivable:${businessId}`, debit: gross }, { account: `revenue:${STREAM[kind]}`, credit: net }, { account: 'vat:output', credit: vat }]
    : [{ account: `receivable:${businessId}`, credit: -gross }, { account: `revenue:${STREAM[kind]}`, debit: -net }, { account: 'vat:output', debit: -vat }];
  await ledger.post({ key: `charge:${key}`, kind, description, businessId, sourceType, sourceId, lines }, db);
  return ins.rows[0];
}

// ------------------------------------------------------------------ invoices

function periodOf(asOf) {
  const start = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() - 1, 1));
  const end = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), 0));
  return { start, end, label: isoDate(start).slice(0, 7) };
}

async function buyerOf(businessId, db = pool) {
  const { rows } = await db.query(`
    SELECT b.business_name, b.address, b.email, v.legal_name, v.registration_number, v.vat_number, v.physical_address
    FROM businesses b LEFT JOIN merchant_verifications v ON v.business_id = b.id WHERE b.id = $1`, [businessId]);
  const r = rows[0] || {};
  return { name: r.legal_name || r.business_name, tradingName: r.business_name, registrationNumber: r.registration_number || null,
    vatNumber: r.vat_number || null, address: r.physical_address || r.address || null, email: r.email || null };
}

/** Add next period's plan fee for owners whose paid plan renews soon (on their first venue). */
async function addRenewalCharges(asOf, db = pool) {
  const horizon = new Date(asOf.getTime() + 10 * 86400000);
  const { rows } = await db.query(`
    SELECT us.id, us.user_id, us.plan_id, us.billing_cycle, us.end_date, sp.name, sp.monthly_price, sp.yearly_price,
           (SELECT id FROM businesses b WHERE b.owner_id = us.user_id ORDER BY b.created_at LIMIT 1) AS business_id
    FROM user_subscriptions us JOIN subscription_plans sp ON sp.id = us.plan_id
    WHERE us.status = 'active' AND us.current_price > 0 AND us.pending_plan_id IS NULL
      AND us.end_date IS NOT NULL AND us.end_date <= $1 AND sp.user_type = 'business_owner'`, [horizon]);
  let added = 0;
  for (const s of rows) {
    if (!s.business_id) continue;
    const price = subscriptionBilling.priceOf(s, s.billing_cycle || 'monthly');
    if (!(price > 0)) continue;
    const item = await addCharge({
      businessId: s.business_id, kind: 'subscription', amount: price, sourceType: 'subscription', sourceId: s.id,
      key: `renewal:${s.id}:${isoDate(new Date(s.end_date))}`,
      description: `${s.name} plan, ${s.billing_cycle === 'yearly' ? '12 months' : '1 month'} from ${isoDate(new Date(s.end_date))}`
    }, db);
    if (item) added++;
  }
  return added;
}

/** Create one invoice for a merchant's uninvoiced items up to periodEnd. Returns the invoice or null. */
async function createInvoice(businessId, { start, end }, issueDate = new Date()) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`invoice:${businessId}`]);
    const items = await client.query(`
      SELECT * FROM billable_items WHERE business_id = $1 AND invoice_id IS NULL AND occurred_at < $2::date + 1
      ORDER BY occurred_at`, [businessId, isoDate(end)]);
    const subtotal = round2(items.rows.reduce((s, i) => s + parseFloat(i.amount), 0));
    const vat = round2(items.rows.reduce((s, i) => s + parseFloat(i.vat_amount), 0));
    const total = round2(subtotal + vat);
    if (!items.rows.length || total <= 0) { await client.query('ROLLBACK'); return null; } // credits carry forward
    const s = await settings.getAll();
    const due = new Date(issueDate.getTime() + s.payment_terms_days * 86400000);
    const seq = (await client.query(`SELECT nextval('merchant_invoice_seq') AS n`)).rows[0].n;
    const number = `ITY-${issueDate.getUTCFullYear()}-${String(seq).padStart(6, '0')}`;
    const collected = await client.query(`
      SELECT COUNT(*)::int AS orders, COALESCE(SUM(commission_amount), 0) AS amount FROM orders
      WHERE business_id = $1 AND commission_status = 'collected' AND created_at >= $2 AND created_at < $3::date + 1`,
    [businessId, isoDate(start), isoDate(end)]);
    const inv = await client.query(`
      INSERT INTO merchant_invoices (invoice_number, business_id, period_start, period_end, issue_date, due_date, subtotal,
        vat_amount, total, vat_enabled, vat_rate, seller, buyer, summary)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      ON CONFLICT (business_id, period_start, period_end) DO NOTHING RETURNING *`,
    [number, businessId, isoDate(start), isoDate(end), isoDate(issueDate), isoDate(due), subtotal, vat, total,
      s.vat_enabled, s.vat_enabled ? s.vat_rate : 0,
      JSON.stringify({ name: s.legal_name, address: s.legal_address, vatNumber: s.vat_enabled ? s.vat_number : null }),
      JSON.stringify(await buyerOf(businessId, client)),
      JSON.stringify({ collectedAtSource: { orders: collected.rows[0].orders, amount: parseFloat(collected.rows[0].amount) } })]);
    if (!inv.rows[0]) { await client.query('ROLLBACK'); return null; }
    await client.query('UPDATE billable_items SET invoice_id = $1 WHERE id = ANY($2::uuid[])', [inv.rows[0].id, items.rows.map((i) => i.id)]);
    await client.query('COMMIT');
    return inv.rows[0];
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

async function ownerOf(businessId) {
  const { rows } = await pool.query(`
    SELECT b.owner_id, b.business_name, u.email, u.tenant_id, u.first_name FROM businesses b JOIN users u ON u.id = b.owner_id WHERE b.id = $1`, [businessId]);
  return rows[0] || null;
}

async function tellOwner(businessId, title, message, email) {
  const o = await ownerOf(businessId);
  if (!o) return;
  await createNotification({ userId: o.owner_id, tenantId: o.tenant_id, type: 'billing', title, message, actionUrl: '/business/billing', resolveRoute: false }).catch(() => {});
  if (email && o.email) {
    sendMail({ to: o.email, subject: title,
      html: `<p>Hi ${o.first_name || ''},</p><p>${message}</p><p><a href="${orchestrator.webBase()}/business/billing">Open billing on Itiyum</a></p><p>The Itiyum team</p>`,
      text: `${message}\n\n${orchestrator.webBase()}/business/billing` }).catch(() => {});
  }
}

/** Charge a merchant's saved card for an invoice. Returns true when paid. */
async function autoCharge(invoice) {
  const card = (await pool.query('SELECT * FROM merchant_billing_cards WHERE business_id = $1', [invoice.business_id])).rows[0];
  const outstanding = round2(parseFloat(invoice.total) - parseFloat(invoice.amount_paid));
  if (!card || !(outstanding > 0) || !paystack.isConfigured()) return false;
  const auth = open(card.authorization_encrypted);
  if (!auth?.code) return false;
  const reference = orchestrator.newReference('INVAUTO');
  const { rows } = await pool.query(`
    INSERT INTO payment_intents (reference, purpose, purpose_id, business_id, customer_email, provider, amount, settlement_mode, status, metadata)
    VALUES ($1, 'invoice', $2, $3, $4, 'paystack', $5, 'platform', 'pending', '{"auto_charge":true}') RETURNING *`,
  [reference, invoice.id, invoice.business_id, card.email, outstanding]);
  await pool.query('UPDATE merchant_invoices SET auto_charge_attempted_at = NOW() WHERE id = $1', [invoice.id]);
  try {
    const result = await paystack.chargeAuthorization({ authorizationCode: auth.code, email: card.email, amount: outstanding, reference, metadata: { purpose: 'invoice', invoice_id: invoice.id } });
    if (result.status === 'succeeded') {
      await orchestrator.applyEvent('paystack', { key: `autocharge:${reference}`, type: 'payment', reference, status: 'succeeded', data: result }, { source: 'auto_charge' });
      return true;
    }
    await pool.query(`UPDATE payment_intents SET status = $2, updated_at = NOW() WHERE id = $1`, [rows[0].id, result.status === 'failed' ? 'failed' : 'pending']);
    await pool.query('UPDATE merchant_invoices SET auto_charge_error = $2 WHERE id = $1', [invoice.id, `Card charge ${result.status}`]);
  } catch (e) {
    await pool.query(`UPDATE payment_intents SET status = 'failed', updated_at = NOW() WHERE id = $1`, [rows[0].id]);
    await pool.query('UPDATE merchant_invoices SET auto_charge_error = $2 WHERE id = $1', [invoice.id, String(e.message).slice(0, 200)]);
  }
  return false;
}

/** Monthly run for the period before asOf. Idempotent per period. */
async function runMonthly(asOf = new Date(), { force = false } = {}) {
  const period = periodOf(asOf);
  if (!force) {
    const claimed = await pool.query(`INSERT INTO billing_runs (period) VALUES ($1) ON CONFLICT DO NOTHING RETURNING period`, [period.label]);
    if (!claimed.rows[0]) return { period: period.label, skipped: true };
  }
  const summary = { period: period.label, renewals: await addRenewalCharges(asOf), invoices: 0, autoCharged: 0, total: 0 };
  const { rows } = await pool.query(`SELECT DISTINCT business_id FROM billable_items WHERE invoice_id IS NULL AND occurred_at < $1::date + 1`, [isoDate(period.end)]);
  for (const r of rows) {
    try {
      const inv = await createInvoice(r.business_id, period, asOf);
      if (!inv) continue;
      summary.invoices++;
      summary.total = round2(summary.total + parseFloat(inv.total));
      if (await autoCharge(inv)) summary.autoCharged++;
      else {
        await tellOwner(inv.business_id, `Invoice ${inv.invoice_number} from Itiyum`,
          `Your Itiyum invoice for ${period.label} is R${parseFloat(inv.total).toFixed(2)}, due on ${inv.due_date.toISOString?.().slice(0, 10) || inv.due_date}. Pay it by card in Billing, or save a card to pay future invoices automatically.`, true);
      }
    } catch (e) {
      console.error('Invoice failed for', r.business_id, e.message);
    }
  }
  await pool.query('UPDATE billing_runs SET summary = $2 WHERE period = $1', [period.label, JSON.stringify(summary)]);
  return summary;
}

// ------------------------------------------------------------------ payments

/** Apply a payment to an invoice once (idempotent on invoice + reference). */
async function recordPayment(invoiceId, { amount, method, reference, intentId = null, actorId = null, clearing = 'paystack' }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inv = (await client.query('SELECT * FROM merchant_invoices WHERE id = $1 FOR UPDATE', [invoiceId])).rows[0];
    if (!inv) throw Object.assign(new Error('Invoice not found'), { status: 404 });
    if (['void', 'written_off'].includes(inv.status)) throw Object.assign(new Error('This invoice is closed'), { status: 409 });
    const value = round2(amount);
    const ins = await client.query(`
      INSERT INTO invoice_payments (invoice_id, amount, method, reference, payment_intent_id, recorded_by)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (invoice_id, reference) DO NOTHING RETURNING id`,
    [inv.id, value, method, reference, intentId, actorId]);
    if (!ins.rows[0]) { await client.query('COMMIT'); return { duplicate: true, invoice: inv }; }
    await ledger.post({
      key: `invoice-payment:${inv.id}:${reference}`, kind: 'invoice_payment', businessId: inv.business_id,
      sourceType: 'invoice', sourceId: inv.id, actorId, description: `Payment of invoice ${inv.invoice_number} (${method})`,
      lines: [{ account: `clearing:${clearing}`, debit: value }, { account: `receivable:${inv.business_id}`, credit: value }]
    }, client);
    const paid = round2(parseFloat(inv.amount_paid) + value);
    const full = paid + 0.001 >= parseFloat(inv.total);
    const upd = await client.query(`
      UPDATE merchant_invoices SET amount_paid = $2, status = $3, paid_at = CASE WHEN $4 THEN NOW() ELSE paid_at END, updated_at = NOW()
      WHERE id = $1 RETURNING *`, [inv.id, paid, full ? 'paid' : 'partially_paid', full]);
    await client.query('COMMIT');
    if (full) {
      await applyRenewals(upd.rows[0]);
      await liftIfSettled(inv.business_id);
      await tellOwner(inv.business_id, `Invoice ${inv.invoice_number} paid`, `Thank you: R${paid.toFixed(2)} received for invoice ${inv.invoice_number}.`, false);
    }
    return { duplicate: false, invoice: upd.rows[0] };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Plan renewals billed on a paid invoice extend the plan. */
async function applyRenewals(invoice) {
  const { rows } = await pool.query(`
    SELECT bi.amount, us.user_id, us.tenant_id, us.plan_id, us.billing_cycle FROM billable_items bi
    JOIN user_subscriptions us ON us.id = bi.source_id
    WHERE bi.invoice_id = $1 AND bi.kind = 'subscription'`, [invoice.id]);
  for (const r of rows) {
    await subscriptionBilling.activatePaidPlan({
      userId: r.user_id, tenantId: r.tenant_id, planId: r.plan_id, cycle: r.billing_cycle || 'monthly',
      amountPaid: parseFloat(r.amount), reference: invoice.invoice_number
    });
    clearEntitlementCache(r.user_id);
  }
}

/** Hosted card payment for an invoice. saveCard: keep the card for future invoices. */
async function payInvoice(invoiceId, { userId, email, saveCard = false, returnTo = 'web' }) {
  const inv = (await pool.query('SELECT * FROM merchant_invoices WHERE id = $1', [invoiceId])).rows[0];
  if (!inv) throw Object.assign(new Error('Invoice not found'), { status: 404 });
  const outstanding = round2(parseFloat(inv.total) - parseFloat(inv.amount_paid));
  if (!(outstanding > 0) || ['paid', 'void', 'written_off'].includes(inv.status)) throw Object.assign(new Error('Nothing to pay on this invoice'), { status: 409 });
  return orchestrator.start({
    purpose: 'invoice', purposeId: inv.id, businessId: inv.business_id, userId, email, amount: outstanding, provider: 'paystack',
    returnTo, webReturnPath: '/business/billing', metadata: { save_card: Boolean(saveCard), invoice_number: inv.invoice_number }
  });
}

orchestrator.onPurpose('invoice', {
  async succeeded(intent, data) {
    await recordPayment(intent.purpose_id, {
      amount: parseFloat(intent.amount), method: intent.metadata?.auto_charge ? 'saved_card' : 'card',
      reference: intent.reference, intentId: intent.id
    });
    if (intent.metadata?.save_card && data?.authorization?.reusable && intent.business_id) {
      await pool.query(`
        INSERT INTO merchant_billing_cards (business_id, authorization_encrypted, email, brand, last4, exp_month, exp_year)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (business_id) DO UPDATE SET authorization_encrypted = EXCLUDED.authorization_encrypted, email = EXCLUDED.email,
          brand = EXCLUDED.brand, last4 = EXCLUDED.last4, exp_month = EXCLUDED.exp_month, exp_year = EXCLUDED.exp_year, updated_at = NOW()`,
      [intent.business_id, seal(data.authorization), intent.customer_email, data.authorization.brand || null,
        data.authorization.last4 || null, data.authorization.expMonth || null, data.authorization.expYear || null]);
    }
  }
});

// ------------------------------------------------------------------ credit control

async function liftIfSettled(businessId) {
  await pool.query(`
    UPDATE businesses SET orders_restricted_at = NULL, orders_restricted_reason = NULL, orders_restricted_by = NULL
    WHERE id = $1 AND orders_restricted_by = 'credit_control'
      AND NOT EXISTS (SELECT 1 FROM merchant_invoices WHERE business_id = $1 AND status = 'overdue')`, [businessId]);
}

const REMINDER_DAYS = [-3, 0, 3, 7, 14];

async function runDaily(now = new Date()) {
  const s = await settings.getAll();
  const summary = { overdue: 0, reminders: 0, restricted: 0, lifted: 0, warnings: 0, invoicing: null };
  const today = isoDate(now);

  const od = await pool.query(`
    UPDATE merchant_invoices SET status = 'overdue', updated_at = NOW()
    WHERE status IN ('issued', 'partially_paid') AND due_date < $1 RETURNING id`, [today]);
  summary.overdue = od.rowCount;

  const open = await pool.query(`
    SELECT * FROM merchant_invoices WHERE status IN ('issued', 'partially_paid', 'overdue')
      AND (last_reminder_at IS NULL OR last_reminder_at::date < $1::date)`, [today]);
  for (const inv of open.rows) {
    const rel = daysBetween(new Date(inv.due_date), now);
    if (!REMINDER_DAYS.includes(rel)) continue;
    const owed = round2(parseFloat(inv.total) - parseFloat(inv.amount_paid));
    const msg = rel < 0 ? `Invoice ${inv.invoice_number} (R${owed.toFixed(2)}) is due in ${-rel} days.`
      : rel === 0 ? `Invoice ${inv.invoice_number} (R${owed.toFixed(2)}) is due today.`
        : `Invoice ${inv.invoice_number} (R${owed.toFixed(2)}) is ${rel} days overdue. Online orders are paused after ${s.overdue_restrict_days} days overdue.`;
    await tellOwner(inv.business_id, rel <= 0 ? 'Invoice reminder' : 'Invoice overdue', msg, true);
    await pool.query('UPDATE merchant_invoices SET reminder_count = reminder_count + 1, last_reminder_at = NOW() WHERE id = $1', [inv.id]);
    summary.reminders++;
  }

  // Restrict: overdue beyond the limit, or over the credit limit with anything overdue.
  const risky = await pool.query(`
    SELECT b.id, b.credit_limit, MIN(i.due_date) AS oldest_due
    FROM businesses b JOIN merchant_invoices i ON i.business_id = b.id AND i.status = 'overdue'
    WHERE b.orders_restricted_at IS NULL GROUP BY b.id`);
  for (const b of risky.rows) {
    const days = daysBetween(new Date(b.oldest_due), now);
    const limit = b.credit_limit != null ? parseFloat(b.credit_limit) : s.default_credit_limit;
    const balance = await ledger.merchantBalance(b.id);
    if (days >= s.overdue_restrict_days || balance > limit) {
      const reason = days >= s.overdue_restrict_days ? `Overdue Itiyum invoice (${days} days)` : `Balance R${balance.toFixed(2)} is over the R${limit.toFixed(2)} credit limit`;
      await pool.query(`UPDATE businesses SET orders_restricted_at = NOW(), orders_restricted_reason = $2, orders_restricted_by = 'credit_control' WHERE id = $1`, [b.id, reason]);
      await tellOwner(b.id, 'Online orders paused', `${reason}. Pay your Itiyum invoice in Billing and orders resume straight away.`, true);
      summary.restricted++;
    }
  }

  // Warn merchants approaching their credit limit (uninvoiced cash commission builds up).
  const month = today.slice(0, 7);
  const all = await pool.query(`
    SELECT id, credit_limit FROM businesses
    WHERE orders_restricted_at IS NULL AND credit_warned_period IS DISTINCT FROM $1
      AND id IN (SELECT DISTINCT business_id FROM billable_items WHERE invoice_id IS NULL)`, [month]);
  for (const b of all.rows) {
    const limit = b.credit_limit != null ? parseFloat(b.credit_limit) : s.default_credit_limit;
    const balance = await ledger.merchantBalance(b.id);
    if (limit > 0 && balance >= 0.8 * limit) {
      await pool.query('UPDATE businesses SET credit_warned_period = $2 WHERE id = $1', [b.id, month]);
      await tellOwner(b.id, 'Your Itiyum balance is close to its limit',
        `You owe Itiyum R${balance.toFixed(2)} in fees (limit R${limit.toFixed(2)}). Save a card in Billing so invoices are paid automatically and orders keep flowing.`, true);
      summary.warnings++;
    }
  }

  const lifted = await pool.query(`
    UPDATE businesses b SET orders_restricted_at = NULL, orders_restricted_reason = NULL, orders_restricted_by = NULL
    WHERE b.orders_restricted_by = 'credit_control'
      AND NOT EXISTS (SELECT 1 FROM merchant_invoices i WHERE i.business_id = b.id AND i.status = 'overdue') RETURNING id`);
  summary.lifted = lifted.rowCount;

  if (now.getUTCDate() >= s.invoice_day) summary.invoicing = await runMonthly(now);
  return summary;
}

// ------------------------------------------------------------------ admin corrections

async function voidInvoice(invoiceId, reason, actorId) {
  const inv = (await pool.query('SELECT * FROM merchant_invoices WHERE id = $1', [invoiceId])).rows[0];
  if (!inv) throw Object.assign(new Error('Invoice not found'), { status: 404 });
  if (parseFloat(inv.amount_paid) > 0) throw Object.assign(new Error('An invoice with payments cannot be voided; credit it instead'), { status: 409 });
  await pool.query('UPDATE billable_items SET invoice_id = NULL WHERE invoice_id = $1', [inv.id]);
  await pool.query(`UPDATE merchant_invoices SET status = 'void', voided_reason = $2, updated_at = NOW() WHERE id = $1`, [inv.id, `${reason} (by ${actorId})`]);
  await liftIfSettled(inv.business_id);
  return { voided: true, itemsReturnedToBilling: true };
}

async function writeOff(invoiceId, reason, actorId) {
  const inv = (await pool.query('SELECT * FROM merchant_invoices WHERE id = $1', [invoiceId])).rows[0];
  if (!inv) throw Object.assign(new Error('Invoice not found'), { status: 404 });
  const outstanding = round2(parseFloat(inv.total) - parseFloat(inv.amount_paid));
  if (!(outstanding > 0)) throw Object.assign(new Error('Nothing outstanding'), { status: 409 });
  await ledger.post({
    key: `write-off:${inv.id}`, kind: 'write_off', businessId: inv.business_id, sourceType: 'invoice', sourceId: inv.id, actorId,
    description: `Write-off of invoice ${inv.invoice_number}: ${reason}`,
    lines: [{ account: 'expense:bad_debt', debit: outstanding }, { account: `receivable:${inv.business_id}`, credit: outstanding }]
  });
  await pool.query(`UPDATE merchant_invoices SET status = 'written_off', voided_reason = $2, updated_at = NOW() WHERE id = $1`, [inv.id, reason]);
  await liftIfSettled(inv.business_id);
  return { writtenOff: outstanding };
}

/** Outstanding invoices by age (admin). */
async function aging(now = new Date()) {
  const { rows } = await pool.query(`
    SELECT i.id, i.invoice_number, i.business_id, b.business_name, i.due_date, i.total - i.amount_paid AS outstanding
    FROM merchant_invoices i JOIN businesses b ON b.id = i.business_id
    WHERE i.status IN ('issued', 'partially_paid', 'overdue')`);
  const buckets = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
  const lines = rows.map((r) => {
    const days = daysBetween(new Date(r.due_date), now);
    const bucket = days <= 0 ? 'current' : days <= 30 ? 'd1_30' : days <= 60 ? 'd31_60' : days <= 90 ? 'd61_90' : 'd90_plus';
    buckets[bucket] = round2(buckets[bucket] + parseFloat(r.outstanding));
    return { ...r, outstanding: parseFloat(r.outstanding), daysOverdue: Math.max(0, days), bucket };
  });
  return { buckets, invoices: lines.sort((a, b) => b.daysOverdue - a.daysOverdue) };
}

/** Invoice lines grouped for display. */
async function invoiceDetail(invoiceId) {
  const inv = (await pool.query(`
    SELECT i.*, b.business_name FROM merchant_invoices i JOIN businesses b ON b.id = i.business_id WHERE i.id = $1`, [invoiceId])).rows[0];
  if (!inv) return null;
  // How to pay by EFT: always the current bank details from finance settings.
  inv.bank_details = (await settings.getAll()).bank_details || '';
  const items = (await pool.query('SELECT * FROM billable_items WHERE invoice_id = $1 ORDER BY occurred_at', [invoiceId])).rows;
  const groups = {};
  for (const i of items) {
    const g = groups[i.kind] || (groups[i.kind] = { kind: i.kind, label: KIND_LABEL[i.kind] || i.kind, count: 0, amount: 0, vat: 0 });
    g.count += 1; g.amount = round2(g.amount + parseFloat(i.amount)); g.vat = round2(g.vat + parseFloat(i.vat_amount));
  }
  const payments = (await pool.query('SELECT amount, method, reference, created_at FROM invoice_payments WHERE invoice_id = $1 ORDER BY created_at', [invoiceId])).rows;
  return { invoice: inv, groups: Object.values(groups), items, payments };
}

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

/** Printable HTML (browser "Save as PDF"). */
function renderHtml({ invoice: inv, groups, items, payments }) {
  const money = (n) => `R${Number(n).toFixed(2)}`;
  const d = (x) => (x instanceof Date ? x.toISOString().slice(0, 10) : String(x).slice(0, 10));
  const title = inv.vat_enabled ? 'Tax invoice' : 'Invoice';
  const seller = inv.seller || {}; const buyer = inv.buyer || {};
  const collected = inv.summary?.collectedAtSource;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} ${esc(inv.invoice_number)}</title>
<style>body{font-family:Inter,Arial,sans-serif;color:#1F2A33;max-width:820px;margin:32px auto;padding:0 24px}h1{font-family:Georgia,serif;color:#344B5D}
table{width:100%;border-collapse:collapse;margin:16px 0}th,td{text-align:left;padding:8px;border-bottom:1px solid #E2DCD2}td.n,th.n{text-align:right}
.meta{display:flex;justify-content:space-between;gap:24px;flex-wrap:wrap}.muted{color:#5F6B75;font-size:14px}.total{font-weight:700}</style></head><body>
<h1>${title}</h1>
<div class="meta"><div><b>${esc(seller.name || 'Itiyum')}</b><br>${esc(seller.address || '')}${seller.vatNumber ? `<br>VAT ${esc(seller.vatNumber)}` : ''}</div>
<div><b>${esc(inv.invoice_number)}</b><br>Issued ${d(inv.issue_date)}<br>Due ${d(inv.due_date)}<br>Period ${d(inv.period_start)} to ${d(inv.period_end)}</div></div>
<p><b>Billed to</b><br>${esc(buyer.name)}${buyer.tradingName && buyer.tradingName !== buyer.name ? ` (t/a ${esc(buyer.tradingName)})` : ''}<br>${esc(buyer.address || '')}${buyer.registrationNumber ? `<br>Reg. ${esc(buyer.registrationNumber)}` : ''}${buyer.vatNumber ? `<br>VAT ${esc(buyer.vatNumber)}` : ''}</p>
<table><thead><tr><th>Item</th><th class="n">Count</th><th class="n">Amount</th>${inv.vat_enabled ? '<th class="n">VAT</th>' : ''}</tr></thead><tbody>
${groups.map((g) => `<tr><td>${esc(g.label)}</td><td class="n">${g.count}</td><td class="n">${money(g.amount)}</td>${inv.vat_enabled ? `<td class="n">${money(g.vat)}</td>` : ''}</tr>`).join('')}
</tbody></table>
<table><tr><td>Subtotal</td><td class="n">${money(inv.subtotal)}</td></tr>${inv.vat_enabled ? `<tr><td>VAT (${Number(inv.vat_rate)}%)</td><td class="n">${money(inv.vat_amount)}</td></tr>` : ''}
<tr class="total"><td>Total</td><td class="n">${money(inv.total)}</td></tr><tr><td>Paid</td><td class="n">${money(inv.amount_paid)}</td></tr>
<tr class="total"><td>Amount due</td><td class="n">${money(Number(inv.total) - Number(inv.amount_paid))}</td></tr></table>
${collected && collected.orders ? `<p class="muted">For information: Itiyum's commission on ${collected.orders} card orders (${money(collected.amount)}) was already deducted at payment and is not charged again here.</p>` : ''}
<h3>Details</h3><table><thead><tr><th>Date</th><th>Description</th><th class="n">Amount</th></tr></thead><tbody>
${items.map((i) => `<tr><td>${d(i.occurred_at)}</td><td>${esc(i.description)}</td><td class="n">${money(i.amount)}</td></tr>`).join('')}</tbody></table>
${payments.length ? `<h3>Payments</h3><table>${payments.map((p) => `<tr><td>${d(p.created_at)}</td><td>${esc(p.method)} ${esc(p.reference || '')}</td><td class="n">${money(p.amount)}</td></tr>`).join('')}</table>` : ''}
${inv.bank_details && Number(inv.total) > Number(inv.amount_paid) && !['void', 'written_off'].includes(inv.status) ? `<h3>Pay by EFT</h3><p style="white-space:pre-line">${esc(inv.bank_details)}<br>Reference: <b>${esc(inv.invoice_number)}</b></p>` : ''}
<p class="muted">Questions about this invoice? Reply to the email it came with or open a support request in Itiyum.</p></body></html>`;
}

module.exports = {
  addCharge, createInvoice, runMonthly, runDaily, recordPayment, payInvoice, autoCharge, voidInvoice, writeOff, aging,
  invoiceDetail, renderHtml, periodOf, KIND_LABEL
};
