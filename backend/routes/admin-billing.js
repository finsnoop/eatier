/**
 * Admin oversight of plans, subscriptions, payments and plan features.
 * Mounted at /api/admin/billing (admin only). Every change is audited in
 * subscription_events / admin_audit_log where applicable.
 */
const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken, requireAdmin } = require('../middleware/auth');
const billing = require('../services/subscriptionBilling');
const { applySuccess } = require('../services/paymentEffects');
const { clearEntitlementCache, getUserPlanLimits, TRIAL_DAYS } = require('../services/subscriptionService');
const { createNotification } = require('../utils/notificationHelper');
const { sendMail, isEmailConfigured } = require('../services/emailService');

router.use(authenticateToken, requireAdmin);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FEATURE_KEYS = ['reviewManagement', 'reservationSystem', 'loyaltyProgram', 'onlineOrdering', 'analyticsAccess',
  'socialMediaIntegration', 'multiLocation', 'customBranding', 'emailMarketing', 'prioritySupport',
  'advancedAnalytics', 'apiAccess', 'customIntegrations'];

const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  console.error('Admin billing error', req.method, req.path, e.message);
  if (res.headersSent) return;
  if (e.code === '22P02') return res.status(400).json({ error: 'Invalid identifier' });
  res.status(e.status || 500).json({ error: e.status ? e.message : 'Request failed' });
});

const like = (q) => `%${String(q).replace(/[%_\\]/g, (c) => `\\${c}`)}%`;

// ============================================================ OVERVIEW
router.get('/overview', wrap(async (req, res) => {
  const [byPlan, trials, payments, tickets, pending, mrr, usage] = await Promise.all([
    pool.query(`
      SELECT sp.id AS plan_id, sp.name, sp.user_type, sp.monthly_price, sp.is_active,
             COUNT(us.id) FILTER (WHERE us.status = 'active' AND (us.end_date IS NULL OR us.end_date > NOW()))::int AS active,
             COUNT(us.id) FILTER (WHERE us.status <> 'active' OR us.end_date <= NOW())::int AS lapsed
      FROM subscription_plans sp LEFT JOIN user_subscriptions us ON us.plan_id = sp.id
      GROUP BY sp.id
      HAVING sp.is_active OR COUNT(us.id) > 0  -- hidden legacy rows only when someone is still on them
      ORDER BY sp.user_type, sp.monthly_price`),
    pool.query(`
      SELECT COUNT(*)::int AS n FROM (
        SELECT b.owner_id FROM businesses b GROUP BY b.owner_id
        HAVING MIN(b.created_at) > NOW() - ($1 || ' days')::interval) t
      WHERE NOT EXISTS (SELECT 1 FROM user_subscriptions us WHERE us.user_id = t.owner_id AND us.status = 'active'
                         AND (us.end_date IS NULL OR us.end_date > NOW()))`, [String(TRIAL_DAYS)]),
    pool.query(`SELECT COUNT(*)::int AS n, COALESCE(SUM(amount), 0)::numeric AS amount FROM payment_transactions
                WHERE status IN ('pending', 'processing') AND metadata->>'method' = 'bank_transfer'`),
    pool.query(`SELECT COUNT(*) FILTER (WHERE status IN ('open', 'in_progress'))::int AS open,
                       COUNT(*) FILTER (WHERE status IN ('open', 'in_progress') AND priority = 'priority')::int AS priority_open,
                       COUNT(*) FILTER (WHERE status IN ('open', 'in_progress') AND due_at < NOW())::int AS overdue
                FROM support_tickets`),
    pool.query(`SELECT COUNT(*)::int AS n FROM user_subscriptions WHERE pending_plan_id IS NOT NULL`),
    pool.query(`SELECT COALESCE(SUM(CASE WHEN billing_cycle = 'yearly' THEN current_price / 12 ELSE current_price END), 0)::numeric(12,2) AS mrr
                FROM user_subscriptions WHERE status = 'active' AND (end_date IS NULL OR end_date > NOW())`),
    pool.query(`SELECT
        (SELECT COUNT(*) FROM loyalty_programs WHERE is_active)::int AS loyalty_programs,
        (SELECT COUNT(*) FROM loyalty_members)::int AS loyalty_members,
        (SELECT COALESCE(SUM(sent_count), 0) FROM email_campaigns WHERE sent_at >= date_trunc('month', NOW()))::int AS emails_this_month,
        (SELECT COUNT(*) FROM webhooks WHERE is_active)::int AS active_webhooks,
        (SELECT COUNT(*) FROM api_keys WHERE revoked_at IS NULL AND key_hash IS NOT NULL)::int AS active_api_keys,
        (SELECT COUNT(*) FROM (SELECT owner_id FROM businesses GROUP BY owner_id HAVING COUNT(*) > 1) m)::int AS multi_location_owners,
        (SELECT COUNT(*) FROM orders WHERE created_at > NOW() - interval '30 days')::int AS orders_30d,
        (SELECT COUNT(*) FROM bookings WHERE created_at > NOW() - interval '30 days')::int AS bookings_30d`)
  ]);
  res.json({
    plans: byPlan.rows,
    trials: trials.rows[0].n,
    pending_bank_transfers: payments.rows[0],
    support: tickets.rows[0],
    scheduled_changes: pending.rows[0].n,
    mrr: parseFloat(mrr.rows[0].mrr),
    feature_usage: usage.rows[0]
  });
}));

