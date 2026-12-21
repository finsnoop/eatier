const express = require('express');
const pool = require('../config/database');
const { sendBookingConfirmation } = require('../services/emailService');
const { authenticateToken, optionalAuth, requireOwnedBusiness, requireBusinessOwner } = require('../middleware/auth');
const { notifyBookingConfirmed } = require('../utils/notificationHelper');
const { businessHasFeature } = require('../services/subscriptionService');
const webhooks = require('../services/webhookDispatcher');
const loyalty = require('../services/loyaltyService');
const marketing = require('../services/marketingService');
const bookingFees = require('../services/revenue/bookingFees');
const router = express.Router();

// Get all bookings for a user (unified: restaurant + specialist bookings)
router.get('/user/:userId', authenticateToken, async (req, res) => {
  try {
    if (req.params.userId !== req.user.id) return res.status(403).json({ error: 'Private account' });
    const { userId } = req.params;
    const { status, page = 1, limit = 10 } = req.query;
    const offset = (page - 1) * limit;

    // Handle guest users (temp-user or invalid UUID)
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (userId === 'temp-user' || !uuidRegex.test(userId)) {
      return res.json({
        bookings: [],
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          total: 0
        }
      });
    }

    let restaurantQuery = `
      SELECT
        b.*,
        bus.business_name,
        bus.phone as business_phone,
        bus.email as business_email,
        'restaurant' as booking_type
      FROM bookings b
      JOIN businesses bus ON b.business_id = bus.id
      WHERE b.user_id = $1`;

    const params = [userId];

    if (status) {
      restaurantQuery += ` AND b.status = $${params.length + 1}`;
      params.push(status);
    }

    restaurantQuery += ` ORDER BY b.booking_date DESC, b.booking_time DESC`;

    // Query specialist bookings for the same user
    let specialistQuery = `
      SELECT
        sb.id,
        sb.booking_reference,
        sb.booking_date,
        sb.guest_count as party_size,
        sb.total_price as total_amount,
        sb.status,
        sb.event_type,
        sb.event_city,
        sb.event_address,
        sb.special_requests,
        sb.payment_status,
        sb.completed_at,
        sb.cancelled_at,
        sb.cancellation_reason,
        sb.has_testimonial,
        sb.created_at,
        sb.updated_at,
        -- Specialist info as business-like fields
        u.first_name || ' ' || u.last_name as business_name,
        u.email as business_email,
        u.phone as business_phone,
        'specialist' as booking_type,
        -- Map specialist fields to restaurant-like fields for unified display
        sb.booking_date as booking_date,
        '00:00:00' as booking_time,
        sb.guest_count as party_size,
        sb.total_price as total_amount,
        sb.status,
        sb.special_requests,
        u.first_name || ' ' || u.last_name as contact_name,
        u.email as contact_email,
        u.phone as contact_phone,
        sb.event_type as occasion,
        'specialist' as booking_tier,
        0 as tier_price,
        sb.booking_reference
      FROM specialist_bookings sb
      JOIN users u ON sb.specialist_id = u.id
      WHERE sb.client_id = $1`;

    const specialistParams = [userId];

    if (status) {
      specialistQuery += ` AND sb.status = $${specialistParams.length + 1}`;
      specialistParams.push(status);
    }

    specialistQuery += ` ORDER BY sb.booking_date DESC`;

    // Execute both queries in parallel
    const [restaurantResult, specialistResult] = await Promise.all([
      pool.query(restaurantQuery, params),
      pool.query(specialistQuery, specialistParams)
    ]);

    // Combine and sort all bookings by date
    const allBookings = [
      ...restaurantResult.rows,
      ...specialistResult.rows
    ].sort((a, b) => {
      const dateA = new Date(a.booking_date);
      const dateB = new Date(b.booking_date);
      return dateB - dateA; // Descending order (newest first)
    });

    // Apply pagination
    const paginatedBookings = allBookings.slice(offset, offset + parseInt(limit));

    res.json({
      bookings: paginatedBookings,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: allBookings.length
      }
    });

  } catch (error) {
    console.error('Error fetching bookings:', error);
    res.status(500).json({ error: 'Failed to fetch bookings' });
  }
});

