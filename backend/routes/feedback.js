/**
 * Platform feedback (bug reports, feature requests, compliments...).
 *   POST   /api/feedback          submit (guests allowed, rate-limited)
 *   GET    /api/feedback/mine     the signed-in user's own feedback and our responses
 *   GET    /api/feedback/stats    public, aggregate-only community numbers
 *   GET    /api/feedback          admin: list/filter
 *   PATCH  /api/feedback/:id      admin: update status / respond
 */
const express = require('express');
const rateLimit = require('express-rate-limit');
const pool = require('../config/database');
const { authenticateToken, optionalAuth, requireAdmin, UUID_RE } = require('../middleware/auth');
const { isMediaUrl } = require('../utils/adContent');

const router = express.Router();
const TYPES = ['general', 'bug', 'feature', 'business', 'restaurant', 'compliment'];
const STATUSES = ['pending', 'reviewed', 'resolved', 'closed'];
const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const submitLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: (req) => (req.user ? 20 : 5),
  keyGenerator: (req) => req.user?.id || req.ip,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'You have sent a lot of feedback recently. Please try again later.' }
});

const shape = (r) => ({
  id: r.id, type: r.feedback_type, subject: r.subject, description: r.description,
  rating: r.rating ?? undefined, status: r.status, response: r.response ?? undefined,
  submittedAt: r.created_at, respondedAt: r.responded_at ?? undefined,
  restaurant: r.business_id ? { id: r.business_id, name: r.business_name } : undefined
});

router.post('/', optionalAuth, submitLimiter, async (req, res) => {
  try {
    const b = req.body || {};
    const type = TYPES.includes(b.type) ? b.type : null;
    const subject = str(b.subject, 200);
    const description = str(b.description, 5000);
    if (!type || subject.length < 5 || description.length < 10) {
      return res.status(400).json({ error: 'Choose a type and add a subject (5+ characters) and description (10+ characters).' });
    }
    const rating = Number.isInteger(Number(b.rating)) && Number(b.rating) >= 1 && Number(b.rating) <= 5 ? Number(b.rating) : null;
    const businessId = b.restaurantId && UUID_RE.test(String(b.restaurantId)) ? b.restaurantId : null;
    const anonymous = b.anonymous === true;
    const email = str(b.email, 254);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address' });
    const attachments = Array.isArray(b.attachments) ? b.attachments.filter(isMediaUrl).slice(0, 5) : [];

    const { rows } = await pool.query(`
      INSERT INTO platform_feedback (user_id, feedback_type, subject, description, rating, business_id, priority,
                                     steps_to_reproduce, contact_name, contact_email, attachments)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING id, status, created_at`,
      [anonymous ? null : (req.user?.id || null), type, subject, description, rating, businessId,
       PRIORITIES.includes(b.priority) ? b.priority : 'medium', str(b.stepsToReproduce, 3000) || null,
       anonymous ? null : (str(b.name, 200) || null), anonymous ? null : (email || null), attachments]);
    res.status(201).json({ message: 'Thank you, we have received your feedback.', feedback: rows[0] });
  } catch (error) {
    console.error('Error saving feedback:', error.message);
    res.status(500).json({ error: 'Could not send your feedback. Please try again.' });
  }
});

router.get('/mine', authenticateToken, async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT f.*, b.business_name FROM platform_feedback f LEFT JOIN businesses b ON b.id = f.business_id
      WHERE f.user_id = $1 ORDER BY f.created_at DESC LIMIT 20`, [req.user.id]);
    res.json({ feedback: rows.map(shape) });
  } catch (error) {
    console.error('Error loading feedback:', error.message);
    res.status(500).json({ error: 'Failed to load your feedback' });
  }
});

router.get('/stats', async (req, res) => {
  try {
    const { rows: [s] } = await pool.query(`
      SELECT COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE feedback_type = 'feature' AND status = 'resolved')::int AS implemented,
             COUNT(*) FILTER (WHERE feedback_type = 'bug' AND status = 'resolved')::int AS bugs_fixed,
             COALESCE(ROUND(AVG(rating)::numeric, 1), 0) AS avg_rating
      FROM platform_feedback`);
    res.set('Cache-Control', 'public, max-age=300');
    res.json({ totalFeedback: s.total, implementedSuggestions: s.implemented, bugsFixed: s.bugs_fixed, averageRating: Number(s.avg_rating) });
  } catch (error) {
    console.error('Error loading feedback stats:', error.message);
    res.status(500).json({ error: 'Failed to load statistics' });
  }
});

router.get('/', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const params = []; const where = [];
    if (STATUSES.includes(req.query.status)) { params.push(req.query.status); where.push(`f.status = $${params.length}`); }
    if (TYPES.includes(req.query.type)) { params.push(req.query.type); where.push(`f.feedback_type = $${params.length}`); }
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    params.push(limit);
    const { rows } = await pool.query(`
      SELECT f.*, b.business_name, u.email AS user_email FROM platform_feedback f
      LEFT JOIN businesses b ON b.id = f.business_id LEFT JOIN users u ON u.id = f.user_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY f.created_at DESC LIMIT $${params.length}`, params);
    res.json({ feedback: rows.map(r => ({ ...shape(r), priority: r.priority, contactName: r.contact_name,
      contactEmail: r.contact_email || r.user_email, stepsToReproduce: r.steps_to_reproduce, attachments: r.attachments })) });
  } catch (error) {
    console.error('Error listing feedback:', error.message);
    res.status(500).json({ error: 'Failed to list feedback' });
  }
});

router.patch('/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
    const status = STATUSES.includes(req.body?.status) ? req.body.status : null;
    const response = typeof req.body?.response === 'string' ? req.body.response.trim().slice(0, 3000) : null;
    if (!status && !response) return res.status(400).json({ error: 'Nothing to update' });
    const { rows } = await pool.query(`
      UPDATE platform_feedback SET status = COALESCE($2, status), response = COALESCE($3, response),
        responded_at = CASE WHEN $3 IS NOT NULL THEN NOW() ELSE responded_at END
      WHERE id = $1 RETURNING *`, [req.params.id, status, response]);
    if (!rows.length) return res.status(404).json({ error: 'Not found' });
    res.json({ feedback: shape(rows[0]) });
  } catch (error) {
    console.error('Error updating feedback:', error.message);
    res.status(500).json({ error: 'Failed to update feedback' });
  }
});

module.exports = router;