// ============================================================ PLANS
router.get('/plans', wrap(async (req, res) => {
  const { rows } = await pool.query(`
    SELECT sp.*, (SELECT COUNT(*) FROM user_subscriptions us WHERE us.plan_id = sp.id AND us.status = 'active')::int AS subscribers
    FROM subscription_plans sp JOIN tenants t ON t.id = sp.tenant_id WHERE t.slug = 'itiyum'
    ORDER BY sp.user_type, sp.display_order, sp.monthly_price`);
  res.json({ plans: rows, feature_keys: FEATURE_KEYS });
}));

router.patch('/plans/:id', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid plan' });
  const b = req.body || {};
  const sets = [];
  const params = [req.params.id];
  const set = (col, val) => { params.push(val); sets.push(`${col} = $${params.length}`); };
  if (b.name !== undefined) {
    if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 100) return res.status(400).json({ error: 'Invalid name' });
    set('name', b.name.trim());
  }
  if (b.description !== undefined) set('description', String(b.description || '').slice(0, 1000));
  for (const col of ['monthly_price', 'yearly_price']) {
    if (b[col] === undefined) continue;
    const v = Number(b[col]);
    if (!Number.isFinite(v) || v < 0 || v > 1000000) return res.status(400).json({ error: `Invalid ${col}` });
    set(col, Math.round(v * 100) / 100);
  }
  for (const col of ['max_menu_items', 'max_images', 'max_locations', 'display_order']) {
    if (b[col] === undefined) continue;
    const v = parseInt(b[col], 10);
    if (!Number.isInteger(v) || v < -1 || v > 1000000) return res.status(400).json({ error: `Invalid ${col} (use -1 for unlimited)` });
    set(col, v);
  }
  for (const col of ['is_active', 'is_popular']) {
    if (b[col] === undefined) continue;
    if (typeof b[col] !== 'boolean') return res.status(400).json({ error: `Invalid ${col}` });
    set(col, b[col]);
  }
  if (b.features !== undefined) {
    if (!b.features || typeof b.features !== 'object' || Array.isArray(b.features)) return res.status(400).json({ error: 'Invalid features' });
    const current = await pool.query('SELECT features FROM subscription_plans WHERE id = $1', [req.params.id]);
    if (!current.rows[0]) return res.status(404).json({ error: 'Plan not found' });
    const next = { ...(current.rows[0].features || {}) };
    for (const k of FEATURE_KEYS) if (typeof b.features[k] === 'boolean') next[k] = b.features[k];
    if (b.features.emailMonthlyLimit !== undefined) {
      const v = parseInt(b.features.emailMonthlyLimit, 10);
      if (!Number.isInteger(v) || v < 0 || v > 10000000) return res.status(400).json({ error: 'Invalid email limit' });
      next.emailMonthlyLimit = v;
    }
    set('features', JSON.stringify(next));
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `UPDATE subscription_plans SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING *`, params);
    if (!rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Plan not found' }); }
    // Only one "Most Popular" per audience
    if (b.is_popular === true) {
      await client.query('UPDATE subscription_plans SET is_popular = false WHERE user_type = $1 AND tenant_id = $2 AND id <> $3',
        [rows[0].user_type, rows[0].tenant_id, rows[0].id]);
    }
    await client.query(
      `INSERT INTO subscription_events (user_id, event, to_plan_id, actor_id, details) VALUES ($1, 'plan_edited', $2, $1, $3)`,
      [req.user.userId, rows[0].id, JSON.stringify({ changes: Object.keys(b) })]);
    await client.query('COMMIT');
    clearEntitlementCache();
    res.json({ plan: rows[0] });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}));