// Get booking by reference (for email link)
router.get('/reference/:reference', authenticateToken, async (req, res) => {
  try {
    const { reference } = req.params;

    const result = await pool.query(`
      SELECT
        b.*,
        bus.business_name,
        bus.phone as business_phone,
        bus.email as business_email,
        bus.address as business_address
      FROM bookings b
      JOIN businesses bus ON b.business_id = bus.id
      WHERE b.booking_reference = $1 AND (b.user_id = $2 OR (bus.owner_id = $2 AND bus.tenant_id = $3))
    `, [reference, req.user.id, req.user.tenant_id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Booking not found' });
    }

    res.json({ booking: result.rows[0] });
  } catch (error) {
    console.error('Error fetching booking by reference:', error);
    res.status(500).json({ error: 'Failed to fetch booking' });
  }
});

// Deposit status for the payment return page (guests included): no personal details.
router.get('/reference/:reference/deposit', async (req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT b.status, b.party_size, to_char(b.booking_date, 'YYYY-MM-DD') AS booking_date, to_char(b.booking_time, 'HH24:MI') AS booking_time,
             b.deposit_amount, b.deposit_status, bus.business_name, ds.refund_window_hours, ds.policy_text
      FROM bookings b JOIN businesses bus ON bus.id = b.business_id
      LEFT JOIN booking_deposit_settings ds ON ds.business_id = b.business_id
      WHERE b.booking_reference = $1`, [String(req.params.reference).slice(0, 40)]);
    if (!rows[0]) return res.status(404).json({ error: 'Booking not found' });
    res.set('Cache-Control', 'no-store');
    const r = rows[0];
    res.json({ booking: { ...r, deposit_amount: r.deposit_amount == null ? null : parseFloat(r.deposit_amount) } });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch booking' });
  }
});

// Pay (again) a booking's deposit, e.g. after a failed card payment.
const depositPayLimiter = require('express-rate-limit')({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false });
router.post('/reference/:reference/deposit', depositPayLimiter, async (req, res) => {
  try {
    res.status(201).json(await bookingFees.payDeposit(String(req.params.reference).slice(0, 40), { returnTo: req.body?.returnTo === 'app' ? 'app' : 'web' }));
  } catch (e) {
    if (e.status && e.status < 500) return res.status(e.status).json({ error: e.message });
    console.error('Deposit payment failed to start:', e.message);
    res.status(503).json({ error: 'Card payment is not available right now.' });
  }
});

// Get bookings by email (for guests without accounts)
router.get('/email/:email', authenticateToken, async (req, res) => {
  try {
    const email = req.user.email;
    if (req.params.email.toLowerCase() !== email.toLowerCase()) return res.sendStatus(403);
    const { page = 1, limit = 10 } = req.query;
    const offset = (page - 1) * limit;

    const result = await pool.query(`
      SELECT
        b.*,
        bus.business_name,
        bus.phone as business_phone,
        bus.email as business_email
      FROM bookings b
      JOIN businesses bus ON b.business_id = bus.id
      WHERE LOWER(b.contact_email) = LOWER($1) AND b.user_id = $4
      ORDER BY b.booking_date DESC, b.booking_time DESC
      LIMIT $2 OFFSET $3
    `, [email, limit, offset, req.user.id]);

    res.json({
      bookings: result.rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: result.rows.length
      }
    });
  } catch (error) {
    console.error('Error fetching bookings by email:', error);
    res.status(500).json({ error: 'Failed to fetch bookings' });
  }
});

// Get all bookings for a business
router.get('/business/:businessId', authenticateToken, requireBusinessOwner, requireOwnedBusiness, async (req, res) => {
  try {
    const { businessId } = req.params;
    const { status, date, page = 1, limit = 10 } = req.query;
    const offset = (page - 1) * limit;

    // Use LEFT JOIN to include guest bookings (where user_id is NULL)
    // Use COALESCE to fall back to contact info for guest bookings
    let query = `
      SELECT
        b.*,
        COALESCE(u.first_name, b.contact_name) as first_name,
        COALESCE(u.last_name, '') as last_name,
        COALESCE(u.email, b.contact_email) as user_email,
        COALESCE(u.phone, b.contact_phone) as user_phone
      FROM bookings b
      LEFT JOIN users u ON b.user_id = u.id
      WHERE b.business_id = $1
    `;

    const params = [businessId];

    if (status) {
      query += ` AND b.status = $${params.length + 1}`;
      params.push(status);
    }

    if (date) {
      query += ` AND b.booking_date = $${params.length + 1}`;
      params.push(date);
    }

    query += ` ORDER BY b.booking_date DESC, b.booking_time DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    params.push(limit, offset);

    const result = await pool.query(query, params);

    res.json({
      bookings: result.rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: result.rows.length
      }
    });

  } catch (error) {
    console.error('Error fetching bookings:', error);
    res.status(500).json({ error: 'Failed to fetch bookings' });
  }
});

