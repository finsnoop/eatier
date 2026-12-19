const express = require('express');
const pool = require('../config/database');
const rateLimit = require('express-rate-limit');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const router = express.Router();

// SECURITY: inquiries hold contact PII. Only the recipient may read or manage them.
// Creating one is a public contact form, so it is rate-limited and validated.
const createLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many messages sent. Please try again later.' } });
const VALID_STATUS = ['pending', 'read', 'in_progress', 'replied', 'resolved', 'archived', 'closed'];
const VALID_PRIORITY = ['low', 'normal', 'high', 'urgent'];
const VALID_TYPES = ['general', 'booking', 'catering', 'partnership', 'support', 'feedback', 'advertising', 'other'];
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const pageParams = (q) => {
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(q.limit, 10) || 20));
  return { page, limit, offset: (page - 1) * limit };
};
// The recipient in the path must be the caller; it is kept only for URL compatibility.
const requireSelf = (req, res, next) => {
  const id = req.params.recipientId || req.params.userId;
  if (id && id !== req.user.id) return res.status(403).json({ error: 'Access denied' });
  next();
};

// Static paths first so they are not captured by '/:recipientId'
router.get('/auto-response/:userId', authenticateToken, requireSelf, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM auto_response_templates WHERE user_id = $1 ORDER BY created_at DESC', [req.user.id]);
    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching auto-response templates:', error.message);
    res.status(500).json({ error: 'Failed to fetch auto-response templates' });
  }
});

router.post('/auto-response', authenticateToken, async (req, res) => {
  try {
    const b = req.body || {};
    const result = await pool.query(`
      INSERT INTO auto_response_templates (
        user_id, template_name, template_text, is_active,
        trigger_inquiry_types, trigger_keywords, trigger_time_start,
        trigger_time_end, trigger_days_of_week
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *
    `, [req.user.id, str(b.templateName, 200), str(b.templateText, 5000), b.isActive === true,
        b.triggerInquiryTypes || null, b.triggerKeywords || null, b.triggerTimeStart || null,
        b.triggerTimeEnd || null, b.triggerDaysOfWeek || null]);
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Error creating auto-response template:', error.message);
    res.status(500).json({ error: 'Failed to create auto-response template' });
  }
});

router.get('/stats/:recipientId', authenticateToken, requireSelf, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE status = 'pending') as pending,
        COUNT(*) FILTER (WHERE status = 'read') as read,
        COUNT(*) FILTER (WHERE status = 'replied') as replied,
        COUNT(*) FILTER (WHERE status = 'resolved') as resolved,
        COUNT(*) FILTER (WHERE priority = 'urgent') as urgent,
        COUNT(*) FILTER (WHERE priority = 'high') as high,
        COUNT(*) FILTER (WHERE follow_up_required = true) as follow_up_required
      FROM contact_inquiries
      WHERE recipient_id = $1
    `, [req.user.id]);
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Error fetching inquiry statistics:', error.message);
    res.status(500).json({ error: 'Failed to fetch inquiry statistics' });
  }
});

// Get all inquiries for a recipient (user/business)
router.get('/:recipientId', authenticateToken, requireSelf, async (req, res) => {
  try {
    const recipientId = req.user.id;
    const { status, type, priority } = req.query;
    const { page, limit, offset } = pageParams(req.query);
    
    let query = `
      SELECT * FROM contact_inquiries
      WHERE recipient_id = $1
    `;
    
    const params = [recipientId];
    
    if (status) {
      query += ` AND status = $${params.length + 1}`;
      params.push(status);
    }
    
    if (type) {
      query += ` AND inquiry_type = $${params.length + 1}`;
      params.push(type);
    }
    
    if (priority) {
      query += ` AND priority = $${params.length + 1}`;
      params.push(priority);
    }
    
    query += ` ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    params.push(limit, offset);
    
    const result = await pool.query(query, params);
    
    // Get total count
    const countResult = await pool.query(`
      SELECT COUNT(*) FROM contact_inquiries WHERE recipient_id = $1
    `, [recipientId]);
    
    res.json({
      inquiries: result.rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: parseInt(countResult.rows[0].count)
      }
    });
    
  } catch (error) {
    console.error('Error fetching inquiries:', error);
    res.status(500).json({ error: 'Failed to fetch inquiries' });
  }
});

// Get single inquiry
router.get('/:recipientId/:inquiryId', authenticateToken, requireSelf, async (req, res) => {
  try {
    const recipientId = req.user.id;
    const { inquiryId } = req.params;
    
    const result = await pool.query(`
      SELECT * FROM contact_inquiries
      WHERE id = $1 AND recipient_id = $2
    `, [inquiryId, recipientId]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Inquiry not found' });
    }
    
    // Mark as read if it's pending
    if (result.rows[0].status === 'pending') {
      await pool.query(`
        UPDATE contact_inquiries
        SET status = 'read', updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 AND recipient_id = $2
      `, [inquiryId, recipientId]);
    }
    
    res.json(result.rows[0]);
    
  } catch (error) {
    console.error('Error fetching inquiry:', error);
    res.status(500).json({ error: 'Failed to fetch inquiry' });
  }
});

