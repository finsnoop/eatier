const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { activeBusinessOrder } = require('../utils/activeBusiness');
const { requireFeature } = require('../middleware/featureGuard');
const webhooks = require('../services/webhookDispatcher');
const loyalty = require('../services/loyaltyService');
const { sendMail } = require('../services/emailService');
const { createNotification } = require('../utils/notificationHelper');
const { authenticateToken, requireBusinessOwner } = require('../middleware/auth');

// Apply authentication to all routes
router.use(authenticateToken);
router.use(requireBusinessOwner);

// ===================================
// BOOKINGS MANAGEMENT
// ===================================

/**
 * GET /api/business-owner/bookings
 * Get all bookings for current business
 */
router.get('/bookings', async (req, res) => {
  try {
    const userId = req.user.id;
    const tenantId = req.user.tenant_id;
    const { status, date_from, date_to, page = 1, limit = 20 } = req.query;
    const positiveInt = value => /^[1-9][0-9]*$/.test(String(value)) && !Array.isArray(value) && Number.isSafeInteger(Number(value));
    if (!positiveInt(page) || !positiveInt(limit) || Number(limit) > 1000 || !Number.isSafeInteger((page - 1) * limit)) {
      return res.status(400).json({ code: 'INVALID_PAGE', error: 'Check the page and page size.' });
    }
    const validDate = value => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const date = new Date(value);
      return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value);
    };
    if ((date_from !== undefined && !validDate(date_from)) ||
        (date_to !== undefined && !validDate(date_to)) ||
        (date_from && date_to && date_from > date_to)) {
      return res.status(400).json({ code: 'INVALID_DATE_RANGE', error: 'Check the booking dates.' });
    }

    const offset = (page - 1) * limit;

    // Get business ID
    const businessResult = await pool.query(`
      SELECT id FROM businesses WHERE owner_id = $1 AND tenant_id = $2
      ${activeBusinessOrder(req)} LIMIT 1
    `, [userId, tenantId]);

    if (businessResult.rows.length === 0) {
      return res.status(404).json({ code: 'BUSINESS_PROFILE_MISSING', error: 'Business not found' });
    }

    const businessId = businessResult.rows[0].id;

    // Build query - Use LEFT JOIN to include guest bookings (user_id = NULL)
    const selection = `
      SELECT
        bk.*,
        COALESCE(u.first_name || ' ' || u.last_name, bk.contact_name) as customer_name,
        COALESCE(u.email, bk.contact_email) as customer_email,
        COALESCE(u.phone, bk.contact_phone) as customer_phone
      FROM bookings bk
      LEFT JOIN users u ON bk.user_id = u.id
    `;
    let filters = `WHERE bk.business_id = $1 AND bk.tenant_id = $2
    `;

    const params = [businessId, tenantId];

    if (status) {
      filters += ` AND bk.status = $${params.length + 1}`;
      params.push(status);
    }

    if (date_from) {
      filters += ` AND bk.booking_date >= $${params.length + 1}`;
      params.push(date_from);
    }

    if (date_to) {
      filters += ` AND bk.booking_date <= $${params.length + 1}`;
      params.push(date_to);
    }

    let query = selection + filters;
    query += ` ORDER BY bk.booking_date DESC, bk.booking_time DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    params.push(limit, offset);

    const result = await pool.query(query, params);

    // Apply the same status, date, owner and tenant filters to both queries.
    const countQuery = 'SELECT COUNT(*) FROM bookings bk ' + filters;
    const countResult = await pool.query(countQuery, params.slice(0, -2));
    const totalCount = parseInt(countResult.rows[0].count);

    res.json({
      bookings: result.rows,
      total: totalCount,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        hasMore: offset + result.rows.length < totalCount
      }
    });

  } catch (error) {
    console.error('Error fetching bookings:', error);
    res.status(500).json({ error: 'Failed to fetch bookings' });
  }
});

/**
 * GET /api/business-owner/bookings/calendar
 * Get calendar view of bookings
 */
router.get('/bookings/calendar', async (req, res) => {
  try {
    const userId = req.user.id;
    const tenantId = req.user.tenant_id;
    const { month, year } = req.query;
    if (typeof month !== 'string' || !/^(0?[1-9]|1[0-2])$/.test(month) ||
        typeof year !== 'string' || !/^[1-9][0-9]{3}$/.test(year)) {
      return res.status(400).json({ error: 'Choose a valid month and year.' });
    }

    // Get business ID
    const businessResult = await pool.query(`
      SELECT id FROM businesses WHERE owner_id = $1 AND tenant_id = $2
      ${activeBusinessOrder(req)} LIMIT 1
    `, [userId, tenantId]);

    if (businessResult.rows.length === 0) {
      return res.status(404).json({ code: 'BUSINESS_PROFILE_MISSING', error: 'Business not found' });
    }

    const businessId = businessResult.rows[0].id;

    // Get bookings for the month
    const result = await pool.query(`
      SELECT
        booking_date,
        COUNT(*) as total_bookings,
        COUNT(*) FILTER (WHERE status = 'confirmed') as confirmed_bookings,
        COUNT(*) FILTER (WHERE status = 'pending') as pending_bookings,
        SUM(party_size) as total_guests
      FROM bookings
      WHERE business_id = $1
        AND tenant_id = $2
        AND EXTRACT(MONTH FROM booking_date) = $3
        AND EXTRACT(YEAR FROM booking_date) = $4
      GROUP BY booking_date
      ORDER BY booking_date
    `, [businessId, tenantId, month, year]);

    res.json({ calendar: result.rows });

  } catch (error) {
    console.error('Error fetching calendar:', error);
    res.status(500).json({ error: 'Failed to fetch calendar' });
  }
});

/**
 * GET /api/business-owner/bookings/:id
 * Get booking details
 */
router.get('/bookings/:id', async (req, res) => {
  try {
    const userId = req.user.id;
    const tenantId = req.user.tenant_id;
    const bookingId = req.params.id;

    // Verify ownership and get booking - Use LEFT JOIN to include guest bookings
    const result = await pool.query(`
      SELECT
        bk.*,
        COALESCE(u.first_name || ' ' || u.last_name, bk.contact_name) as customer_name,
        COALESCE(u.email, bk.contact_email) as customer_email,
        COALESCE(u.phone, bk.contact_phone) as customer_phone,
        b.business_name
      FROM bookings bk
      LEFT JOIN users u ON bk.user_id = u.id
      JOIN businesses b ON bk.business_id = b.id
      WHERE bk.id = $1 AND b.owner_id = $2 AND bk.tenant_id = $3
    `, [bookingId, userId, tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Booking not found' });
    }

    res.json({ booking: result.rows[0] });

  } catch (error) {
    console.error('Error fetching booking:', error);
    res.status(500).json({ error: 'Failed to fetch booking' });
  }
});

/**
 * PATCH /api/business-owner/bookings/:id/status
 * Update booking status
 */
router.patch('/bookings/:id/status', async (req, res) => {
  try {
    const userId = req.user.id;
    const tenantId = req.user.tenant_id;
    const bookingId = req.params.id;
    const { status } = req.body;

    // Validate status
    const validStatuses = ['pending', 'confirmed', 'completed', 'cancelled', 'no_show'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    // Verify ownership
    const ownerCheck = await pool.query(`
      SELECT bk.id FROM bookings bk
      JOIN businesses b ON bk.business_id = b.id
      WHERE bk.id = $1 AND b.owner_id = $2 AND bk.tenant_id = $3
    `, [bookingId, userId, tenantId]);

    if (ownerCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Booking not found' });
    }

    // Update status (and the matching timestamp)
    const result = await pool.query(`
      UPDATE bookings
      SET status = $1::text, updated_at = CURRENT_TIMESTAMP,
          confirmed_at = CASE WHEN $1::text = 'confirmed' THEN CURRENT_TIMESTAMP ELSE confirmed_at END,
          cancelled_at = CASE WHEN $1::text = 'cancelled' THEN CURRENT_TIMESTAMP ELSE cancelled_at END,
          completed_at = CASE WHEN $1::text = 'completed' THEN CURRENT_TIMESTAMP ELSE completed_at END,
          no_show_at = CASE WHEN $1::text = 'no_show' THEN CURRENT_TIMESTAMP ELSE no_show_at END
      WHERE id = $2
      RETURNING *
    `, [status, bookingId]);
    const updated = result.rows[0];
    await require('../services/revenue/bookingFees').onStatus(updated.id, status, { byDiner: false })
      .catch((e) => console.error('Booking fee step failed', updated.id, e.message));
    if (status === 'completed' && updated.user_id) {
      loyalty.recordVisit({ businessId: updated.business_id, userId: updated.user_id, sourceType: 'booking', sourceId: updated.id });
    }
    webhooks.dispatch({
      businessId: updated.business_id, ownerId: userId,
      event: status === 'cancelled' ? 'booking.cancelled' : 'booking.updated',
      payload: { booking_id: updated.id, booking_reference: updated.booking_reference, status, booking_date: updated.booking_date, booking_time: updated.booking_time }
    });

    res.json({
      message: 'Booking status updated successfully',
      booking: updated
    });

  } catch (error) {
    console.error('Error updating booking status:', error);
    res.status(500).json({ error: 'Failed to update booking status' });
  }
});

/**
 * DELETE /api/business-owner/bookings/:id
 * Delete a booking
 */
router.delete('/bookings/:id', async (req, res) => {
  try {
    const userId = req.user.id;
    const tenantId = req.user.tenant_id;
    const bookingId = req.params.id;

    // Verify ownership
    const ownerCheck = await pool.query(`
      SELECT bk.id FROM bookings bk
      JOIN businesses b ON bk.business_id = b.id
      WHERE bk.id = $1 AND b.owner_id = $2 AND bk.tenant_id = $3
    `, [bookingId, userId, tenantId]);

    if (ownerCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Booking not found' });
    }

    // Delete booking
    await pool.query(`
      DELETE FROM bookings WHERE id = $1
    `, [bookingId]);

    res.json({ message: 'Booking deleted successfully' });

  } catch (error) {
    console.error('Error deleting booking:', error);
    res.status(500).json({ error: 'Failed to delete booking' });
  }
});

/**
 * POST /api/business-owner/bookings/:id/message
 * Send a message to customer about their booking
 */
router.post('/bookings/:id/message', async (req, res) => {
  try {
    const userId = req.user.id;
    const tenantId = req.user.tenant_id;
    const bookingId = req.params.id;
    const { message } = req.body;

    if (!message) {
      return res.status(400).json({ error: 'Message is required' });
    }

    // Verify ownership and get booking details
    const bookingResult = await pool.query(`
      SELECT
        bk.*,
        COALESCE(u.email, bk.contact_email) as customer_email,
        COALESCE(u.first_name || ' ' || u.last_name, bk.contact_name) as customer_name,
        b.business_name
      FROM bookings bk
      LEFT JOIN users u ON bk.user_id = u.id
      JOIN businesses b ON bk.business_id = b.id
      WHERE bk.id = $1 AND b.owner_id = $2 AND bk.tenant_id = $3
    `, [bookingId, userId, tenantId]);

    if (bookingResult.rows.length === 0) {
      return res.status(404).json({ error: 'Booking not found' });
    }

    const booking = bookingResult.rows[0];

    const text = String(message).trim().slice(0, 4000);
    if (!booking.customer_email) {
      return res.status(409).json({ error: 'This booking has no email address to reply to.' });
    }
    const sent = await sendMail({
      to: booking.customer_email,
      subject: `About your booking ${booking.booking_reference || ''} at ${booking.business_name}`.trim(),
      text: `Hi ${booking.customer_name || 'there'},\n\n${text}\n\n— ${booking.business_name} (via Itiyum)`
    });
    if (booking.user_id) {
      createNotification({
        userId: booking.user_id, tenantId: booking.tenant_id, type: 'booking',
        title: `Message from ${booking.business_name}`, message: text.slice(0, 240), actionUrl: '/user/bookings', resolveRoute: false
      }).catch(() => {});
    }
    if (!sent.ok && !booking.user_id) {
      return res.status(503).json({ error: 'The message could not be emailed right now. Please call the guest instead.' });
    }

    res.json({
      message: sent.ok ? 'Message sent' : 'Message delivered as an in-app notification (email unavailable)',
      emailed: sent.ok
    });

  } catch (error) {
    console.error('Error sending message:', error);
    res.status(500).json({ error: 'Failed to send message' });
  }
});

// ===================================
// REVIEWS MANAGEMENT
// ===================================

/**
 * GET /api/business-owner/reviews
 * Get all reviews for current business
 */
router.get('/reviews', async (req, res) => {
  try {
    const userId = req.user.id;
    const tenantId = req.user.tenant_id;
    const { rating, page = 1, limit = 20 } = req.query;
    const offset = (page - 1) * limit;

    // Get business ID
    const businessResult = await pool.query(`
      SELECT id FROM businesses WHERE owner_id = $1 AND tenant_id = $2
      ${activeBusinessOrder(req)} LIMIT 1
    `, [userId, tenantId]);

    if (businessResult.rows.length === 0) {
      return res.status(404).json({ code: 'BUSINESS_PROFILE_MISSING', error: 'Business not found' });
    }

    const businessId = businessResult.rows[0].id;

    // Build query
    let query = `
      SELECT
        r.*,
        u.first_name || ' ' || u.last_name as customer_name,
        u.email as customer_email
      FROM reviews r
      JOIN users u ON r.user_id = u.id
      WHERE r.business_id = $1 AND $2::uuid IS NOT NULL AND r.status = 'published'
    `;

    const params = [businessId, tenantId];

    if (rating) {
      query += ` AND r.rating = $${params.length + 1}`;
      params.push(rating);
    }

    query += ` ORDER BY r.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    params.push(limit, offset);

    const result = await pool.query(query, params);

    // Get total count
    let countQuery = `
      SELECT COUNT(*) FROM reviews
      WHERE business_id = $1 AND $2::uuid IS NOT NULL AND status = 'published'
    `;
    const countParams = [businessId, tenantId];

    if (rating) {
      countQuery += ` AND rating = $3`;
      countParams.push(rating);
    }

    const countResult = await pool.query(countQuery, countParams);
    const totalCount = parseInt(countResult.rows[0].count);

    res.json({
      reviews: result.rows,
      total: totalCount,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        hasMore: result.rows.length === parseInt(limit)
      }
    });

  } catch (error) {
    console.error('Error fetching reviews:', error);
    res.status(500).json({ error: 'Failed to fetch reviews' });
  }
});

