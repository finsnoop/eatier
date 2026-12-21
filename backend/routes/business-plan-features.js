/**
 * Business-owner features that come with a paid plan:
 *   /locations   Multi-location support (max_locations)
 *   /orders      Online Ordering: incoming orders and status updates
 *   /loyalty     Loyalty Program: stamp card settings, members, redemption
 *   /brand       Social Media Integration (links) + Custom Branding (colour, logo)
 *   /marketing   Email Marketing: opted-in subscribers and campaigns
 * Every handler works on the venue selected in the dashboard (X-Business-Id),
 * and ownership is always enforced with owner_id = the caller.
 */
const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken, requireBusinessOwner } = require('../middleware/auth');
const { requireFeature } = require('../middleware/featureGuard');
const { activeBusinessOrder } = require('../utils/activeBusiness');
const orderPayments = require('../services/payments/orderPayments');
const { getUserPlanLimits, isLimitReached, hasFeature, clearEntitlementCache } = require('../services/subscriptionService');
const loyalty = require('../services/loyaltyService');
const marketing = require('../services/marketingService');
const webhooks = require('../services/webhookDispatcher');
const { createNotification } = require('../utils/notificationHelper');

router.use(authenticateToken, requireBusinessOwner);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function activeBusiness(req) {
  const { rows } = await pool.query(
    `SELECT id, business_name, slug, tenant_id, social_links, brand_color, brand_logo_url
     FROM businesses WHERE owner_id = $1 AND COALESCE(account_status, 'active') <> 'deleted'
     ${activeBusinessOrder(req)} LIMIT 1`, [req.user.userId]);
  return rows[0] || null;
}

function withBusiness(handler) {
  return async (req, res) => {
    try {
      const business = await activeBusiness(req);
      if (!business) return res.status(404).json({ code: 'BUSINESS_PROFILE_MISSING', error: 'Create your business profile first' });
      return await handler(req, res, business);
    } catch (e) {
      console.error('Plan feature error', req.method, req.path, e.message);
      if (e.code === '22P02') return res.status(400).json({ error: 'Invalid identifier' });
      return res.status(500).json({ error: 'Request failed' });
    }
  };
}

// ============================================================ LOCATIONS

router.get('/locations', async (req, res) => {
  try {
    const limits = await getUserPlanLimits(req.user.userId);
    const { rows } = await pool.query(
      `SELECT id, business_name, slug, city, address, account_status, created_at
       FROM businesses WHERE owner_id = $1 AND COALESCE(account_status, 'active') <> 'deleted'
       ORDER BY created_at ASC`, [req.user.userId]);
    res.json({
      locations: rows,
      max_locations: limits.max_locations,
      can_add: !isLimitReached(limits.max_locations, rows.length),
      plan_name: limits.plan_name
    });
  } catch (e) {
    console.error('List locations failed', e.message);
    res.status(500).json({ error: 'Could not load your locations' });
  }
});

