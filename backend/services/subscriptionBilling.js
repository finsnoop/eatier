/**
 * Subscription lifecycle: quotes, activation after payment, scheduled downgrades,
 * expiry, renewal reminders and admin overrides. Every change is written to
 * subscription_events so admins can audit who changed what and when.
 *
 * Rules (agreed with the business):
 *  - Upgrades take effect immediately after payment. The unused value of the current
 *    paid period is credited against the new plan's price.
 *  - Downgrades (including to a free plan) take effect at the end of the paid period.
 *  - When a paid period ends without renewal the plan expires: features pause, the
 *    venue stays listed. Renewing (paying again) reactivates it.
 */
const pool = require('../config/database');
const { clearEntitlementCache } = require('./subscriptionService');

const DAY = 86400000;
const round2 = (n) => Math.round(n * 100) / 100;
const CYCLES = ['monthly', 'yearly'];

async function resolvePlan(planIdOrCode) {
  const { rows } = await pool.query(`
    SELECT sp.* FROM subscription_plans sp JOIN tenants t ON t.id = sp.tenant_id
    WHERE t.slug = 'itiyum' AND sp.is_active AND (sp.plan_code = $1 OR sp.id::text = $1) LIMIT 1`,
    [String(planIdOrCode || '')]);
  return rows[0] || null;
}

const priceOf = (plan, cycle) => parseFloat(cycle === 'yearly' ? plan.yearly_price : plan.monthly_price) || 0;
const monthlyEquivalent = (plan, cycle) => (cycle === 'yearly' ? priceOf(plan, 'yearly') / 12 : priceOf(plan, 'monthly'));
const periodEnd = (from, cycle) => {
  const d = new Date(from);
  if (cycle === 'yearly') d.setFullYear(d.getFullYear() + 1); else d.setMonth(d.getMonth() + 1);
  return d;
};

async function currentSubscription(userId, db = pool) {
  const { rows } = await db.query(`
    SELECT us.*, sp.name AS plan_name, sp.monthly_price, sp.yearly_price, sp.user_type
    FROM user_subscriptions us JOIN subscription_plans sp ON sp.id = us.plan_id
    WHERE us.user_id = $1`, [userId]);
  return rows[0] || null;
}

const isRunning = (sub) => !!sub && sub.status === 'active' && (!sub.end_date || new Date(sub.end_date) > new Date());

async function logEvent(db, userId, event, fromPlan, toPlan, actorId, details = {}) {
  await db.query(
    `INSERT INTO subscription_events (user_id, event, from_plan_id, to_plan_id, actor_id, details) VALUES ($1, $2, $3, $4, $5, $6)`,
    [userId, event, fromPlan || null, toPlan || null, actorId || null, JSON.stringify(details)]);
}

/**
 * What changing to `plan` on `cycle` would mean for this user right now.
 * action: subscribe | renew | upgrade | downgrade | switch_free | current
 */
