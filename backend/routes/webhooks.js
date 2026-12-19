const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const https = require('https');
const { authenticateToken } = require('../middleware/auth');
const { requireFeature } = require('../middleware/featureGuard');
const { assertPublicHttpsUrl } = require('../utils/safeUrl');
const MAX_WEBHOOKS_PER_USER = 20;

const EVENTS = ['booking.created', 'booking.updated', 'booking.cancelled', 'review.created', 'order.created'];

/**
 * GET /api/webhooks - list the caller's webhooks (Enterprise feature)
 */
router.get('/', authenticateToken, requireFeature('customIntegrations'), async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, url, events, is_active, created_at FROM webhooks WHERE user_id = $1 AND tenant_id = $2 ORDER BY created_at DESC',
      [req.user.userId, req.user.tenant_id]);
    res.json({ webhooks: result.rows });
  } catch (error) {
    console.error('Error listing webhooks:', error);
    res.status(500).json({ error: 'Failed to list webhooks' });
  }
});

/**
 * POST /api/webhooks - register a webhook (Enterprise feature)
 */
router.post('/', authenticateToken, requireFeature('customIntegrations'), async (req, res) => {
  try {
    const { url, events } = req.body;
    if (typeof url !== 'string' || url.length > 2048) {
      return res.status(400).json({ error: 'A valid webhook URL is required' });
    }
    // SECURITY (SSRF): only public https endpoints; never internal/private addresses
    try {
      await assertPublicHttpsUrl(url);
    } catch (e) {
      return res.status(400).json({ error: `Webhook URL rejected: ${e.message}` });
    }
    const count = await pool.query('SELECT COUNT(*)::int AS n FROM webhooks WHERE user_id = $1', [req.user.userId]);
    if (count.rows[0].n >= MAX_WEBHOOKS_PER_USER) {
      return res.status(400).json({ error: `You can register at most ${MAX_WEBHOOKS_PER_USER} webhooks` });
    }
    const evts = Array.isArray(events) && events.length ? events.filter((e) => EVENTS.includes(e)) : EVENTS;
    if (evts.length === 0) {
      return res.status(400).json({ error: `No valid events selected (${EVENTS.join(', ')})` });
    }

    const result = await pool.query(`
      INSERT INTO webhooks (user_id, tenant_id, url, events, is_active)
      VALUES ($1, $2, $3, $4::jsonb, true)
      RETURNING *
    `, [req.user.userId, req.user.tenant_id, url, JSON.stringify(evts)]);

    res.status(201).json({ webhook: result.rows[0] });
  } catch (error) {
    console.error('Error creating webhook:', error);
    res.status(500).json({ error: 'Failed to create webhook' });
  }
});

/**
 * POST /api/webhooks/:id/test - send a test event to a webhook (Enterprise feature)
 */
router.post('/:id/test', authenticateToken, requireFeature('customIntegrations'), async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM webhooks WHERE id = $1 AND user_id = $2 AND tenant_id = $3',
      [req.params.id, req.user.userId, req.user.tenant_id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Webhook not found' });
    }
    const wh = result.rows[0];
    const payload = JSON.stringify({ event: 'test', timestamp: new Date().toISOString(), data: { message: 'This is a test event from Itiyum' } });

    // Re-validate at send time (DNS may have changed) and pin the vetted IP so the
    // request cannot be rebound to an internal address.
    let target;
    try {
      target = await assertPublicHttpsUrl(wh.url);
    } catch (e) {
      return res.status(400).json({ error: `Webhook URL rejected: ${e.message}` });
    }
    const { url, address } = target;
    const reqOptions = {
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method: 'POST',
      servername: url.hostname,
      lookup: (_host, opts, cb) => {
        const family = address.includes(':') ? 6 : 4;
        return opts && opts.all ? cb(null, [{ address, family }]) : cb(null, address, family);
      },
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Itiyum-Webhooks/1.0',
        'X-Itiyum-Event': 'test'
      },
    };
    const mod = https;

    await new Promise((resolve) => {
      const r = mod.request(reqOptions, (resp) => { resp.resume(); resp.on('end', () => resolve(resp.statusCode)); });
      r.on('error', (e) => resolve('ERR: ' + e.message));
      r.setTimeout(10000, () => { r.destroy(); resolve('timeout'); });
      r.write(payload); r.end();
    });

    res.json({ message: 'Test event sent', webhookId: wh.id });
  } catch (error) {
    console.error('Error testing webhook:', error);
    res.status(500).json({ error: 'Failed to test webhook' });
  }
});

/**
 * DELETE /api/webhooks/:id (Enterprise feature)
 */
router.delete('/:id', authenticateToken, requireFeature('customIntegrations'), async (req, res) => {
  try {
    const result = await pool.query('DELETE FROM webhooks WHERE id = $1 AND user_id = $2 AND tenant_id = $3 RETURNING id',
      [req.params.id, req.user.userId, req.user.tenant_id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Webhook not found' });
    res.json({ message: 'Webhook deleted' });
  } catch (error) {
    console.error('Error deleting webhook:', error);
    res.status(500).json({ error: 'Failed to delete webhook' });
  }
});

module.exports = router;