router.post('/locations', async (req, res) => {
  const field = (k) => (typeof req.body?.[k] === 'string' ? req.body[k].trim() : '');
  const name = field('name');
  const city = field('city');
  const address = field('address');
  const phone = field('phone');
  if (!name || name.length > 120 || city.length > 80 || address.length > 200 ||
      (phone && !/^[+0-9 ()-]{7,20}$/.test(phone))) {
    return res.status(400).json({ error: 'Check the venue name, city, address and phone.' });
  }
  let client;
  try {
    const limits = await getUserPlanLimits(req.user.userId);
    client = await pool.connect();
    await client.query('BEGIN');
    const owner = await client.query('SELECT email, tenant_id FROM users WHERE id = $1 FOR UPDATE', [req.user.userId]);
    const current = await client.query(
      `SELECT * FROM businesses WHERE owner_id = $1 AND COALESCE(account_status, 'active') <> 'deleted' ORDER BY created_at ASC`,
      [req.user.userId]);
    if (current.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Create your first business profile before adding locations.' });
    }
    if (isLimitReached(limits.max_locations, current.rows.length)) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        error: limits.max_locations > 1
          ? `Your plan (${limits.plan_name}) allows ${limits.max_locations} locations. Upgrade to add more.`
          : `Your plan (${limits.plan_name}) includes one location. Upgrade to Professional for multi-location support.`,
        requiredFeature: 'multiLocation',
        plan: limits.plan_name
      });
    }
    const first = current.rows[0];
    const { rows } = await client.query(
      `INSERT INTO businesses (owner_id, tenant_id, business_name, business_type, email, phone, country, city, address,
                               account_status, price_range, slug)
       VALUES ($1, $2, $3::text, $4, $5, $6, $7, $8::text, $9, 'active', $10,
         COALESCE(NULLIF(generate_business_slug($3::text, NULLIF($8::text, ''), gen_random_uuid()), ''), gen_random_uuid()::text))
       RETURNING id, business_name, slug, city, address`,
      [req.user.userId, first.tenant_id || owner.rows[0].tenant_id, name, first.business_type || 'restaurant',
        owner.rows[0].email, phone || first.phone, first.country, city || null, address || null,
        first.price_range || null]);
    await client.query('COMMIT');
    clearEntitlementCache(req.user.userId);
    res.status(201).json({ location: rows[0] });
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('Add location failed', e.code, e.message);
    res.status(500).json({ error: 'Could not add the location' });
  } finally {
    client?.release();
  }
});

// ============================================================ ONLINE ORDERS

const ORDER_FLOW = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['preparing', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['delivered', 'completed'],
  delivered: ['completed'],
  completed: [],
  cancelled: []
};

router.get('/orders', requireFeature('onlineOrdering'), withBusiness(async (req, res, business) => {
  const status = typeof req.query.status === 'string' && ORDER_FLOW[req.query.status] ? req.query.status : null;
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
  const params = [business.id];
  let where = 'o.business_id = $1';
  if (status) { params.push(status); where += ` AND o.status = $${params.length}`; }
  const { rows } = await pool.query(
    `SELECT o.id, o.order_number, o.status, o.order_type, o.items, o.subtotal, o.delivery_fee, o.discount_amount,
            o.total_amount, o.payment_method, o.payment_status, o.delivery_address, o.delivery_instructions,
            o.created_at, o.updated_at,
            COALESCE(NULLIF(TRIM(CONCAT(u.first_name, ' ', u.last_name)), ''), o.guest_name, 'Guest') AS customer_name,
            COALESCE(u.phone, o.guest_phone) AS customer_phone
     FROM orders o LEFT JOIN users u ON u.id = o.user_id
     WHERE ${where} ORDER BY o.created_at DESC LIMIT ${limit}`, params);
  const counts = await pool.query(
    `SELECT status, COUNT(*)::int AS n FROM orders WHERE business_id = $1 GROUP BY status`, [business.id]);
  res.json({
    orders: rows,
    counts: Object.fromEntries(counts.rows.map((r) => [r.status, r.n])),
    business: { id: business.id, name: business.business_name }
  });
}));

