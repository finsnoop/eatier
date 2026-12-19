/**
 * Diner-facing side of plan features:
 *   /api/loyalty/me                       my stamp cards across venues
 *   /api/loyalty/business/:businessId     a venue's program + my progress
 *   /api/marketing/subscribe              opt in to a venue's emails (explicit consent)
 *   /api/marketing/unsubscribe/:token     one-click unsubscribe (GET page + POST)
 *   /api/support/tickets                  support tickets (priority on Professional+)
 */
const express = require('express');
const rateLimit = require('express-rate-limit');
const pool = require('../config/database');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { getUserPlanLimits, hasFeature, businessHasFeature } = require('../services/subscriptionService');
const marketing = require('../services/marketingService');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false });

// ============================================================ LOYALTY (diner)
const loyaltyRouter = express.Router();

loyaltyRouter.get('/me', authenticateToken, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT m.business_id, m.visits, m.rewards_available, m.rewards_redeemed, m.last_visit_at,
              b.business_name, b.slug, p.visits_required, p.reward_description, p.is_active
       FROM loyalty_members m
       JOIN businesses b ON b.id = m.business_id
       JOIN loyalty_programs p ON p.business_id = m.business_id
       WHERE m.user_id = $1 ORDER BY m.last_visit_at DESC NULLS LAST`, [req.user.userId]);
    res.json({
      cards: rows.map((r) => ({ ...r, progress: r.visits % r.visits_required }))
    });
  } catch (e) {
    console.error('Loyalty cards failed', e.message);
    res.status(500).json({ error: 'Could not load your loyalty cards' });
  }
});

loyaltyRouter.get('/business/:businessId', optionalAuth, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.businessId)) return res.status(400).json({ error: 'Invalid business' });
    const p = await pool.query('SELECT visits_required, reward_description, is_active FROM loyalty_programs WHERE business_id = $1',
      [req.params.businessId]);
    const program = p.rows[0];
    if (!program || !program.is_active || !(await businessHasFeature(req.params.businessId, 'loyaltyProgram'))) {
      return res.json({ program: null });
    }
    let member = null;
    if (req.user?.userId) {
      const m = await pool.query(
        'SELECT visits, rewards_available, rewards_redeemed FROM loyalty_members WHERE business_id = $1 AND user_id = $2',
        [req.params.businessId, req.user.userId]);
      member = m.rows[0] ? { ...m.rows[0], progress: m.rows[0].visits % program.visits_required } : { visits: 0, rewards_available: 0, rewards_redeemed: 0, progress: 0 };
    }
    res.json({ program, member });
  } catch (e) {
    console.error('Loyalty program failed', e.message);
    res.status(500).json({ error: 'Could not load the loyalty program' });
  }
});

// ============================================================ MARKETING (diner)
const marketingRouter = express.Router();

marketingRouter.post('/subscribe', limiter, optionalAuth, async (req, res) => {
  const { businessId, email, name, consent } = req.body || {};
  if (consent !== true) return res.status(400).json({ error: 'Tick the box to agree to receive emails.' });
  if (!UUID_RE.test(String(businessId || ''))) return res.status(400).json({ error: 'Invalid business' });
  try {
    if (!(await businessHasFeature(businessId, 'emailMarketing'))) {
      return res.status(404).json({ error: 'This venue does not send newsletters.' });
    }
    const ok = await marketing.recordConsent({ businessId, email, name, userId: req.user?.userId || null, source: 'venue_page' });
    if (!ok) return res.status(400).json({ error: 'Enter a valid email address.' });
    res.json({ subscribed: true });
  } catch (e) {
    console.error('Subscribe failed', e.message);
    res.status(500).json({ error: 'Could not subscribe' });
  }
});

async function unsubscribe(token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{48}$/.test(token)) return null;
  const { rows } = await pool.query(
    `UPDATE marketing_consents c SET unsubscribed_at = COALESCE(unsubscribed_at, NOW())
     FROM businesses b WHERE b.id = c.business_id AND c.unsubscribe_token = $1
     RETURNING b.business_name`, [token]);
  return rows[0] || null;
}

function page(title, text) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title></head><body style="font-family:system-ui,Arial,sans-serif;background:#f9fafb;margin:0">
<main style="max-width:480px;margin:12vh auto;background:#fff;border-radius:12px;padding:32px;box-shadow:0 1px 3px rgba(0,0,0,.1)">
<h1 style="font-size:20px;margin:0 0 12px">${esc(title)}</h1><p style="color:#374151;line-height:1.6">${esc(text)}</p>
<p><a href="${esc(process.env.FRONTEND_URL || 'https://itiyum.com')}" style="color:#e85d04">Back to Itiyum</a></p></main></body></html>`;
}