async function quote(userId, plan, cycle) {
  if (!CYCLES.includes(cycle)) cycle = 'monthly';
  const sub = await currentSubscription(userId);
  const price = priceOf(plan, cycle);
  const running = isRunning(sub);
  const paidRunning = running && parseFloat(sub.current_price || 0) > 0;

  if (sub && running && sub.plan_id === plan.id && sub.billing_cycle === cycle) {
    if (price <= 0) return { action: 'current', amountDue: 0, credit: 0, effectiveAt: null, price };
    return { action: 'renew', amountDue: price, credit: 0, effectiveAt: sub.end_date, price,
      newEndDate: periodEnd(sub.end_date && new Date(sub.end_date) > new Date() ? sub.end_date : new Date(), cycle) };
  }
  // Compare by list price so complimentary (admin-granted) plans behave like paid ones;
  // the credit for an upgrade is still based on what was actually paid (current_price).
  const currentPlan = sub ? { monthly_price: sub.monthly_price, yearly_price: sub.yearly_price } : null;
  const currentValue = running ? monthlyEquivalent(currentPlan, sub.billing_cycle) : 0;
  if (price <= 0) {
    return running && currentValue > 0 && sub.end_date
      ? { action: 'downgrade', amountDue: 0, credit: 0, effectiveAt: sub.end_date, price }
      : { action: 'switch_free', amountDue: 0, credit: 0, effectiveAt: new Date(), price };
  }
  if (!running) {
    return { action: 'subscribe', amountDue: price, credit: 0, effectiveAt: new Date(), price, newEndDate: periodEnd(new Date(), cycle) };
  }
  if (monthlyEquivalent(plan, cycle) > currentValue + 0.001) {
    let credit = 0;
    if (paidRunning && sub.end_date) {
      const start = new Date(sub.start_date || Date.now()).getTime();
      const end = new Date(sub.end_date).getTime();
      const remaining = Math.max(0, end - Date.now());
      const total = Math.max(DAY, end - start);
      credit = round2(parseFloat(sub.current_price || 0) * (remaining / total));
    }
    return { action: 'upgrade', amountDue: round2(Math.max(0, price - credit)), credit, effectiveAt: new Date(), price,
      newEndDate: periodEnd(new Date(), cycle) };
  }
  return { action: 'downgrade', amountDue: 0, credit: 0, effectiveAt: sub.end_date || new Date(), price };
}

/** Activate a plan after a confirmed payment (Zapper webhook/verify or admin-confirmed EFT). */
async function activatePaidPlan({ userId, tenantId, planId, cycle, amountPaid, reference, actorId = null }) {
  const plan = await resolvePlan(planId);
  if (!plan) throw new Error('Plan not found for activation');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`sub:${userId}`]);
    const sub = await currentSubscription(userId, client);
    const renewSame = isRunning(sub) && sub.plan_id === plan.id && sub.billing_cycle === cycle;
    const start = renewSame ? new Date(sub.start_date) : new Date();
    const end = renewSame ? periodEnd(new Date(sub.end_date) > new Date() ? sub.end_date : new Date(), cycle) : periodEnd(new Date(), cycle);
    const { rows } = await client.query(`
      INSERT INTO user_subscriptions (tenant_id, user_id, plan_id, status, billing_cycle, current_price, start_date, end_date,
                                      next_billing_date, payment_reference, pending_plan_id, pending_change_at, pending_billing_cycle, renewal_reminder_sent_at)
      VALUES ($1, $2, $3, 'active', $4, $5, $6, $7, $7, $8, NULL, NULL, NULL, NULL)
      ON CONFLICT (user_id) DO UPDATE SET
        plan_id = EXCLUDED.plan_id, status = 'active', billing_cycle = EXCLUDED.billing_cycle,
        current_price = EXCLUDED.current_price, start_date = EXCLUDED.start_date, end_date = EXCLUDED.end_date,
        next_billing_date = EXCLUDED.next_billing_date, payment_reference = EXCLUDED.payment_reference,
        pending_plan_id = NULL, pending_change_at = NULL, pending_billing_cycle = NULL, renewal_reminder_sent_at = NULL,
        cancelled_at = NULL, updated_at = NOW()
      RETURNING id`,
      [tenantId || plan.tenant_id, userId, plan.id, cycle, priceOf(plan, cycle), start, end, reference || null]);
    const event = !sub ? 'subscribed' : renewSame ? 'renewed' : (isRunning(sub) ? 'upgraded' : 'resubscribed');
    await logEvent(client, userId, event, sub?.plan_id, plan.id, actorId, { cycle, amountPaid, reference });
    await client.query('COMMIT');
    clearEntitlementCache(userId);
    return { subscriptionId: rows[0].id, event, endDate: end };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Downgrade / switch to free: immediate when nothing paid is running, else at period end. */