router.patch('/orders/:id/status', requireFeature('onlineOrdering'), withBusiness(async (req, res, business) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid order' });
  const next = req.body?.status;
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 300) : null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cur = await client.query(
      `SELECT o.* FROM orders o JOIN businesses b ON b.id = o.business_id
       WHERE o.id = $1 AND b.owner_id = $2 FOR UPDATE OF o`, [req.params.id, req.user.userId]);
    const order = cur.rows[0];
    if (!order) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Order not found' }); }
    const allowed = ORDER_FLOW[order.status] || [];
    if (!allowed.includes(next)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `An order that is ${order.status} cannot move to ${next || 'that status'}.`, allowed });
    }
    const upd = await client.query(
      `UPDATE orders SET status = $2::text, updated_at = NOW(),
         actual_delivery_time = CASE WHEN $2::text IN ('delivered', 'completed') THEN COALESCE(actual_delivery_time, NOW()) ELSE actual_delivery_time END
       WHERE id = $1 RETURNING id, order_number, status, user_id, business_id, total_amount, updated_at`, [order.id, next]);
    await client.query(
      `INSERT INTO order_status_history (order_id, tenant_id, status, previous_status, changed_by, change_reason)
       VALUES ($1, $2, $3, $4, $5, $6)`, [order.id, order.tenant_id, next, order.status, req.user.userId, reason]);
    await client.query('COMMIT');
    const row = upd.rows[0];
    // Money follows the order: commission accrues on completion; a cancelled paid order is refunded.
    await orderPayments.onOrderStatus(order.id, next, req.user.userId).catch((e) => console.error('Order money step failed', order.id, e.message));

    if (order.user_id) {
      const u = await pool.query('SELECT tenant_id FROM users WHERE id = $1', [order.user_id]);
      createNotification({
        userId: order.user_id, tenantId: u.rows[0]?.tenant_id, type: 'order',
        title: `Order ${order.order_number} ${next.replace(/_/g, ' ')}`,
        message: `${business.business_name} updated your order to "${next}".`,
        actionUrl: '/user/orders', resolveRoute: false
      }).catch(() => {});
      if (next === 'completed' || next === 'delivered') {
        loyalty.recordVisit({ businessId: order.business_id, userId: order.user_id, sourceType: 'order', sourceId: order.id });
      }
    }
    webhooks.dispatch({ businessId: order.business_id, ownerId: req.user.userId, event: 'order.updated',
      payload: { order_id: row.id, order_number: row.order_number, status: row.status, previous_status: order.status, total_amount: row.total_amount } });
    res.json({ order: row });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}));

// ============================================================ LOYALTY

router.get('/loyalty', requireFeature('loyaltyProgram'), withBusiness(async (req, res, business) => {
  const program = await loyalty.getProgram(business.id);
  const stats = await pool.query(
    `SELECT COUNT(*)::int AS members, COALESCE(SUM(visits), 0)::int AS visits,
            COALESCE(SUM(rewards_available), 0)::int AS rewards_available,
            COALESCE(SUM(rewards_redeemed), 0)::int AS rewards_redeemed
     FROM loyalty_members WHERE business_id = $1`, [business.id]);
  res.json({
    program: program || { business_id: business.id, is_active: false, visits_required: 10, reward_description: 'A free main course' },
    configured: !!program,
    stats: stats.rows[0]
  });
}));

router.put('/loyalty', requireFeature('loyaltyProgram'), withBusiness(async (req, res, business) => {
  const visits = parseInt(req.body?.visits_required, 10);
  const reward = typeof req.body?.reward_description === 'string' ? req.body.reward_description.trim() : '';
  const active = req.body?.is_active !== false;
  if (!Number.isInteger(visits) || visits < 2 || visits > 50 || !reward || reward.length > 200) {
    return res.status(400).json({ error: 'Choose 2–50 visits and describe the reward (up to 200 characters).' });
  }
  const { rows } = await pool.query(
    `INSERT INTO loyalty_programs (business_id, is_active, visits_required, reward_description, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (business_id) DO UPDATE SET is_active = $2, visits_required = $3, reward_description = $4, updated_at = NOW()
     RETURNING *`, [business.id, active, visits, reward]);
  res.json({ program: rows[0] });
}));

router.get('/loyalty/members', requireFeature('loyaltyProgram'), withBusiness(async (req, res, business) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
  const params = [business.id];
  let filter = '';
  if (q) {
    params.push(`%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`);
    filter = `AND (u.email ILIKE $2 OR CONCAT(u.first_name, ' ', u.last_name) ILIKE $2)`;
  }
  const { rows } = await pool.query(
    `SELECT m.id, m.visits, m.rewards_available, m.rewards_redeemed, m.last_visit_at, m.created_at,
            TRIM(CONCAT(u.first_name, ' ', u.last_name)) AS name, u.email
     FROM loyalty_members m JOIN users u ON u.id = m.user_id
     WHERE m.business_id = $1 ${filter}
     ORDER BY m.last_visit_at DESC NULLS LAST LIMIT 200`, params);
  res.json({ members: rows });
}));