marketingRouter.get('/unsubscribe/:token', limiter, async (req, res) => {
  try {
    const r = await unsubscribe(req.params.token);
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    if (!r) return res.status(404).type('html').send(page('Link not recognised', 'This unsubscribe link is invalid or has expired.'));
    res.type('html').send(page('You are unsubscribed', `You will no longer receive marketing emails from ${r.business_name}.`));
  } catch (e) {
    res.status(500).type('html').send(page('Something went wrong', 'Please try the link again later.'));
  }
});

// RFC 8058 one-click (mail clients POST to the List-Unsubscribe URL)
marketingRouter.post('/unsubscribe/:token', limiter, async (req, res) => {
  try {
    const r = await unsubscribe(req.params.token);
    if (!r) return res.status(404).json({ error: 'Unknown link' });
    res.json({ unsubscribed: true });
  } catch (e) {
    res.status(500).json({ error: 'Failed' });
  }
});

// ============================================================ SUPPORT
const supportRouter = express.Router();
const PRIORITY_SLA_HOURS = 4;
const STANDARD_SLA_HOURS = 48;
const CATEGORIES = ['general', 'billing', 'technical', 'account', 'listing', 'feature_request'];

supportRouter.post('/tickets', authenticateToken, limiter, async (req, res) => {
  const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  const category = CATEGORIES.includes(req.body?.category) ? req.body.category : 'general';
  if (!subject || subject.length > 200 || !message || message.length > 5000) {
    return res.status(400).json({ error: 'Add a subject (up to 200 characters) and describe the issue.' });
  }
  try {
    const limits = await getUserPlanLimits(req.user.userId);
    const priority = hasFeature(limits.features, 'prioritySupport') ? 'priority' : 'standard';
    const hours = priority === 'priority' ? PRIORITY_SLA_HOURS : STANDARD_SLA_HOURS;
    const b = await pool.query('SELECT id FROM businesses WHERE owner_id = $1 ORDER BY created_at LIMIT 1', [req.user.userId]);
    const { rows } = await pool.query(
      `INSERT INTO support_tickets (user_id, business_id, subject, message, category, priority, plan_name, due_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW() + ($8 || ' hours')::interval)
       RETURNING id, subject, category, priority, status, due_at, created_at`,
      [req.user.userId, b.rows[0]?.id || null, subject, message, category, priority, limits.plan_name, String(hours)]);
    res.status(201).json({ ticket: rows[0], response_target_hours: hours });
  } catch (e) {
    console.error('Create ticket failed', e.message);
    res.status(500).json({ error: 'Could not submit your request' });
  }
});

supportRouter.get('/tickets', authenticateToken, async (req, res) => {
  try {
    const limits = await getUserPlanLimits(req.user.userId);
    const { rows } = await pool.query(
      `SELECT id, subject, message, category, priority, status, admin_response, responded_at, due_at, created_at, updated_at
       FROM support_tickets WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`, [req.user.userId]);
    res.json({
      tickets: rows,
      priority_support: hasFeature(limits.features, 'prioritySupport'),
      response_target_hours: hasFeature(limits.features, 'prioritySupport') ? PRIORITY_SLA_HOURS : STANDARD_SLA_HOURS
    });
  } catch (e) {
    console.error('List tickets failed', e.message);
    res.status(500).json({ error: 'Could not load your requests' });
  }
});

supportRouter.post('/tickets/:id/close', authenticateToken, async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid ticket' });
  const { rows } = await pool.query(
    `UPDATE support_tickets SET status = 'closed', updated_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING id, status`,
    [req.params.id, req.user.userId]);
  if (!rows[0]) return res.status(404).json({ error: 'Ticket not found' });
  res.json({ ticket: rows[0] });
});

module.exports = { loyaltyRouter, marketingRouter, supportRouter, PRIORITY_SLA_HOURS, STANDARD_SLA_HOURS };
