/**
 * Custom Integrations (Enterprise): webhook endpoints that receive signed events.
 * See services/webhookDispatcher.js for the delivery format and signature.
 */
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const pool = require('../config/database');
const { authenticateToken } = require('../middleware/auth');
const { requireFeature } = require('../middleware/featureGuard');
const { assertPublicHttpsUrl } = require('../utils/safeUrl');
const { deliver, EVENTS } = require('../services/webhookDispatcher');

const MAX_WEBHOOKS_PER_USER = 20;
const SUBSCRIBABLE = EVENTS.filter((e) => e !== 'test');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const newSecret = () => `whsec_${crypto.randomBytes(24).toString('hex')}`;

router.use(authenticateToken);

router.get('/events', (req, res) => res.json({ events: SUBSCRIBABLE }));

router.get('/', requireFeature('customIntegrations'), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT w.id, w.url, w.events, w.is_active, w.created_at, w.last_delivery_at, w.consecutive_failures,
              LEFT(w.secret, 10) || '…' AS secret_hint,
              (SELECT json_agg(d ORDER BY d.created_at DESC) FROM (
                 SELECT event, attempt, status_code, success, error, created_at FROM webhook_deliveries
                 WHERE webhook_id = w.id ORDER BY created_at DESC LIMIT 10) d) AS recent_deliveries
       FROM webhooks w WHERE w.user_id = $1 ORDER BY w.created_at DESC`, [req.user.userId]);
    res.json({ webhooks: rows, events: SUBSCRIBABLE });
  } catch (error) {
    console.error('Error listing webhooks:', error.message);
    res.status(500).json({ error: 'Failed to list webhooks' });
  }
});

router.post('/', requireFeature('customIntegrations'), async (req, res) => {
  try {
    const { url, events } = req.body || {};
    if (typeof url !== 'string' || url.length > 2048) {
      return res.status(400).json({ error: 'A valid webhook URL is required' });
    }
    try {
      await assertPublicHttpsUrl(url);
    } catch (e) {
      return res.status(400).json({ error: `Webhook URL rejected: ${e.message}` });
    }
    const count = await pool.query('SELECT COUNT(*)::int AS n FROM webhooks WHERE user_id = $1', [req.user.userId]);
    if (count.rows[0].n >= MAX_WEBHOOKS_PER_USER) {
      return res.status(400).json({ error: `You can register at most ${MAX_WEBHOOKS_PER_USER} webhooks` });
    }
    const evts = Array.isArray(events) && events.length ? [...new Set(events.filter((e) => SUBSCRIBABLE.includes(e)))] : SUBSCRIBABLE;
    if (evts.length === 0) return res.status(400).json({ error: `No valid events selected (${SUBSCRIBABLE.join(', ')})` });
    const secret = newSecret();
    const { rows } = await pool.query(
      `INSERT INTO webhooks (user_id, tenant_id, url, events, is_active, secret)
       VALUES ($1, $2, $3, $4::jsonb, true, $5) RETURNING id, url, events, is_active, created_at`,
      [req.user.userId, req.user.tenant_id || null, url, JSON.stringify(evts), secret]);
    res.status(201).json({ webhook: rows[0], secret, message: 'Store this signing secret now: it will not be shown again.' });
  } catch (error) {
    console.error('Error creating webhook:', error.message);
    res.status(500).json({ error: 'Failed to create webhook' });
  }
});

router.patch('/:id', requireFeature('customIntegrations'), async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid webhook' });
  try {
    const sets = [];
    const params = [req.params.id, req.user.userId];
    if (typeof req.body?.is_active === 'boolean') { params.push(req.body.is_active); sets.push(`is_active = $${params.length}`, 'consecutive_failures = 0'); }
    if (Array.isArray(req.body?.events)) {
      const evts = [...new Set(req.body.events.filter((e) => SUBSCRIBABLE.includes(e)))];
      if (!evts.length) return res.status(400).json({ error: 'Choose at least one event' });
      params.push(JSON.stringify(evts)); sets.push(`events = $${params.length}::jsonb`);
    }
    let secret = null;
    if (req.body?.rotate_secret === true) { secret = newSecret(); params.push(secret); sets.push(`secret = $${params.length}`); }
    if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });
    const { rows } = await pool.query(
      `UPDATE webhooks SET ${sets.join(', ')} WHERE id = $1 AND user_id = $2 RETURNING id, url, events, is_active`, params);
    if (!rows[0]) return res.status(404).json({ error: 'Webhook not found' });
    res.json({ webhook: rows[0], ...(secret ? { secret } : {}) });
  } catch (error) {
    console.error('Error updating webhook:', error.message);
    res.status(500).json({ error: 'Failed to update webhook' });
  }
});

router.post('/:id/test', requireFeature('customIntegrations'), async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid webhook' });
  try {
    const { rows } = await pool.query('SELECT id, url, secret FROM webhooks WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.userId]);
    if (!rows[0]) return res.status(404).json({ error: 'Webhook not found' });
    const result = await deliver(rows[0], 'test', { message: 'This is a test event from Itiyum' });
    res.json({ delivered: result.ok, status: result.status, error: result.error || null });
  } catch (error) {
    console.error('Error testing webhook:', error.message);
    res.status(500).json({ error: 'Failed to test webhook' });
  }
});

// Deleting is always allowed (even after a downgrade)
router.delete('/:id', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid webhook' });
  try {
    const { rows } = await pool.query('DELETE FROM webhooks WHERE id = $1 AND user_id = $2 RETURNING id',
      [req.params.id, req.user.userId]);
    if (!rows[0]) return res.status(404).json({ error: 'Webhook not found' });
    res.json({ message: 'Webhook deleted' });
  } catch (error) {
    console.error('Error deleting webhook:', error.message);
    res.status(500).json({ error: 'Failed to delete webhook' });
  }
});

module.exports = router;