router.post('/loyalty/members/:id/redeem', requireFeature('loyaltyProgram'), withBusiness(async (req, res, business) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid member' });
  const { rows } = await pool.query(
    `UPDATE loyalty_members SET rewards_available = rewards_available - 1, rewards_redeemed = rewards_redeemed + 1
     WHERE id = $1 AND business_id = $2 AND rewards_available > 0 RETURNING *`, [req.params.id, business.id]);
  if (!rows[0]) return res.status(409).json({ error: 'This member has no reward to redeem.' });
  await pool.query(
    `INSERT INTO loyalty_events (business_id, user_id, kind, source_type) VALUES ($1, $2, 'redeem', 'manual')`,
    [business.id, rows[0].user_id]);
  res.json({ member: rows[0] });
}));

// Stamp a visit by hand (walk-in diner who has an Itiyum account)
router.post('/loyalty/stamp', requireFeature('loyaltyProgram'), withBusiness(async (req, res, business) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!email) return res.status(400).json({ error: 'Enter the diner\'s Itiyum email address.' });
  const program = await loyalty.getProgram(business.id);
  if (!program?.is_active) return res.status(409).json({ error: 'Switch your loyalty program on first.' });
  const u = await pool.query('SELECT id FROM users WHERE LOWER(email) = $1', [email]);
  if (!u.rows[0]) return res.status(404).json({ error: 'No Itiyum account uses that email.' });
  const sourceId = require('crypto').randomUUID();
  const result = await loyalty.recordVisit({ businessId: business.id, userId: u.rows[0].id, sourceType: 'manual', sourceId });
  if (!result) return res.status(409).json({ error: 'Could not add the stamp.' });
  res.json(result);
}));

// ============================================================ BRAND + SOCIAL

const SOCIAL_KEYS = ['website', 'instagram', 'facebook', 'tiktok', 'x', 'youtube', 'whatsapp'];

router.get('/brand', withBusiness(async (req, res, business) => {
  const limits = await getUserPlanLimits(req.user.userId);
  res.json({
    social_links: business.social_links || {},
    brand_color: business.brand_color,
    brand_logo_url: business.brand_logo_url,
    can_edit_social: hasFeature(limits.features, 'socialMediaIntegration'),
    can_edit_branding: hasFeature(limits.features, 'customBranding')
  });
}));

router.put('/brand/social', requireFeature('socialMediaIntegration'), withBusiness(async (req, res, business) => {
  const input = req.body?.social_links || {};
  const out = {};
  for (const key of SOCIAL_KEYS) {
    const v = typeof input[key] === 'string' ? input[key].trim() : '';
    if (!v) continue;
    if (key === 'whatsapp') {
      if (!/^\+?[0-9 ]{7,20}$/.test(v)) return res.status(400).json({ error: 'WhatsApp must be a phone number' });
      out[key] = v.replace(/\s/g, '');
      continue;
    }
    let u;
    try { u = new URL(v); } catch { return res.status(400).json({ error: `${key}: enter a full https:// link` }); }
    if (u.protocol !== 'https:' || v.length > 300) return res.status(400).json({ error: `${key}: enter a full https:// link` });
    out[key] = u.toString();
  }
  const { rows } = await pool.query('UPDATE businesses SET social_links = $2, updated_at = NOW() WHERE id = $1 RETURNING social_links',
    [business.id, JSON.stringify(out)]);
  res.json({ social_links: rows[0].social_links });
}));