async function scheduleChange({ userId, tenantId, plan, cycle, actorId = null }) {
  const q = await quote(userId, plan, cycle);
  if (!['downgrade', 'switch_free'].includes(q.action)) {
    const err = new Error(q.action === 'current' ? 'You are already on this plan' : 'This change needs a payment');
    err.status = q.action === 'current' ? 409 : 402;
    err.quote = q;
    throw err;
  }
  const sub = await currentSubscription(userId);
  if (q.action === 'switch_free') {
    await pool.query(`
      INSERT INTO user_subscriptions (tenant_id, user_id, plan_id, status, billing_cycle, current_price, start_date, end_date, next_billing_date)
      VALUES ($1, $2, $3, 'active', $4, 0, NOW(), NULL, NULL)
      ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active', billing_cycle = EXCLUDED.billing_cycle,
        current_price = 0, start_date = NOW(), end_date = NULL, next_billing_date = NULL,
        pending_plan_id = NULL, pending_change_at = NULL, pending_billing_cycle = NULL, updated_at = NOW()`,
      [tenantId || plan.tenant_id, userId, plan.id, cycle]);
    await logEvent(pool, userId, 'switched_free', sub?.plan_id, plan.id, actorId, { cycle });
    clearEntitlementCache(userId);
    return { scheduled: false, effectiveAt: new Date(), quote: q };
  }
  await pool.query(`
    UPDATE user_subscriptions SET pending_plan_id = $2, pending_billing_cycle = $3, pending_change_at = COALESCE(end_date, NOW()), updated_at = NOW()
    WHERE user_id = $1`, [userId, plan.id, cycle]);
  await logEvent(pool, userId, 'downgrade_scheduled', sub?.plan_id, plan.id, actorId, { cycle, effectiveAt: q.effectiveAt });
  clearEntitlementCache(userId);
  return { scheduled: true, effectiveAt: q.effectiveAt, quote: q };
}

async function cancelPendingChange(userId, actorId = null) {
  const { rows } = await pool.query(`
    UPDATE user_subscriptions SET pending_plan_id = NULL, pending_billing_cycle = NULL, pending_change_at = NULL, updated_at = NOW()
    WHERE user_id = $1 AND pending_plan_id IS NOT NULL RETURNING plan_id`, [userId]);
  if (rows.length) await logEvent(pool, userId, 'downgrade_cancelled', rows[0].plan_id, null, actorId);
  clearEntitlementCache(userId);
  return rows.length > 0;
}

/** Admin: put a user on any plan/status directly (complimentary, correction, suspension). */
async function adminSetSubscription({ userId, plan, cycle = 'monthly', status = 'active', endDate = null, actorId, note }) {
  const sub = await currentSubscription(userId);
  const { rows: [u] } = await pool.query('SELECT tenant_id FROM users WHERE id = $1', [userId]);
  if (!u) { const e = new Error('User not found'); e.status = 404; throw e; }
  const end = endDate ? new Date(endDate) : (priceOf(plan, cycle) > 0 ? periodEnd(new Date(), cycle) : null);
  await pool.query(`
    INSERT INTO user_subscriptions (tenant_id, user_id, plan_id, status, billing_cycle, current_price, start_date, end_date, next_billing_date)
    VALUES ($1, $2, $3, $4, $5, $6, NOW(), $7, $7)
    ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = EXCLUDED.status, billing_cycle = EXCLUDED.billing_cycle,
      current_price = EXCLUDED.current_price, start_date = NOW(), end_date = EXCLUDED.end_date, next_billing_date = EXCLUDED.end_date,
      pending_plan_id = NULL, pending_change_at = NULL, pending_billing_cycle = NULL, updated_at = NOW()`,
    [u.tenant_id, userId, plan.id, status, cycle, 0, end]);
  await logEvent(pool, userId, 'admin_change', sub?.plan_id, plan.id, actorId, { cycle, status, endDate: end, note: note || null });
  clearEntitlementCache(userId);
}