// ============================================================ SUBSCRIPTIONS
router.get('/subscriptions', wrap(async (req, res) => {
  const params = [];
  const where = [];
  if (typeof req.query.status === 'string' && /^[a-z_]{3,20}$/.test(req.query.status)) {
    if (req.query.status === 'active') where.push(`us.status = 'active' AND (us.end_date IS NULL OR us.end_date > NOW())`);
    else if (req.query.status === 'expired') where.push(`(us.status = 'expired' OR (us.status = 'active' AND us.end_date <= NOW()))`);
    else if (req.query.status === 'scheduled') where.push('us.pending_plan_id IS NOT NULL');
    else { params.push(req.query.status); where.push(`us.status = $${params.length}`); }
  }
  if (UUID_RE.test(req.query.planId || '')) { params.push(req.query.planId); where.push(`us.plan_id = $${params.length}`); }
  if (typeof req.query.q === 'string' && req.query.q.trim()) {
    params.push(like(req.query.q.trim().slice(0, 80)));
    where.push(`(u.email ILIKE $${params.length} OR CONCAT(u.first_name, ' ', u.last_name) ILIKE $${params.length}
                 OR EXISTS (SELECT 1 FROM businesses b WHERE b.owner_id = u.id AND b.business_name ILIKE $${params.length}))`);
  }
  const { rows } = await pool.query(`
    SELECT us.user_id, us.status, us.billing_cycle, us.current_price, us.start_date, us.end_date, us.updated_at,
           us.pending_change_at, pp.name AS pending_plan_name,
           sp.id AS plan_id, sp.name AS plan_name, sp.user_type,
           u.email, TRIM(CONCAT(u.first_name, ' ', u.last_name)) AS name,
           (SELECT string_agg(b.business_name, ', ' ORDER BY b.created_at) FROM businesses b WHERE b.owner_id = u.id) AS businesses
    FROM user_subscriptions us
    JOIN subscription_plans sp ON sp.id = us.plan_id
    JOIN users u ON u.id = us.user_id
    LEFT JOIN subscription_plans pp ON pp.id = us.pending_plan_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY us.updated_at DESC NULLS LAST LIMIT 300`, params);
  res.json({ subscriptions: rows });
}));

