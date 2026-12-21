/**
 * Links without an Itiyum account (mounted at /api/delivery).
 *
 *   GET  /driver/:token              the driver's job: pick-up, drop-off, cash to collect
 *   POST /driver/:token/status       { status: picked_up|on_the_way|delivered|failed, note }
 *   POST /driver/:token/location     { lat, lng } while carrying the order
 *   GET  /track/:token               the diner's tracking view
 *
 * Tokens are 40 random hex characters; a changed driver gets a new link.
 */
const express = require('express');
const rateLimit = require('express-rate-limit');
const pool = require('../config/database');
const tracking = require('../services/delivery/tracking');
require('../services/payments/purposes');

const router = express.Router();
const TOKEN_RE = /^[0-9a-f]{40}$/;
const limiter = rateLimit({ windowMs: 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false });
router.use(limiter, (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
const fail = (res, e) => {
  if (e.status && e.status < 500) return res.status(e.status).json({ error: e.message });
  console.error('Delivery link error', e.message);
  res.status(500).json({ error: 'Request failed' });
};
const valid = (req, res, next) => (TOKEN_RE.test(req.params.token) ? next() : res.status(404).json({ error: 'This link is not valid' }));

router.get('/driver/:token', valid, async (req, res) => {
  try {
    const job = await tracking.forDriver(req.params.token);
    if (!job) return res.status(404).json({ error: 'This delivery link has expired' });
    res.json({ job });
  } catch (e) { fail(res, e); }
});

router.post('/driver/:token/status', valid, async (req, res) => {
  try {
    const status = req.body?.status;
    if (!['picked_up', 'on_the_way', 'delivered', 'failed'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
    const { rows } = await pool.query(`SELECT id FROM deliveries WHERE driver_token = $1 AND driver_id IS NOT NULL`, [req.params.token]);
    if (!rows[0]) return res.status(404).json({ error: 'This delivery link has expired' });
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 300) || null : null;
    if (status === 'failed' && !note) return res.status(400).json({ error: 'Say what went wrong' });
    await tracking.setStatus(rows[0].id, status, { actor: 'driver', note });
    res.json({ job: await tracking.forDriver(req.params.token) });
  } catch (e) { fail(res, e); }
});

router.post('/driver/:token/location', valid, async (req, res) => {
  try {
    await tracking.location(req.params.token, Number(req.body?.lat), Number(req.body?.lng));
    res.json({ ok: true });
  } catch (e) { fail(res, e); }
});

router.get('/track/:token', valid, async (req, res) => {
  try {
    const view = await tracking.forDiner(req.params.token);
    if (!view) return res.status(404).json({ error: 'Tracking not found' });
    res.json({ tracking: view });
  } catch (e) { fail(res, e); }
});

module.exports = router;