// Get available time slots for a business on a specific date
router.get('/slots/:businessId', async (req, res) => {
  try {
    const { businessId } = req.params;
    const { date, tier = 'basic' } = req.query;

    if (!date) {
      return res.status(400).json({ error: 'Date parameter is required' });
    }

    // Get available slots using the database function
    const result = await pool.query(`
      SELECT * FROM get_available_slots($1, $2, $3)
    `, [businessId, date, tier]);

    res.json({
      businessId,
      date,
      tier,
      slots: result.rows
    });

  } catch (error) {
    console.error('Error fetching available slots:', error);
    res.status(500).json({ error: 'Failed to fetch available slots' });
  }
});

const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BOOKING_TIERS = ['basic', 'standard', 'premium', 'priority'];
// Each booking emails the contact address, so creation is rate-limited to stop the
// endpoint being used to spam arbitrary inboxes.
const bookingCreateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: (req) => (req.user ? 30 : 10),
  keyGenerator: (req) => req.user?.id || req.ip,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many bookings. Please try again later.' }
});

function validateBookingInput(b) {
  if (!UUID_RE.test(String(b.businessId))) return 'Restaurant unavailable';
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(b.bookingDate))) return 'Enter a valid booking date';
  const day = new Date(`${String(b.bookingDate).slice(0, 10)}T00:00:00Z`);
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  if (!Number.isFinite(day.getTime()) || day < new Date(today.getTime() - 24 * 3600 * 1000)) return 'Booking date cannot be in the past';
  if (day > new Date(today.getTime() + 366 * 24 * 3600 * 1000)) return 'Bookings can be made up to a year ahead';
  if (!/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(String(b.bookingTime))) return 'Enter a valid booking time';
  const party = Number(b.partySize);
  if (!Number.isInteger(party) || party < 1 || party > 100) return 'Party size must be between 1 and 100';
  if (typeof b.contactName !== 'string' || !b.contactName.trim() || b.contactName.length > 200) return 'Enter your name';
  if (typeof b.contactPhone !== 'string' || b.contactPhone.length > 40 || !/^[+\d\s()-]{6,40}$/.test(b.contactPhone)) return 'Enter a valid phone number';
  if (typeof b.contactEmail !== 'string' || b.contactEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.contactEmail)) return 'Enter a valid email address';
  for (const [k, max] of [['specialRequests', 1000], ['tablePreferences', 200], ['occasion', 100]]) {
    if (b[k] !== undefined && b[k] !== null && (typeof b[k] !== 'string' || b[k].length > max)) return `${k} is too long`;
  }
  if (b.bookingTier !== undefined && !BOOKING_TIERS.includes(b.bookingTier)) return 'Invalid booking tier';
  return null;
}