async function notify(db, userId, title, message) {
  try {
    await db.query(`
      INSERT INTO notifications (user_id, tenant_id, type, title, message)
      SELECT id, tenant_id, 'subscription', $2, $3 FROM users WHERE id = $1`, [userId, title, message]);
  } catch (_) { /* notifications are best-effort */ }
}

/**
 * Periodic job: apply scheduled downgrades, expire lapsed plans, send renewal reminders.
 * Guarded by an advisory lock so several API instances never process the same row twice.
 */
async function runLifecycle() {
  const client = await pool.connect();
  const summary = { applied: 0, expired: 0, reminded: 0 };
  try {
    const { rows: [lock] } = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', ['subscription-lifecycle']);
    if (!lock.ok) return summary;
    try {
      // 1) scheduled downgrades whose time has come
      const due = await client.query(`
        SELECT us.user_id, us.plan_id, us.pending_plan_id, us.pending_billing_cycle, sp.monthly_price, sp.yearly_price, sp.name
        FROM user_subscriptions us JOIN subscription_plans sp ON sp.id = us.pending_plan_id
        WHERE us.pending_plan_id IS NOT NULL AND us.pending_change_at <= NOW()`);
      for (const r of due.rows) {
        const cycle = r.pending_billing_cycle || 'monthly';
        const free = priceOf(r, cycle) <= 0;
        await client.query(`
          UPDATE user_subscriptions SET plan_id = pending_plan_id, billing_cycle = $2,
            status = $3, current_price = $4, start_date = NOW(), end_date = NULL, next_billing_date = NULL,
            pending_plan_id = NULL, pending_change_at = NULL, pending_billing_cycle = NULL, updated_at = NOW()
          WHERE user_id = $1`, [r.user_id, cycle, free ? 'active' : 'expired', free ? 0 : priceOf(r, cycle)]);
        await logEvent(client, r.user_id, 'downgraded', r.plan_id, r.pending_plan_id, null, { cycle, awaitingPayment: !free });
        await notify(client, r.user_id, `Your plan is now ${r.name}`,
          free ? `Your scheduled change to ${r.name} is complete.` : `Your plan changed to ${r.name}. Pay for the new plan to keep its features active.`);
        clearEntitlementCache(r.user_id);
        summary.applied++;
      }
      // 2) paid periods that ended without renewal
      const lapsed = await client.query(`
        UPDATE user_subscriptions SET status = 'expired', updated_at = NOW()
        WHERE status = 'active' AND end_date IS NOT NULL AND end_date <= NOW()
        RETURNING user_id, plan_id`);
      for (const r of lapsed.rows) {
        await logEvent(client, r.user_id, 'expired', r.plan_id, null, null);
        await notify(client, r.user_id, 'Your plan has ended', 'Your venue is now on the Free plan: your listing, menu and online ordering continue. Renew to switch your paid features back on.');
        clearEntitlementCache(r.user_id);
        summary.expired++;
      }
      // 3) renewal reminders 3 days before the end of a paid period
      const soon = await client.query(`
        UPDATE user_subscriptions SET renewal_reminder_sent_at = NOW()
        WHERE status = 'active' AND current_price > 0 AND pending_plan_id IS NULL AND renewal_reminder_sent_at IS NULL
          AND end_date BETWEEN NOW() AND NOW() + INTERVAL '3 days'
        RETURNING user_id, end_date`);
      for (const r of soon.rows) {
        await notify(client, r.user_id, 'Your plan renews soon',
          `Your current period ends on ${new Date(r.end_date).toDateString()}. Renew to keep your features running.`);
        summary.reminded++;
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', ['subscription-lifecycle']);
    }
    return summary;
  } finally {
    client.release();
  }
}

module.exports = {
  resolvePlan, quote, activatePaidPlan, scheduleChange, cancelPendingChange, adminSetSubscription,
  runLifecycle, currentSubscription, priceOf, logEvent
};
