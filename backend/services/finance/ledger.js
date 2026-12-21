/**
 * Double-entry ledger (management proposal, slide 20: "Double-entry ledger / receivables").
 *
 * Every money movement Itiyum earns or is owed is a balanced transaction of entries
 * against accounts. The database enforces balance (deferred constraint trigger) and
 * immutability (corrections are reversing transactions). Postings are idempotent on
 * their idempotency key, so a retried webhook or job can never post twice.
 *
 * Accounts (code → meaning):
 *   receivable:<business_id>   asset      what a merchant owes Itiyum (invoiced fees)
 *   clearing:paystack          asset      Itiyum's share collected by Paystack, awaiting settlement
 *   clearing:zapper            asset      Itiyum's own sales collected by Zapper
 *   clearing:bank              asset      EFT and other direct receipts
 *   credits:<business_id>      liability  prepaid / plan advertising credits owed to a merchant
 *   vat:output                 liability  VAT collected (when VAT is switched on)
 *   revenue:<stream>           revenue    commission, subscription, advertising, booking_fees,
 *                                          delivery, leads, white_label, payments
 */
const pool = require('../../config/database');

const REVENUE_STREAMS = ['commission', 'subscription', 'advertising', 'booking_fees', 'delivery', 'leads', 'white_label', 'payments'];
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const accountCache = new Map();

function describe(code) {
  const [kind, rest] = code.split(':');
  switch (kind) {
    case 'receivable': return { name: 'Merchant receivable', type: 'asset', businessId: rest };
    case 'credits': return { name: 'Merchant service credits', type: 'liability', businessId: rest };
    case 'clearing': return { name: `${rest} clearing`, type: 'asset' };
    case 'vat': return { name: 'VAT output', type: 'liability' };
    case 'revenue': return { name: `Revenue: ${rest.replace(/_/g, ' ')}`, type: 'revenue' };
    case 'expense': return { name: `Expense: ${rest.replace(/_/g, ' ')}`, type: 'expense' };
    default: throw new Error(`Unknown ledger account ${code}`);
  }
}

async function accountId(db, code) {
  if (accountCache.has(code)) return accountCache.get(code);
  const found = await db.query('SELECT id FROM ledger_accounts WHERE code = $1', [code]);
  if (found.rows[0]) { accountCache.set(code, found.rows[0].id); return found.rows[0].id; }
  // Created inside the caller's transaction: not cached until it is known to exist.
  const d = describe(code);
  const { rows } = await db.query(`
    INSERT INTO ledger_accounts (code, name, type, business_id) VALUES ($1, $2, $3, $4)
    ON CONFLICT (code) DO UPDATE SET code = EXCLUDED.code
    RETURNING id`, [code, d.name, d.type, d.businessId || null]);
  return rows[0].id;
}

/**
 * Post a balanced transaction. lines: [{ account: code, debit } | { account: code, credit }].
 * Returns { id, posted: boolean } (posted=false when the key was already used).
 * Pass a client inside a transaction as `db` to make the posting part of it.
 */
async function post({ key, kind, description, businessId = null, sourceType = null, sourceId = null, lines, actorId = null, occurredAt = null }, db = pool) {
  const clean = lines
    .map((l) => ({ account: l.account, debit: round2(l.debit || 0), credit: round2(l.credit || 0) }))
    .filter((l) => l.debit > 0 || l.credit > 0);
  const debits = round2(clean.reduce((s, l) => s + l.debit, 0));
  const credits = round2(clean.reduce((s, l) => s + l.credit, 0));
  if (!clean.length) return { id: null, posted: false };
  if (debits !== credits) throw new Error(`Unbalanced ledger posting ${key}: ${debits} vs ${credits}`);

  const own = db === pool ? await pool.connect() : null;
  const c = own || db;
  try {
    if (own) await c.query('BEGIN');
    const ins = await c.query(`
      INSERT INTO ledger_transactions (idempotency_key, kind, description, business_id, source_type, source_id, created_by, occurred_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, NOW()))
      ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [key, kind, description, businessId, sourceType, sourceId, actorId, occurredAt]);
    if (!ins.rows[0]) {
      if (own) await c.query('COMMIT');
      const existing = await c.query('SELECT id FROM ledger_transactions WHERE idempotency_key = $1', [key]);
      return { id: existing.rows[0]?.id || null, posted: false };
    }
    const txId = ins.rows[0].id;
    for (const l of clean) {
      await c.query('INSERT INTO ledger_entries (transaction_id, account_id, debit, credit) VALUES ($1, $2, $3, $4)',
        [txId, await accountId(c, l.account), l.debit, l.credit]);
    }
    if (own) await c.query('COMMIT');
    return { id: txId, posted: true };
  } catch (e) {
    if (own) await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    if (own) own.release();
  }
}

/** Post the exact opposite of an earlier transaction (refunds, cancellations, write-offs). */
async function reverse(originalKey, { key, description, actorId = null }, db = pool) {
  const { rows } = await db.query(`
    SELECT lt.kind, lt.business_id, lt.source_type, lt.source_id, la.code, le.debit, le.credit
    FROM ledger_transactions lt
    JOIN ledger_entries le ON le.transaction_id = lt.id
    JOIN ledger_accounts la ON la.id = le.account_id
    WHERE lt.idempotency_key = $1`, [originalKey]);
  if (!rows.length) return { id: null, posted: false };
  return post({
    key, kind: `${rows[0].kind}_reversal`, description, businessId: rows[0].business_id,
    sourceType: rows[0].source_type, sourceId: rows[0].source_id, actorId,
    lines: rows.map((r) => ({ account: r.code, debit: parseFloat(r.credit), credit: parseFloat(r.debit) }))
  }, db);
}

/** Balance of an account (debit-positive for assets/expenses, credit-positive otherwise). */
async function balance(code, db = pool) {
  const { rows } = await db.query(`
    SELECT la.type, COALESCE(SUM(le.debit), 0) AS d, COALESCE(SUM(le.credit), 0) AS c
    FROM ledger_accounts la LEFT JOIN ledger_entries le ON le.account_id = la.id
    WHERE la.code = $1 GROUP BY la.type`, [code]);
  if (!rows[0]) return 0;
  const d = parseFloat(rows[0].d); const c = parseFloat(rows[0].c);
  return round2(['asset', 'expense'].includes(rows[0].type) ? d - c : c - d);
}

/** What a merchant owes Itiyum right now (invoiced or not). */
const merchantBalance = (businessId, db) => balance(`receivable:${businessId}`, db);

/** Revenue totals per stream between two dates. */
async function revenueByStream(from, to, db = pool) {
  const { rows } = await db.query(`
    SELECT la.code, COALESCE(SUM(le.credit - le.debit), 0) AS amount
    FROM ledger_entries le
    JOIN ledger_accounts la ON la.id = le.account_id
    JOIN ledger_transactions lt ON lt.id = le.transaction_id
    WHERE la.type = 'revenue' AND lt.occurred_at >= $1 AND lt.occurred_at < $2
    GROUP BY la.code`, [from, to]);
  const out = Object.fromEntries(REVENUE_STREAMS.map((s) => [s, 0]));
  for (const r of rows) out[r.code.replace('revenue:', '')] = round2(parseFloat(r.amount));
  return out;
}

module.exports = { post, reverse, balance, merchantBalance, revenueByStream, REVENUE_STREAMS, round2 };