/**
 * POST /api/business-owner/reviews/:id/respond
 * Respond to a review
 */
router.post('/reviews/:id/respond', requireFeature('reviewManagement'), async (req, res) => {
  try {
    const userId = req.user.id;
    const tenantId = req.user.tenant_id;
    const reviewId = req.params.id;
    const { response_text } = req.body;

    if (!response_text || response_text.trim().length === 0) {
      return res.status(400).json({ error: 'Response text is required' });
    }

    // Get business ID
    const businessResult = await pool.query(`
      SELECT id FROM businesses WHERE owner_id = $1 AND tenant_id = $2
      ${activeBusinessOrder(req)} LIMIT 1
    `, [userId, tenantId]);

    if (businessResult.rows.length === 0) {
      return res.status(404).json({ code: 'BUSINESS_PROFILE_MISSING', error: 'Business not found' });
    }

    const businessId = businessResult.rows[0].id;

    // Verify review belongs to this business
    const reviewCheck = await pool.query(`
      SELECT id FROM reviews
      WHERE id = $1 AND business_id = $2 AND $3::uuid IS NOT NULL
    `, [reviewId, businessId, tenantId]);

    if (reviewCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Review not found' });
    }

    // Update review with response
    const result = await pool.query(`
      UPDATE reviews
      SET
        response_from_owner = $1,
        response_date = NOW(),
        updated_at = NOW()
      WHERE id = $2 AND business_id = $3 AND $4::uuid IS NOT NULL
      RETURNING *
    `, [response_text, reviewId, businessId, tenantId]);

    res.json({
      message: 'Response added successfully',
      review: result.rows[0]
    });

  } catch (error) {
    console.error('Error responding to review:', error);
    res.status(500).json({ error: 'Failed to respond to review' });
  }
});