// Look up any user (incl. owners on trial / without a subscription row)
router.get('/subscriptions/user/:userId', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.userId)) return res.status(400).json({ error: 'Invalid user' });
  const u = await pool.query('SELECT id, email, first_name, last_name, role FROM users WHERE id = $1', [req.params.userId]);
  if (!u.rows[0]) return res.status(404).json({ error: 'User not found' });
  const [entitlements, events, payments] = await Promise.all([
    getUserPlanLimits(req.params.userId),
    pool.query(`SELECT e.event, e.details, e.created_at, fp.name AS from_plan, tp.name AS to_plan, a.email AS actor
                FROM subscription_events e
                LEFT JOIN subscription_plans fp ON fp.id = e.from_plan_id
                LEFT JOIN subscription_plans tp ON tp.id = e.to_plan_id
                LEFT JOIN users a ON a.id = e.actor_id
                WHERE e.user_id = $1 ORDER BY e.created_at DESC LIMIT 100`, [req.params.userId]),
    pool.query(`SELECT reference, amount, status, channel, metadata->>'type' AS type, metadata->>'method' AS method, created_at, paid_at
                FROM payment_transactions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`, [req.params.userId])
  ]);
  res.json({ user: u.rows[0], entitlements, events: events.rows, payments: payments.rows });
}));

router.post('/subscriptions/user/:userId', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.userId)) return res.status(400).json({ error: 'Invalid user' });
  const { planId, billingCycle = 'monthly', status = 'active', endDate = null, note = '' } = req.body || {};
  if (!['active', 'cancelled', 'expired', 'suspended'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
  if (!['monthly', 'yearly'].includes(billingCycle)) return res.status(400).json({ error: 'Invalid billing cycle' });
  if (endDate && Number.isNaN(Date.parse(endDate))) return res.status(400).json({ error: 'Invalid end date' });
  if (!UUID_RE.test(String(planId || ''))) return res.status(400).json({ error: 'Choose a plan' });
  const p = await pool.query('SELECT * FROM subscription_plans WHERE id = $1', [planId]);
  if (!p.rows[0]) return res.status(404).json({ error: 'Plan not found' });
  await billing.adminSetSubscription({
    userId: req.params.userId, plan: p.rows[0], cycle: billingCycle, status, endDate,
    actorId: req.user.userId, note: String(note).slice(0, 500)
  });
  const u = await pool.query('SELECT tenant_id FROM users WHERE id = $1', [req.params.userId]);
  createNotification({
    userId: req.params.userId, tenantId: u.rows[0]?.tenant_id, type: 'subscription',
    title: 'Your plan was updated',
    message: `An Itiyum administrator set your plan to ${p.rows[0].name} (${status}).`, resolveRoute: false
  }).catch(() => {});
  res.json({ entitlements: await getUserPlanLimits(req.params.userId) });
}));

router.delete('/subscriptions/user/:userId/pending', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.userId)) return res.status(400).json({ error: 'Invalid user' });
  const cancelled = await billing.cancelPendingChange(req.params.userId, req.user.userId);
  res.json({ cancelled });
}));

router.get('/events', wrap(async (req, res) => {
  const { rows } = await pool.query(`
    SELECT e.id, e.event, e.details, e.created_at, u.email AS user_email, a.email AS actor_email,
           fp.name AS from_plan, tp.name AS to_plan
    FROM subscription_events e
    LEFT JOIN users u ON u.id = e.user_id
    LEFT JOIN users a ON a.id = e.actor_id
    LEFT JOIN subscription_plans fp ON fp.id = e.from_plan_id
    LEFT JOIN subscription_plans tp ON tp.id = e.to_plan_id
    ORDER BY e.created_at DESC LIMIT 200`);
  res.json({ events: rows });
}));

router.post('/lifecycle/run', wrap(async (req, res) => {
  res.json({ summary: await billing.runLifecycle() });
}));