// Create new booking (supports both authenticated and guest users)
router.post('/', optionalAuth, bookingCreateLimiter, async (req, res) => {
  const client = await pool.connect();
  try {
    const {
      businessId,
      bookingDate,
      bookingTime,
      partySize,
      specialRequests,
      contactName,
      contactPhone,
      contactEmail,
      tablePreferences,
      occasion,
      bookingTier = 'basic'
    } = req.body;

    // Validate required fields
    if (!businessId || !bookingDate || !bookingTime || !partySize || !contactName || !contactPhone || !contactEmail) {
      return res.status(400).json({
        error: 'Missing required fields',
        required: ['businessId', 'bookingDate', 'bookingTime', 'partySize', 'contactName', 'contactPhone', 'contactEmail']
      });
    }
    const inputError = validateBookingInput(req.body);
    if (inputError) return res.status(400).json({ error: inputError });

    // Reservation System is a plan feature: venues without it stay listed but do not take online bookings
    if (!(await businessHasFeature(businessId, 'reservationSystem'))) {
      return res.status(403).json({
        error: 'This restaurant is not taking online bookings right now. Please contact them directly.',
        code: 'BOOKINGS_UNAVAILABLE'
      });
    }
    // Free tier: a monthly number of online bookings per venue.
    const allowance = await bookingFees.checkLimit(businessId);
    if (!allowance.allowed) {
      return res.status(403).json({
        error: 'This restaurant has taken all its online bookings for this month. Please contact them directly.',
        code: 'BOOKINGS_LIMIT_REACHED'
      });
    }

    // Serialise bookings for the same restaurant slot so two requests cannot both pass
    // the availability check and overbook it.
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`booking:${businessId}:${bookingDate}:${bookingTime}`]);

    // Check availability using the database function (if it exists)
    try {
      await client.query('SAVEPOINT availability');
      const availabilityCheck = await client.query(`
        SELECT check_slot_availability($1, $2, $3, $4, $5) as is_available
      `, [businessId, bookingDate, bookingTime, bookingTier, partySize]);
      await client.query('RELEASE SAVEPOINT availability');

      if (availabilityCheck.rows[0] && !availabilityCheck.rows[0].is_available) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          error: 'This time slot is not available. Please select a different time.',
          code: 'SLOT_NOT_AVAILABLE'
        });
      }
    } catch (availabilityError) {
      // Function doesn't exist - skip availability check and allow booking
      await client.query('ROLLBACK TO SAVEPOINT availability').catch(() => {});
      console.log('Availability check skipped (function not found)');
    }

    // Optional: Get tier pricing if settings table exists
    let tierPrice = 0.00;
    try {
      const settingsResult = await pool.query(`
        SELECT
          basic_tier_price,
          standard_tier_price,
          premium_tier_price,
          priority_tier_price
        FROM business_capacity_settings
        WHERE business_id = $1
      `, [businessId]);

      if (settingsResult.rows.length > 0) {
        const settings = settingsResult.rows[0];
        switch (bookingTier) {
          case 'basic':
            tierPrice = settings.basic_tier_price || 0.00;
            break;
          case 'standard':
            tierPrice = settings.standard_tier_price || 5.00;
            break;
          case 'premium':
            tierPrice = settings.premium_tier_price || 15.00;
            break;
          case 'priority':
            tierPrice = settings.priority_tier_price || 25.00;
            break;
        }
      }
    } catch (priceError) {
      // Settings table doesn't exist, use default pricing
      console.log('Tier pricing skipped (table not found)');
    }

    // Generate booking reference
    // Random, collision-resistant reference (the old ms-timestamp suffix collided under load)
    const bookingRef = `BK${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

    const tenant = await client.query("SELECT tenant_id FROM businesses WHERE id = $1 AND account_status = 'active'", [businessId]);
    const tenantId = tenant.rows[0]?.tenant_id;
    if (!tenantId) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Restaurant unavailable' });
    }
    const validUserId = req.user?.id ?? null;

    const result = await client.query(`
      INSERT INTO bookings (
        tenant_id, business_id, user_id, booking_date, booking_time, party_size,
        special_requests, contact_name, contact_phone, contact_email,
        table_preferences, occasion, booking_tier, tier_price,
        booking_reference, status, total_amount
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
      RETURNING *
    `, [
      tenantId, businessId, validUserId, bookingDate, bookingTime, partySize,
      specialRequests || '', contactName, contactPhone, contactEmail,
      tablePreferences || '', occasion || '', bookingTier, tierPrice,
      bookingRef, 'pending', tierPrice
    ]);

    const booking = result.rows[0];
    await client.query('COMMIT');

    // Get business name for email
    let businessName = 'the restaurant';
    try {
      const businessResult = await pool.query(
        'SELECT business_name FROM businesses WHERE id = $1',
        [businessId]
      );
      if (businessResult.rows.length > 0) {
        businessName = businessResult.rows[0].business_name;
      }
    } catch (bizError) {
      console.log('Could not fetch business name:', bizError.message);
    }


    // Send confirmation email (non-blocking)
    sendBookingConfirmation(booking, businessName)
      .then(emailResult => {
        if (emailResult.success) {
          console.log(`📧 Confirmation email sent for booking ${booking.booking_reference}`);
        } else {
          console.log(`⚠️ Failed to send confirmation email: ${emailResult.error}`);
        }
      })
      .catch(err => console.error('Email sending error:', err));

    // Create notification for user (non-blocking)
    if (validUserId) {
      notifyBookingConfirmed({
        userId: validUserId,
        tenantId: tenantId,
        businessName: businessName,
        bookingDate: bookingDate,
        bookingTime: bookingTime,
        bookingId: booking.id
      }).catch(err => console.error('Notification creation error:', err));
    }

    if (req.body.marketingConsent === true) {
      marketing.recordConsent({ businessId, email: contactEmail, name: contactName, userId: validUserId, source: 'booking' });
    }
    webhooks.dispatch({
      businessId, event: 'booking.created',
      payload: {
        booking_id: booking.id, booking_reference: booking.booking_reference, booking_date: bookingDate, booking_time: bookingTime,
        party_size: booking.party_size, status: booking.status, contact_name: contactName, contact_email: contactEmail,
        contact_phone: contactPhone, special_requests: booking.special_requests, occasion: booking.occasion
      }
    });

    // Group flag and, where the venue asks for one, the deposit (paid to the restaurant).
    let extras = {};
    try {
      extras = await bookingFees.afterCreate(booking, { email: contactEmail, userId: validUserId, returnTo: req.body.returnTo === 'app' ? 'app' : 'web' });
    } catch (depositError) {
      console.error('Booking deposit could not be started:', depositError.message);
    }
    res.status(201).json({ ...booking, ...extras });

  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Error creating booking:', error.message);
    res.status(500).json({ error: 'Failed to create booking' });
  } finally {
    client.release();
  }
});

// Update booking status
router.patch('/:bookingId/status', authenticateToken, async (req, res) => {
  try {
    const { bookingId } = req.params;
    const { status } = req.body;
    const cancellationReason = typeof req.body.cancellationReason === 'string' ? req.body.cancellationReason.slice(0, 500) : null;
    if (!['pending', 'confirmed', 'completed', 'cancelled', 'no_show'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    let query = `
      UPDATE bookings
      SET status = $1::text, updated_at = CURRENT_TIMESTAMP
    `;

    const params = [status];

    if (status === 'confirmed') {
      query += `, confirmed_at = CURRENT_TIMESTAMP`;
    } else if (status === 'cancelled') {
      query += `, cancelled_at = CURRENT_TIMESTAMP, cancellation_reason = $${params.length + 1}`;
      params.push(cancellationReason);
    } else if (status === 'no_show') {
      query += `, no_show_at = CURRENT_TIMESTAMP`;
    } else if (status === 'completed') {
      query += `, completed_at = CURRENT_TIMESTAMP`;
    }

    const booking = params.push(bookingId);
    const actor = params.push(req.user.id);
    const tenant = params.push(req.user.tenant_id);
    const manager = params.push(req.user.roles.includes('Business Owner'));
    query += ` WHERE id = $${booking} AND (
      (user_id = $${actor} AND $1::text = 'cancelled') OR
      ($${manager} AND business_id IN (SELECT id FROM businesses WHERE owner_id = $${actor} AND tenant_id = $${tenant}))
    ) RETURNING *`;

    const result = await pool.query(query, params);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Booking not found' });
    }
    const updated = result.rows[0];
    await bookingFees.onStatus(updated.id, status, { byDiner: updated.user_id === req.user.id && !req.user.roles.includes('Business Owner') })
      .catch((e) => console.error('Booking fee step failed', updated.id, e.message));
    if (status === 'completed' && updated.user_id && updated.business_id) {
      loyalty.recordVisit({ businessId: updated.business_id, userId: updated.user_id, sourceType: 'booking', sourceId: updated.id });
    }
    if (updated.business_id) {
      webhooks.dispatch({
        businessId: updated.business_id, event: status === 'cancelled' ? 'booking.cancelled' : 'booking.updated',
        payload: { booking_id: updated.id, booking_reference: updated.booking_reference, status, booking_date: updated.booking_date, booking_time: updated.booking_time }
      });
    }

    res.json(updated);

  } catch (error) {
    console.error('Error updating booking status:', error);
    res.status(500).json({ error: 'Failed to update booking status' });
  }
});

// Get booking availability for a user/specialist
router.get('/availability/:userId', async (req, res) => {
  try {
    const { userId } = req.params;

    const result = await pool.query(`
      SELECT * FROM booking_availability
      WHERE user_id = $1
    `, [userId]);

    if (result.rows.length === 0) {
      // Return default availability if none exists
      return res.json({
        userId,
        isAvailable: true,
        availabilityType: 'available',
        allowInstantBooking: true,
        requireApproval: false,
        advanceBookingDays: 30,
        cancellationAllowed: true,
        cancellationDeadlineHours: 24,
        refundPolicy: 'full_refund',
        minimumNoticeHours: 2,
        bufferTimeMinutes: 30,
        totalBookings: 0,
        pendingBookings: 0,
        confirmedBookings: 0,
        averageRating: 0
      });
    }

    res.json(result.rows[0]);

  } catch (error) {
    console.error('Error fetching availability:', error);
    res.status(500).json({ error: 'Failed to fetch availability' });
  }
});

// Update booking availability
router.put('/availability/:userId', authenticateToken, async (req, res) => {
  try {
    if (req.params.userId !== req.user.id) return res.status(403).json({ error: 'Private account' });
    const { userId } = req.params;
    const {
      isAvailable,
      availabilityType,
      nextAvailableDate,
      allowInstantBooking,
      requireApproval,
      advanceBookingDays,
      cancellationAllowed,
      cancellationDeadlineHours,
      refundPolicy,
      minimumNoticeHours,
      bufferTimeMinutes
    } = req.body;

    const result = await pool.query(`
      INSERT INTO booking_availability (
        user_id, is_available, availability_type, next_available_date,
        allow_instant_booking, require_approval, advance_booking_days,
        cancellation_allowed, cancellation_deadline_hours, refund_policy,
        minimum_notice_hours, buffer_time_minutes
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
      ON CONFLICT (user_id) DO UPDATE SET
        is_available = EXCLUDED.is_available,
        availability_type = EXCLUDED.availability_type,
        next_available_date = EXCLUDED.next_available_date,
        allow_instant_booking = EXCLUDED.allow_instant_booking,
        require_approval = EXCLUDED.require_approval,
        advance_booking_days = EXCLUDED.advance_booking_days,
        cancellation_allowed = EXCLUDED.cancellation_allowed,
        cancellation_deadline_hours = EXCLUDED.cancellation_deadline_hours,
        refund_policy = EXCLUDED.refund_policy,
        minimum_notice_hours = EXCLUDED.minimum_notice_hours,
        buffer_time_minutes = EXCLUDED.buffer_time_minutes,
        last_updated = CURRENT_TIMESTAMP
      RETURNING *
    `, [
      userId, isAvailable, availabilityType, nextAvailableDate,
      allowInstantBooking, requireApproval, advanceBookingDays,
      cancellationAllowed, cancellationDeadlineHours, refundPolicy,
      minimumNoticeHours, bufferTimeMinutes
    ]);

    res.json(result.rows[0]);

  } catch (error) {
    console.error('Error updating availability:', error);
    res.status(500).json({ error: 'Failed to update availability' });
  }
});

// Get calendar slots for a user
router.get('/calendar/:userId', authenticateToken, async (req, res) => {
  try {
    if (req.params.userId !== req.user.id) return res.status(403).json({ error: 'Private account' });
    const { userId } = req.params;
    const { startDate, endDate } = req.query;

    let query = `
      SELECT * FROM calendar_slots
      WHERE user_id = $1
    `;

    const params = [userId];

    if (startDate) {
      query += ` AND date >= $${params.length + 1}`;
      params.push(startDate);
    }

    if (endDate) {
      query += ` AND date <= $${params.length + 1}`;
      params.push(endDate);
    }

    query += ` ORDER BY date, start_time`;

    const result = await pool.query(query, params);

    res.json(result.rows);

  } catch (error) {
    console.error('Error fetching calendar slots:', error);
    res.status(500).json({ error: 'Failed to fetch calendar slots' });
  }
});

// Create or update calendar slot
router.post('/calendar', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const {
      date,
      startTime,
      endTime,
      isAvailable,
      maxCapacity,
      price,
      notes
    } = req.body;

    const result = await pool.query(`
      INSERT INTO calendar_slots (
        user_id, date, start_time, end_time, is_available,
        max_capacity, capacity, price, notes
      )
      VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8)
      ON CONFLICT (user_id, date, start_time) DO UPDATE SET
        end_time = EXCLUDED.end_time,
        is_available = EXCLUDED.is_available,
        max_capacity = EXCLUDED.max_capacity,
        capacity = EXCLUDED.capacity,
        price = EXCLUDED.price,
        notes = EXCLUDED.notes,
        updated_at = CURRENT_TIMESTAMP
      RETURNING *
    `, [userId, date, startTime, endTime, isAvailable, maxCapacity, price, notes]);

    res.status(201).json(result.rows[0]);

  } catch (error) {
    console.error('Error creating calendar slot:', error);
    res.status(500).json({ error: 'Failed to create calendar slot' });
  }
});

module.exports = router;

