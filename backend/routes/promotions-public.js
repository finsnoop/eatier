/**
 * Public placements and lead requests (mounted at /api/promotions). Sponsored items are
 * always returned with sponsored: true so web and apps label them "Sponsored".
 *
 *   GET  /featured?city=           featured restaurants
 *   GET  /homepage                 homepage featured row
 *   GET  /dishes?city=             featured dishes
 *   GET  /sponsored?q=&category=&city=   at most two sponsored results for a search or category
 *   POST /click/:id                records a click (sponsored search is charged per visitor per day)
 *   GET  /unsubscribe/:token       one-click unsubscribe from marketing email and push
 *   POST /unsubscribe/:token       (List-Unsubscribe-Post)
 *   POST /leads                    { kind, contactName, contactEmail, contactPhone, city, eventDate, guests,
 *                                    budget, cuisine, details, consentShare: true }
 */
const express = require('express');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const pool = require('../config/database');
const { optionalAuth } = require('../middleware/auth');
const ads = require('../services/revenue/advertising');
const leads = require('../services/revenue/leads');

const router = express.Router();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v, n = 80) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const fail = (res, e) => {
  if (e.status && e.status < 500) return res.status(e.status).json({ error: e.message });
  console.error('Promotions error', e.message);
  res.status(500).json({ error: 'Request failed' });
};

router.get('/featured', async (req, res) => {
  try { res.json({ restaurants: (await ads.featuredRestaurants({ city: str(req.query.city) })).map((r) => ({ ...r, sponsored: true })) }); } catch (e) { fail(res, e); }
});
router.get('/homepage', async (req, res) => {
  try { res.json({ restaurants: (await ads.homepage()).map((r) => ({ ...r, sponsored: true })) }); } catch (e) { fail(res, e); }
});
router.get('/dishes', async (req, res) => {
  try { res.json({ dishes: (await ads.featuredDishes({ city: str(req.query.city) })).map((r) => ({ ...r, sponsored: true })) }); } catch (e) { fail(res, e); }
});
router.get('/sponsored', async (req, res) => {
  try {
    res.json({ results: await ads.sponsored({ query: str(req.query.q, 120) || '', category: str(req.query.category, 60), city: str(req.query.city) }) });
  } catch (e) { fail(res, e); }
});

const clickLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false });
router.post('/click/:id', clickLimiter, optionalAuth, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
    // Visitor: the signed-in user, else IP + user agent. Hashed, never stored raw.
    const visitor = req.user?.userId || crypto.createHash('sha256').update(`${req.ip}|${req.get('user-agent') || ''}`).digest('hex');
    const out = await ads.click(req.params.id, visitor);
    if (!out) return res.status(404).json({ error: 'Not found' });
    res.json(out);
  } catch (e) { fail(res, e); }
});

async function unsubscribe(req, res) {
  const userId = ads.verifyUnsubscribe(req.params.token);
  if (!userId || !UUID_RE.test(userId)) return res.status(400).send('This unsubscribe link is not valid.');
  await pool.query('UPDATE notification_settings SET email_marketing = false, marketing_emails = false, push_marketing = false, updated_at = NOW() WHERE user_id = $1', [userId]);
  if (req.method === 'POST') return res.json({ unsubscribed: true });
  res.type('html').send('<!doctype html><meta name="viewport" content="width=device-width"><title>Unsubscribed</title><p style="font-family:sans-serif;padding:2rem">You will no longer get offers from Itiyum restaurants. You can turn them back on in your notification settings.</p>');
}
router.get('/unsubscribe/:token', (req, res) => unsubscribe(req, res).catch((e) => fail(res, e)));
router.post('/unsubscribe/:token', (req, res) => unsubscribe(req, res).catch((e) => fail(res, e)));

const leadLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: parseInt(process.env.LEAD_RATE_LIMIT, 10) || 5, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many requests. Try again later.' } });
router.post('/leads', leadLimiter, optionalAuth, async (req, res) => {
  try { res.status(201).json(await leads.create(req.body || {}, req.user?.userId)); } catch (e) { fail(res, e); }
});

module.exports = router;