// ============================================================ PAYMENTS
router.get('/payments', wrap(async (req, res) => {
  const params = [];
  const where = [];
  if (req.query.status === 'awaiting') where.push(`pt.status IN ('pending', 'processing')`);
  else if (['pending', 'processing', 'success', 'failed', 'rejected'].includes(req.query.status)) { params.push(req.query.status); where.push(`pt.status = $${params.length}`); }
  if (req.query.method === 'bank_transfer') where.push(`pt.metadata->>'method' = 'bank_transfer'`);
  if (req.query.method === 'zapper') where.push(`pt.channel = 'zapper'`);
  if (typeof req.query.q === 'string' && req.query.q.trim()) {
    params.push(like(req.query.q.trim().slice(0, 80)));
    where.push(`(pt.reference ILIKE $${params.length} OR pt.email ILIKE $${params.length})`);
  }
  const { rows } = await pool.query(`
    SELECT pt.reference, pt.amount, pt.currency, pt.status, pt.channel, pt.email, pt.created_at, pt.paid_at,
           pt.metadata->>'type' AS type, pt.metadata->>'method' AS method, pt.metadata->>'billing_cycle' AS billing_cycle,
           pt.metadata->>'confirmed_by' AS confirmed_by, sp.name AS plan_name,
           TRIM(CONCAT(u.first_name, ' ', u.last_name)) AS name
    FROM payment_transactions pt
    LEFT JOIN users u ON u.id = pt.user_id
    LEFT JOIN subscription_plans sp ON sp.id::text = pt.metadata->>'plan_id'
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY pt.created_at DESC LIMIT 300`, params);
  res.json({ payments: rows });
}));

// Confirm a bank transfer that has arrived: activates exactly what was bought.
router.post('/payments/:reference/confirm', wrap(async (req, res) => {
  const reference = String(req.params.reference || '');
  if (!/^[A-Z0-9_-]{6,80}$/i.test(reference)) return res.status(400).json({ error: 'Invalid reference' });
  const { rows } = await pool.query(`
    UPDATE payment_transactions
    SET status = 'success', paid_at = NOW(), channel = 'bank_transfer', updated_at = NOW(),
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('confirmed_by', $2::text, 'confirmed_at', NOW())
    WHERE reference = $1 AND status IN ('pending', 'processing') AND metadata->>'method' = 'bank_transfer'
    RETURNING reference, amount, metadata, user_id`, [reference, req.user.userId]);
  if (!rows[0]) return res.status(409).json({ error: 'No pending bank transfer with that reference.' });
  const tx = rows[0];
  try {
    await applySuccess(tx.metadata, reference, { amount: Math.round(parseFloat(tx.amount) * 100) });
  } catch (e) {
    // Put it back so the admin can retry; the payment itself is not lost.
    await pool.query(`UPDATE payment_transactions SET status = 'processing', paid_at = NULL WHERE reference = $1`, [reference]);
    throw e;
  }
  if (tx.user_id) {
    const u = await pool.query('SELECT tenant_id FROM users WHERE id = $1', [tx.user_id]);
    createNotification({
      userId: tx.user_id, tenantId: u.rows[0]?.tenant_id, type: 'payment',
      title: 'Payment received', message: `We received your bank transfer (${reference}). Thank you!`, resolveRoute: false
    }).catch(() => {});
  }
  res.json({ confirmed: true, reference });
}));

router.post('/payments/:reference/reject', wrap(async (req, res) => {
  const reference = String(req.params.reference || '');
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 300) : 'Payment not received';
  const { rows } = await pool.query(`
    UPDATE payment_transactions
    SET status = 'rejected', updated_at = NOW(),
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('rejected_by', $2::text, 'reject_reason', $3::text)
    WHERE reference = $1 AND status IN ('pending', 'processing') RETURNING reference, user_id`, [reference, req.user.userId, reason]);
  if (!rows[0]) return res.status(409).json({ error: 'No pending payment with that reference.' });
  res.json({ rejected: true });
}));

