const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const https = require('https');
const { authenticateToken } = require('../middleware/auth');
const { requireFeature } = require('../middleware/featureGuard');

const EVENTS = ['booking.created', 'booking.updated', 'booking.cancelled', 'review.created', 'order.created'];

/**
 * GET /api/webhooks - list the caller's webhooks (Enterprise feature)
 */
router.get('/', authenticateToken, requireFeature('customIntegrations'), async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM webhooks WHERE user_id = $1 ORDER BY created_at DESC', [req.user.userId]);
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
    if (!url || !/^https?:\/\//.test(url)) {
      return res.status(400).json({ error: 'A valid webhook URL is required' });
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
    const result = await pool.query('SELECT * FROM webhooks WHERE id = $1 AND user_id = $2', [req.params.id, req.user.userId]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Webhook not found' });
    }
    const wh = result.rows[0];
    const payload = JSON.stringify({ event: 'test', timestamp: new Date().toISOString(), data: { message: 'This is a test event from Itiyum' } });

    const url = new URL(wh.url);
    const isSecure = url.protocol === 'https:';
    const mod = isSecure ? https : require('http');
    const reqOptions = { hostname: url.hostname, port: url.port || (isSecure ? 443 : 80), path: url.pathname + url.search, method: 'POST', headers: { 'Content-Type': 'application/json' } };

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
    const result = await pool.query('DELETE FROM webhooks WHERE id = $1 AND user_id = $2 RETURNING id', [req.params.id, req.user.userId]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Webhook not found' });
    res.json({ message: 'Webhook deleted' });
  } catch (error) {
    console.error('Error deleting webhook:', error);
    res.status(500).json({ error: 'Failed to delete webhook' });
  }
});

module.exports = router;