/**
 * PUT /api/business-owner/reviews/:id/respond
 * Update a review response
 */
router.put('/reviews/:id/respond', requireFeature('reviewManagement'), async (req, res) => {
  try {
    const userId = req.user.id;
    const tenantId = req.user.tenant_id;
    const reviewId = req.params.id;
    const { response_text } = req.body;

    if (!response_text || response_text.trim().length === 0) {
      return res.status(400).json({ error: 'Response text is required' });
    }

    // Get business ID
    const businessResult = await pool.query(`
      SELECT id FROM businesses WHERE owner_id = $1 AND tenant_id = $2
      ${activeBusinessOrder(req)} LIMIT 1
    `, [userId, tenantId]);

    if (businessResult.rows.length === 0) {
      return res.status(404).json({ code: 'BUSINESS_PROFILE_MISSING', error: 'Business not found' });
    }

    const businessId = businessResult.rows[0].id;

    // Update review response
    const result = await pool.query(`
      UPDATE reviews
      SET
        response_from_owner = $1,
        updated_at = NOW()
      WHERE id = $2 AND business_id = $3 AND $4::uuid IS NOT NULL
      RETURNING *
    `, [response_text, reviewId, businessId, tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Review not found' });
    }

    res.json({
      message: 'Response updated successfully',
      review: result.rows[0]
    });

  } catch (error) {
    console.error('Error updating review response:', error);
    res.status(500).json({ error: 'Failed to update review response' });
  }
});

/**
 * DELETE /api/business-owner/reviews/:id/respond
 * Delete a review response
 */
router.delete('/reviews/:id/respond', async (req, res) => {
  try {
    const userId = req.user.id;
    const tenantId = req.user.tenant_id;
    const reviewId = req.params.id;

    // Get business ID
    const businessResult = await pool.query(`
      SELECT id FROM businesses WHERE owner_id = $1 AND tenant_id = $2
      ${activeBusinessOrder(req)} LIMIT 1
    `, [userId, tenantId]);

    if (businessResult.rows.length === 0) {
      return res.status(404).json({ code: 'BUSINESS_PROFILE_MISSING', error: 'Business not found' });
    }

    const businessId = businessResult.rows[0].id;

    // Remove review response
    const result = await pool.query(`
      UPDATE reviews
      SET
        response_from_owner = NULL,
        response_date = NULL,
        updated_at = NOW()
      WHERE id = $1 AND business_id = $2 AND $3::uuid IS NOT NULL
      RETURNING *
    `, [reviewId, businessId, tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Review not found' });
    }

    res.json({
      message: 'Response deleted successfully',
      review: result.rows[0]
    });

  } catch (error) {
    console.error('Error deleting review response:', error);
    res.status(500).json({ error: 'Failed to delete review response' });
  }
});

module.exports = router;