// Create new inquiry (public contact form)
router.post('/', createLimiter, optionalAuth, async (req, res) => {
  try {
    const b = req.body || {};
    const recipientId = str(b.recipientId, 64);
    const inquirerName = str(b.inquirerName, 200);
    const inquirerEmail = str(b.inquirerEmail, 254);
    const message = str(b.message, 5000);
    if (!recipientId || !inquirerName || !message || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inquirerEmail)) {
      return res.status(400).json({ error: 'Recipient, name, a valid email and a message are required' });
    }
    const recipient = await pool.query(
      "SELECT id FROM users WHERE id::text = $1 AND account_status = 'active'", [recipientId]);
    if (!recipient.rows.length) return res.status(404).json({ error: 'Recipient not found' });

    const inquiryType = VALID_TYPES.includes(b.inquiryType) ? b.inquiryType : 'general';
    const tags = Array.isArray(b.tags) ? b.tags.filter(t => typeof t === 'string').slice(0, 10).map(t => t.slice(0, 50)) : [];

    const result = await pool.query(`
      INSERT INTO contact_inquiries (
        recipient_id, inquirer_name, inquirer_email, inquirer_phone,
        subject, message, inquiry_type, priority, tags, status
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'normal', $8, 'pending')
      RETURNING id, status, created_at
    `, [recipientId, inquirerName, inquirerEmail, str(b.inquirerPhone, 40) || null,
        str(b.subject, 300), message, inquiryType, tags]);

    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Error creating inquiry:', error.message);
    res.status(500).json({ error: 'Failed to create inquiry' });
  }
});

// Update inquiry status
router.patch('/:inquiryId/status', authenticateToken, async (req, res) => {
  try {
    const { inquiryId } = req.params;
    const { status } = req.body;
    if (!VALID_STATUS.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    
    let query = `
      UPDATE contact_inquiries
      SET status = $1, updated_at = CURRENT_TIMESTAMP
    `;
    
    const params = [status];
    
    if (status === 'replied') {
      query += `, replied_at = CURRENT_TIMESTAMP`;
    } else if (status === 'resolved') {
      query += `, resolved_at = CURRENT_TIMESTAMP`;
    } else if (status === 'archived') {
      query += `, archived_at = CURRENT_TIMESTAMP`;
    }
    
    query += ` WHERE id = $${params.length + 1} AND recipient_id = $${params.length + 2} RETURNING *`;
    params.push(inquiryId, req.user.id);
    
    const result = await pool.query(query, params);
    
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Inquiry not found' });
    }
    
    res.json(result.rows[0]);
    
  } catch (error) {
    console.error('Error updating inquiry status:', error);
    res.status(500).json({ error: 'Failed to update inquiry status' });
  }
});

// Update inquiry priority
router.patch('/:inquiryId/priority', authenticateToken, async (req, res) => {
  try {
    const { inquiryId } = req.params;
    const { priority } = req.body;
    if (!VALID_PRIORITY.includes(priority)) return res.status(400).json({ error: 'Invalid priority' });
    
    const result = await pool.query(`
      UPDATE contact_inquiries
      SET priority = $1, updated_at = CURRENT_TIMESTAMP
      WHERE id = $2 AND recipient_id = $3
      RETURNING *
    `, [priority, inquiryId, req.user.id]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Inquiry not found' });
    }
    
    res.json(result.rows[0]);
    
  } catch (error) {
    console.error('Error updating inquiry priority:', error);
    res.status(500).json({ error: 'Failed to update inquiry priority' });
  }
});

// Reply to inquiry
router.post('/:inquiryId/reply', authenticateToken, async (req, res) => {
  try {
    const { inquiryId } = req.params;
    const replyMessage = str(req.body.replyMessage, 5000);
    if (!replyMessage) return res.status(400).json({ error: 'Reply message is required' });
    
    const result = await pool.query(`
      UPDATE contact_inquiries
      SET 
        reply_message = $1,
        status = 'replied',
        replied_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $2 AND recipient_id = $3
      RETURNING *
    `, [replyMessage, inquiryId, req.user.id]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Inquiry not found' });
    }
    
    // TODO: Send email notification to inquirer
    
    res.json(result.rows[0]);
    
  } catch (error) {
    console.error('Error replying to inquiry:', error);
    res.status(500).json({ error: 'Failed to reply to inquiry' });
  }
});

// Delete inquiry
router.delete('/:inquiryId', authenticateToken, async (req, res) => {
  try {
    const { inquiryId } = req.params;
    
    const result = await pool.query(`
      DELETE FROM contact_inquiries
      WHERE id = $1 AND recipient_id = $2
      RETURNING id
    `, [inquiryId, req.user.id]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Inquiry not found' });
    }
    
    res.json({ message: 'Inquiry deleted successfully' });
    
  } catch (error) {
    console.error('Error deleting inquiry:', error);
    res.status(500).json({ error: 'Failed to delete inquiry' });
  }
});

module.exports = router;