router.put('/brand/style', requireFeature('customBranding'), withBusiness(async (req, res, business) => {
  const color = typeof req.body?.brand_color === 'string' ? req.body.brand_color.trim() : '';
  const logo = typeof req.body?.brand_logo_url === 'string' ? req.body.brand_logo_url.trim() : '';
  if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) return res.status(400).json({ error: 'Colour must look like #1A2B3C' });
  if (logo && !(/^\/(api\/)?uploads\/[\w./-]+$/.test(logo) || /^https:\/\/[^\s"'<>]{4,500}$/.test(logo))) {
    return res.status(400).json({ error: 'Upload the logo first, or use an https:// image link' });
  }
  const { rows } = await pool.query(
    'UPDATE businesses SET brand_color = $2, brand_logo_url = $3, updated_at = NOW() WHERE id = $1 RETURNING brand_color, brand_logo_url',
    [business.id, color || null, logo || null]);
  res.json(rows[0]);
}));

// ============================================================ EMAIL MARKETING

async function ownerBusinessIds(userId) {
  const r = await pool.query('SELECT id FROM businesses WHERE owner_id = $1', [userId]);
  return r.rows.map((x) => x.id);
}

router.get('/marketing', requireFeature('emailMarketing'), withBusiness(async (req, res, business) => {
  const limits = await getUserPlanLimits(req.user.userId);
  const [subs, campaigns, used] = await Promise.all([
    pool.query(
      `SELECT COUNT(*) FILTER (WHERE unsubscribed_at IS NULL)::int AS subscribed,
              COUNT(*) FILTER (WHERE unsubscribed_at IS NOT NULL)::int AS unsubscribed
       FROM marketing_consents WHERE business_id = $1`, [business.id]),
    pool.query(
      `SELECT id, subject, status, recipients, sent_count, failed_count, created_at, sent_at
       FROM email_campaigns WHERE business_id = $1 ORDER BY created_at DESC LIMIT 50`, [business.id]),
    marketing.sentThisMonth(await ownerBusinessIds(req.user.userId))
  ]);
  res.json({
    subscribers: subs.rows[0],
    campaigns: campaigns.rows,
    monthly_limit: marketing.monthlyLimit(limits),
    sent_this_month: used,
    email_configured: require('../services/emailService').isEmailConfigured()
  });
}));

router.get('/marketing/subscribers', requireFeature('emailMarketing'), withBusiness(async (req, res, business) => {
  const { rows } = await pool.query(
    `SELECT email, name, source, consented_at, unsubscribed_at FROM marketing_consents
     WHERE business_id = $1 ORDER BY consented_at DESC LIMIT 500`, [business.id]);
  res.json({ subscribers: rows });
}));

router.post('/marketing/campaigns', requireFeature('emailMarketing'), withBusiness(async (req, res, business) => {
  const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
  const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
  if (!subject || subject.length > 200 || !body || body.length > 20000) {
    return res.status(400).json({ error: 'Add a subject (up to 200 characters) and a message.' });
  }
  if (!require('../services/emailService').isEmailConfigured()) {
    return res.status(503).json({ error: 'Email sending is not configured on the platform yet. Contact support.' });
  }
  const limits = await getUserPlanLimits(req.user.userId);
  const cap = marketing.monthlyLimit(limits);
  const used = await marketing.sentThisMonth(await ownerBusinessIds(req.user.userId));
  const audience = await pool.query(
    'SELECT COUNT(*)::int AS n FROM marketing_consents WHERE business_id = $1 AND unsubscribed_at IS NULL', [business.id]);
  const n = audience.rows[0].n;
  if (n === 0) return res.status(409).json({ error: 'No diners have opted in to your emails yet.' });
  if (used + n > cap) {
    return res.status(429).json({ error: `This would exceed your monthly limit of ${cap} emails (${used} sent so far).` });
  }
  const { rows } = await pool.query(
    `INSERT INTO email_campaigns (business_id, created_by, subject, body, status, recipients)
     VALUES ($1, $2, $3, $4, 'sending', $5) RETURNING id, subject, status, recipients, created_at`,
    [business.id, req.user.userId, subject, body, n]);
  setImmediate(() => marketing.sendCampaign(rows[0].id).catch((e) => {
    console.error('Campaign send failed', e.message);
    pool.query(`UPDATE email_campaigns SET status = 'failed' WHERE id = $1`, [rows[0].id]).catch(() => {});
  }));
  res.status(202).json({ campaign: rows[0] });
}));

module.exports = router;