// ============================================================ SUPPORT
router.get('/support', wrap(async (req, res) => {
  const params = [];
  let where = '';
  if (['open', 'in_progress', 'resolved', 'closed'].includes(req.query.status)) { params.push(req.query.status); where = 'WHERE t.status = $1'; }
  else if (req.query.status !== 'all') where = `WHERE t.status IN ('open', 'in_progress')`;
  const { rows } = await pool.query(`
    SELECT t.*, u.email, TRIM(CONCAT(u.first_name, ' ', u.last_name)) AS name, b.business_name,
           (t.status IN ('open', 'in_progress') AND t.due_at < NOW()) AS overdue
    FROM support_tickets t LEFT JOIN users u ON u.id = t.user_id LEFT JOIN businesses b ON b.id = t.business_id
    ${where}
    ORDER BY (t.priority = 'priority') DESC, t.due_at ASC NULLS LAST, t.created_at ASC LIMIT 300`, params);
  res.json({ tickets: rows });
}));

router.patch('/support/:id', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid ticket' });
  const status = req.body?.status;
  const response = typeof req.body?.admin_response === 'string' ? req.body.admin_response.trim().slice(0, 5000) : null;
  if (status && !['open', 'in_progress', 'resolved', 'closed'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
  if (!status && !response) return res.status(400).json({ error: 'Nothing to update' });
  const { rows } = await pool.query(`
    UPDATE support_tickets SET status = COALESCE($2, status),
      admin_response = COALESCE($3, admin_response),
      responded_at = CASE WHEN $3::text IS NOT NULL THEN NOW() ELSE responded_at END,
      updated_at = NOW()
    WHERE id = $1 RETURNING *`, [req.params.id, status || null, response]);
  const t = rows[0];
  if (!t) return res.status(404).json({ error: 'Ticket not found' });
  if (response && t.user_id) {
    const u = await pool.query('SELECT tenant_id, email FROM users WHERE id = $1', [t.user_id]);
    createNotification({
      userId: t.user_id, tenantId: u.rows[0]?.tenant_id, type: 'support',
      title: `Support replied: ${t.subject}`, message: response.slice(0, 240), actionUrl: '/business/support', resolveRoute: false
    }).catch(() => {});
    if (isEmailConfigured() && u.rows[0]?.email) {
      sendMail({ to: u.rows[0].email, subject: `Re: ${t.subject}`, text: `${response}\n\n— Itiyum Support` }).catch(() => {});
    }
  }
  res.json({ ticket: t });
}));

// ============================================================ FEATURE OVERSIGHT
router.get('/integrations', wrap(async (req, res) => {
  const [hooks, keys, campaigns] = await Promise.all([
    pool.query(`SELECT w.id, w.url, w.events, w.is_active, w.consecutive_failures, w.last_delivery_at, w.created_at, u.email
                FROM webhooks w JOIN users u ON u.id = w.user_id ORDER BY w.created_at DESC LIMIT 300`),
    pool.query(`SELECT ak.user_id, ak.key_prefix, ak.created_at, ak.last_used_at, ak.revoked_at, u.email
                FROM api_keys ak JOIN users u ON u.id = ak.user_id WHERE ak.key_hash IS NOT NULL ORDER BY ak.created_at DESC LIMIT 300`),
    pool.query(`SELECT c.id, c.subject, c.status, c.recipients, c.sent_count, c.failed_count, c.created_at, c.sent_at, b.business_name
                FROM email_campaigns c JOIN businesses b ON b.id = c.business_id ORDER BY c.created_at DESC LIMIT 200`)
  ]);
  res.json({ webhooks: hooks.rows, api_keys: keys.rows, campaigns: campaigns.rows });
}));

router.post('/integrations/webhooks/:id/disable', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid webhook' });
  const { rowCount } = await pool.query('UPDATE webhooks SET is_active = false WHERE id = $1', [req.params.id]);
  res.json({ disabled: rowCount > 0 });
}));

router.post('/integrations/api-keys/:userId/revoke', wrap(async (req, res) => {
  if (!UUID_RE.test(req.params.userId)) return res.status(400).json({ error: 'Invalid user' });
  const { rowCount } = await pool.query('UPDATE api_keys SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [req.params.userId]);
  res.json({ revoked: rowCount > 0 });
}));

module.exports = router;
module.exports.FEATURE_KEYS = FEATURE_KEYS;
