const express = require('express');
const pool = require('../config/database');
const router = express.Router();

/**
 * GET /api/public/specialists
 * Get list of all specialists (public endpoint - no auth required)
 */
router.get('/', async (req, res) => {
  try {
    const {
      specialty,
      country,
      minRating,
      minPrice,
      maxPrice,
      priceRange,
      cuisine,
      search,
      limit = 20,
      offset = 0
    } = req.query;

    // Filters live in a WHERE clause that is shared by the data query and the count
    // query. The count used to be an unrelated query with no filters at all, so
    // `total` always reported the size of the whole table and pagination never
    // advanced past page 1.
    const where = [
      `LOWER(r.name) = LOWER('Specialist')`,
      `u.account_status = 'active'`
    ];
    const params = [];
    const add = (sql, value) => {
      params.push(value);
      // replaceAll, not replace: some filters reuse the same placeholder more than once
      // (e.g. matching a cuisine token in either snake_case or spaced form) and they
      // must all bind to the single parameter that was pushed.
      where.push(sql.replaceAll('$?', `$${params.length}`));
    };

    if (specialty) {
      // The dropdown sends tokens ('private_chef'); older rows may hold the label
      // ('Private Chef'), so match either form.
      add(
        `(LOWER(ss.service_type) = LOWER($?) OR REPLACE(LOWER(COALESCE(ss.service_type,'')), ' ', '_') = LOWER($?))`,
        specialty
      );
    }

    if (country) {
      add(`u.country ILIKE $?`, country);
    }

    if (cuisine) {
      // specialist_dishes holds dish names, not cuisines, and is JSONB - the previous
      // `unnest(u.specialty_dishes)` raised "function unnest(jsonb) does not exist" and
      // 500'd the endpoint. Cuisines now live on specialist_profiles.cuisines and
      // specialist_services.cuisines (migration 049), both TEXT[].
      const cuisineMatch = c => `(REPLACE(LOWER(c), ' ', '_') = LOWER($?) OR REPLACE(LOWER(c), '_', ' ') = LOWER($?))`;
      add(
        `(EXISTS (SELECT 1 FROM unnest(COALESCE(spp.cuisines, '{}'::text[])) AS c WHERE ${cuisineMatch('c')})
          OR EXISTS (SELECT 1 FROM unnest(COALESCE(ss.cuisines, '{}'::text[])) AS c WHERE ${cuisineMatch('c')}))`,
        cuisine
      );
    }

    if (search) {
      const term = `%${search}%`;
      add(
        `(u.first_name ILIKE $? OR u.last_name ILIKE $? OR u.bio ILIKE $?
          OR ss.service_name ILIKE $? OR ss.service_type ILIKE $?
          OR EXISTS (SELECT 1 FROM unnest(COALESCE(spp.cuisines, '{}'::text[])) AS c WHERE c ILIKE $?))`,
        term
      );
    }

    // Rating and price are aggregates, so they belong in HAVING.
    // Price bands are matched against the specialist's ENTRY price (MIN(base_price)),
    // which is the number a customer actually sees as "from R X". The old logic used
    // MAX for the lower bound and MIN for the upper bound, so "Under R1,000" matched
    // any specialist who happened to offer one cheap service.
    const having = [];
    if (minRating) {
      params.push(parseFloat(minRating));
      having.push(`COALESCE(AVG(sr.rating), 0) >= $${params.length}`);
    }

    // Preferred: filter by band slug, with the thresholds resolved from
    // price_range_bands (scope 'specialist') in the database. The client no
    // longer decides what R1,000 means, so the specialist list and the restaurant
    // list are driven by the same catalog instead of two hand-written arrays that
    // had already drifted apart.
    let bandMin = minPrice ? parseFloat(minPrice) : null;
    let bandMax = maxPrice ? parseFloat(maxPrice) : null;
    let resolvedBand = null;

    if (priceRange) {
      const bandResult = await pool.query(
        `SELECT slug, min_amount, max_amount
           FROM price_range_bands
          WHERE slug = $1 AND scope = 'specialist' AND is_active = true`,
        [String(priceRange).toLowerCase()]
      );
      if (bandResult.rows.length) {
        resolvedBand = bandResult.rows[0].slug;
        bandMin = parseFloat(bandResult.rows[0].min_amount);
        bandMax = bandResult.rows[0].max_amount === null
          ? null
          : parseFloat(bandResult.rows[0].max_amount);
      }
    }

    if (bandMin !== null && bandMin > 0) {
      params.push(bandMin);
      having.push(`MIN(ss.base_price) >= $${params.length}`);
    }
    if (bandMax !== null && bandMax > 0) {
      params.push(bandMax);
      having.push(`MIN(ss.base_price) < $${params.length}`);
    }

    const baseSelect = `
      FROM users u
      JOIN user_roles ur ON u.id = ur.user_id
      JOIN roles r ON ur.role_id = r.id
      LEFT JOIN specialist_profiles spp ON spp.user_id = u.id
      LEFT JOIN specialist_services ss ON u.id = ss.specialist_id AND ss.is_active = true
      LEFT JOIN specialist_reviews sr ON u.id = sr.specialist_id AND sr.status = 'published'
      LEFT JOIN specialist_bookings sb ON u.id = sb.specialist_id
      WHERE ${where.join(' AND ')}
    `;

    const groupBy = `
      GROUP BY u.id, u.first_name, u.last_name, u.profile_photo, u.bio, u.country,
               u.specialty_dishes, u.created_at, spp.cuisines
    `;

    const query = `
      SELECT
        u.id,
        u.first_name,
        u.last_name,
        u.profile_photo,
        u.bio,
        u.country,
        u.specialty_dishes,
        spp.cuisines,
        u.created_at,
        COALESCE(AVG(sr.rating), 0) as average_rating,
        COUNT(DISTINCT sr.id) as review_count,
        COUNT(DISTINCT sb.id) as total_bookings,
        COUNT(DISTINCT sb.id) FILTER (WHERE sb.status = 'completed') as completed_bookings,
        ARRAY_AGG(DISTINCT ss.service_name) FILTER (WHERE ss.service_name IS NOT NULL) as services,
        ARRAY_AGG(DISTINCT ss.service_type) FILTER (WHERE ss.service_type IS NOT NULL) as specialties,
        COALESCE(MIN(ss.base_price), 0) as min_price,
        COALESCE(MAX(ss.base_price), 0) as max_price
      ${baseSelect}
      ${groupBy}
      ${having.length ? `HAVING ${having.join(' AND ')}` : ''}
      ORDER BY average_rating DESC, completed_bookings DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `;
    const queryParams = [...params, parseInt(limit), parseInt(offset)];

    const result = await pool.query(query, queryParams);

    // Count the same filtered set rather than a separate, unfiltered query.
    const countQuery = `SELECT COUNT(*)::int AS total FROM (
      SELECT u.id
      ${baseSelect}
      ${groupBy}
      ${having.length ? `HAVING ${having.join(' AND ')}` : ''}
    ) filtered`;
    const countResult = await pool.query(countQuery, params);

    res.json({
      specialists: result.rows.map(row => ({
        id: row.id,
        firstName: row.first_name,
        lastName: row.last_name,
        fullName: `${row.first_name} ${row.last_name}`,
        profilePhoto: row.profile_photo,
        bio: row.bio,
        averageRating: parseFloat(row.average_rating) || 0,
        reviewCount: parseInt(row.review_count) || 0,
        totalBookings: parseInt(row.total_bookings) || 0,
        completedBookings: parseInt(row.completed_bookings) || 0,
        services: row.services?.filter(Boolean) || [],
        specialties: [...new Set(row.specialties?.filter(Boolean) || [])],
        minPrice: parseFloat(row.min_price) || 0,
        maxPrice: parseFloat(row.max_price) || 0,
        // Prefer the curated cuisine list; fall back to the dish names the profile was
        // seeded with so existing specialists are not left blank.
        cuisines: row.cuisines?.filter(Boolean) || [],
        location: row.country ? { country: row.country } : null
      })),
      total: parseInt(countResult.rows[0].total),
      limit: parseInt(limit),
      offset: parseInt(offset),
      // Echo the band actually applied, resolved from price_range_bands, so the
      // client can label the filter without duplicating the thresholds.
      appliedPriceRange: resolvedBand
    });
  } catch (error) {
    console.error('Error fetching specialists:', error);
    res.status(500).json({ error: 'Failed to fetch specialists' });
  }
});

/**
 * GET /api/public/specialists/:id
 * Get specialist details by ID (public endpoint - no auth required)
 */
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;

    // Get specialist basic info
    const specialistQuery = `
      SELECT
        u.id,
        u.first_name,
        u.last_name,
        u.email,
        u.phone,
        u.show_contact_info,
        u.profile_photo,
        u.bio,
        u.created_at,
        COALESCE(AVG(sr.rating), 0) as average_rating,
        COUNT(DISTINCT sr.id) as review_count,
        COUNT(DISTINCT sb.id) as total_bookings,
        COUNT(DISTINCT sb.id) FILTER (WHERE sb.status = 'completed') as completed_bookings
      FROM users u
      JOIN user_roles ur ON u.id = ur.user_id
      JOIN roles r ON ur.role_id = r.id
      LEFT JOIN specialist_reviews sr ON u.id = sr.specialist_id AND sr.status = 'published'
      LEFT JOIN specialist_bookings sb ON u.id = sb.specialist_id
      WHERE u.id = $1 AND LOWER(r.name) = LOWER('Specialist')
      GROUP BY u.id
    `;
    const specialistResult = await pool.query(specialistQuery, [id]);

    if (specialistResult.rows.length === 0) {
      return res.status(404).json({ error: 'Specialist not found' });
    }

    const specialist = specialistResult.rows[0];

    // Get services
    const servicesQuery = `
      SELECT id, service_name, description, service_type, base_price, price_per_person,
             min_guests, max_guests, duration_hours, is_active
      FROM specialist_services
      WHERE specialist_id = $1 AND is_active = true
      ORDER BY service_type, service_name
    `;
    const servicesResult = await pool.query(servicesQuery, [id]);

    // Get reviews
    const reviewsQuery = `
      SELECT sr.id, sr.rating, sr.comment, sr.event_type, sr.created_at,
             u.first_name as client_first_name, u.last_name as client_last_name
      FROM specialist_reviews sr
      JOIN users u ON sr.client_id = u.id
      WHERE sr.specialist_id = $1 AND sr.status = 'published'
      ORDER BY sr.created_at DESC
      LIMIT 10
    `;
    const reviewsResult = await pool.query(reviewsQuery, [id]);

    res.json({
      id: specialist.id,
      firstName: specialist.first_name,
      lastName: specialist.last_name,
      fullName: `${specialist.first_name} ${specialist.last_name}`,
      // PRIVACY: honour the specialist's "show contact info" preference
      email: specialist.show_contact_info === false ? null : specialist.email,
      phone: specialist.show_contact_info === false ? null : specialist.phone,
      profilePhoto: specialist.profile_photo,
      bio: specialist.bio,
      memberSince: specialist.created_at,
      averageRating: parseFloat(specialist.average_rating) || 0,
      reviewCount: parseInt(specialist.review_count) || 0,
      totalBookings: parseInt(specialist.total_bookings) || 0,
      completedBookings: parseInt(specialist.completed_bookings) || 0,
      services: servicesResult.rows.map(s => ({
        id: s.id,
        name: s.service_name,
        description: s.description,
        category: s.service_type,
        basePrice: parseFloat(s.base_price) || 0,
        pricePerPerson: parseFloat(s.price_per_person) || 0,
        minGuests: s.min_guests,
        maxGuests: s.max_guests,
        durationHours: s.duration_hours
      })),
      reviews: reviewsResult.rows.map(r => ({
        id: r.id,
        rating: r.rating,
        comment: r.comment,
        eventType: r.event_type,
        createdAt: r.created_at,
        clientName: `${r.client_first_name} ${r.client_last_name?.charAt(0) || ''}.`
      }))
    });
  } catch (error) {
    console.error('Error fetching specialist details:', error);
    res.status(500).json({ error: 'Failed to fetch specialist details' });
  }
});

/**
 * POST /api/public/specialists/:id/book
 * Create a booking request for a specialist (requires auth)
 * Multi-tenancy: Uses client's tenant_id for the booking
 * RBAC: Any authenticated user can book a specialist
 */
const { authenticateToken } = require('../middleware/auth');

router.post('/:id/book', authenticateToken, async (req, res) => {
  try {
    const specialistId = req.params.id;
    const clientId = req.user.id;
    const clientTenantId = req.user.tenant_id;

    // RBAC: Ensure user has a valid tenant_id
    if (!clientTenantId) {
      return res.status(403).json({
        error: 'Forbidden',
        message: 'User is not associated with a valid tenant'
      });
    }

    const {
      serviceId,
      bookingDate,
      guestCount,
      eventType,
      eventCity,
      eventAddress,
      contactName,
      contactPhone,
      contactEmail,
      specialRequests
    } = req.body;

    // Validate required fields
    if (!bookingDate || !guestCount) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Booking date and guest count are required'
      });
    }

    // Verify the specialist exists and is active
    const specialistCheck = await pool.query(`
      SELECT u.id, u.first_name, u.last_name, u.tenant_id
      FROM users u
      JOIN user_roles ur ON u.id = ur.user_id
      JOIN roles r ON ur.role_id = r.id
      WHERE u.id = $1 AND LOWER(r.name) = LOWER('Specialist') AND u.account_status = 'active'
    `, [specialistId]);

    if (specialistCheck.rows.length === 0) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'Specialist not found or not active'
      });
    }

    // Calculate price based on service
    let totalPrice = 0;
    if (serviceId) {
      const serviceResult = await pool.query(
        'SELECT base_price, price_per_person, specialist_id FROM specialist_services WHERE id = $1 AND is_active = true',
        [serviceId]
      );
      if (serviceResult.rows.length > 0) {
        const service = serviceResult.rows[0];
        // Verify service belongs to the specialist
        if (service.specialist_id !== specialistId) {
          return res.status(400).json({
            error: 'Validation Error',
            message: 'Service does not belong to this specialist'
          });
        }
        const pricePerPerson = parseFloat(service.price_per_person) || 0;
        totalPrice = parseFloat(service.base_price) + (pricePerPerson * guestCount);
      }
    }

    // Generate booking reference
    const bookingReference = require('crypto').randomBytes(4).toString('hex').toUpperCase();

    // Insert booking with tenant_id for multi-tenancy
    const insertQuery = `
      INSERT INTO specialist_bookings (
        tenant_id, booking_reference, service_id, specialist_id, client_id,
        booking_date, guest_count, total_price, status,
        event_type, event_city, event_address,
        contact_name, contact_phone, contact_email, special_requests,
        payment_status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9, $10, $11, $12, $13, $14, $15, 'pending')
      RETURNING *
    `;

    const result = await pool.query(insertQuery, [
      clientTenantId, bookingReference, serviceId, specialistId, clientId,
      bookingDate, guestCount, totalPrice,
      eventType, eventCity, eventAddress,
      contactName, contactPhone, contactEmail, specialRequests
    ]);

    res.status(201).json({
      message: 'Booking request submitted successfully',
      booking: {
        id: result.rows[0].id,
        bookingReference: result.rows[0].booking_reference,
        status: result.rows[0].status,
        totalPrice: parseFloat(result.rows[0].total_price),
        tenantId: result.rows[0].tenant_id
      }
    });
  } catch (error) {
    console.error('Error creating booking:', error);
    res.status(500).json({ error: 'Failed to create booking' });
  }
});

/**
 * POST /api/public/specialists/:id/testimonial
 * Submit a testimonial for a specialist after a completed booking
 * Only clients who have completed bookings with the specialist can submit testimonials
 */
router.post('/:id/testimonial', authenticateToken, async (req, res) => {
  try {
    const specialistId = req.params.id;
    const clientId = req.user.id;
    const clientTenantId = req.user.tenant_id;

    if (!clientTenantId) {
      return res.status(403).json({
        error: 'Forbidden',
        message: 'User is not associated with a valid tenant'
      });
    }

    const { bookingId, rating, review, eventType, eventDate } = req.body;

    // Validate required fields
    if (!review || !rating) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Rating and review are required'
      });
    }

    if (rating < 1 || rating > 5) {
      return res.status(400).json({
        error: 'Validation Error',
        message: 'Rating must be between 1 and 5'
      });
    }

    // Verify the client has a completed booking with this specialist
    const bookingCheck = await pool.query(`
      SELECT id, booking_date, event_type
      FROM specialist_bookings
      WHERE client_id = $1
        AND specialist_id = $2
        AND status = 'completed'
        ${bookingId ? 'AND id = $4' : ''}
      ORDER BY booking_date DESC
      LIMIT 1
    `, bookingId
      ? [clientId, specialistId, 'completed', bookingId]
      : [clientId, specialistId, 'completed']
    );

    if (bookingCheck.rows.length === 0) {
      return res.status(403).json({
        error: 'Forbidden',
        message: 'You can only leave a testimonial after a completed booking with this specialist'
      });
    }

    const completedBooking = bookingCheck.rows[0];

    // Check if client already submitted a testimonial for this booking
    const existingTestimonial = await pool.query(`
      SELECT id FROM specialist_testimonials
      WHERE specialist_id = $1 AND booking_id = $2
    `, [specialistId, completedBooking.id]);

    if (existingTestimonial.rows.length > 0) {
      return res.status(400).json({
        error: 'Duplicate',
        message: 'You have already submitted a testimonial for this booking'
      });
    }

    // Get client's name for the testimonial
    const clientInfo = await pool.query(`
      SELECT first_name, last_name, email FROM users WHERE id = $1
    `, [clientId]);

    const clientName = clientInfo.rows.length > 0
      ? `${clientInfo.rows[0].first_name} ${clientInfo.rows[0].last_name}`.trim()
      : 'Anonymous';

    // Get specialist's tenant_id for multi-tenancy
    const specialistInfo = await pool.query(`
      SELECT tenant_id FROM users WHERE id = $1
    `, [specialistId]);

    if (specialistInfo.rows.length === 0) {
      return res.status(404).json({ error: 'Specialist not found' });
    }

    const specialistTenantId = specialistInfo.rows[0].tenant_id;

    // Insert the testimonial
    const result = await pool.query(`
      INSERT INTO specialist_testimonials (
        specialist_id, tenant_id, client_id, booking_id,
        client_name, rating, review,
        event_type, event_date, is_public, is_featured
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, false)
      RETURNING *
    `, [
      specialistId,
      specialistTenantId,
      clientId,
      completedBooking.id,
      clientName,
      rating,
      review,
      eventType || completedBooking.event_type,
      eventDate || completedBooking.booking_date,
    ]);

    res.status(201).json({
      message: 'Thank you for your testimonial!',
      testimonial: result.rows[0]
    });
  } catch (error) {
    console.error('Error submitting testimonial:', error);
    res.status(500).json({ error: 'Failed to submit testimonial' });
  }
});

/**
 * GET /api/public/specialists/:id/can-review
 * Check if the current user can leave a testimonial for this specialist
 */
router.get('/:id/can-review', authenticateToken, async (req, res) => {
  try {
    const specialistId = req.params.id;
    const clientId = req.user.id;

    // Check for completed bookings without testimonials
    const result = await pool.query(`
      SELECT sb.id, sb.booking_date, sb.event_type
      FROM specialist_bookings sb
      LEFT JOIN specialist_testimonials st ON st.booking_id = sb.id
      WHERE sb.client_id = $1
        AND sb.specialist_id = $2
        AND sb.status = 'completed'
        AND st.id IS NULL
      ORDER BY sb.booking_date DESC
    `, [clientId, specialistId]);

    res.json({
      canReview: result.rows.length > 0,
      pendingBookings: result.rows.map(row => ({
        id: row.id,
        bookingDate: row.booking_date,
        eventType: row.event_type
      }))
    });
  } catch (error) {
    console.error('Error checking review eligibility:', error);
    res.status(500).json({ error: 'Failed to check review eligibility' });
  }
});

/**
 * GET /api/public/specialists/:id/availability
 * Get specialist availability for calendar preview (public endpoint)
 * Returns unavailable dates and weekly schedule for the next 3 months
 */
router.get('/:id/availability', async (req, res) => {
  try {
    const specialistId = req.params.id;
    const { month, year } = req.query;

    // Get current date info
    const now = new Date();
    const targetMonth = month ? parseInt(month) : now.getMonth() + 1;
    const targetYear = year ? parseInt(year) : now.getFullYear();

    // Get confirmed/pending bookings for this specialist (dates that are busy)
    const bookingsResult = await pool.query(`
      SELECT DISTINCT booking_date
      FROM specialist_bookings
      WHERE specialist_id = $1
        AND status IN ('pending', 'confirmed')
        AND booking_date >= CURRENT_DATE
        AND booking_date <= CURRENT_DATE + INTERVAL '90 days'
      ORDER BY booking_date
    `, [specialistId]);

    // For now, we'll use default weekly availability (Mon-Fri available)
    // In the future, this could be fetched from a specialist_availability table
    const defaultWeeklyAvailability = {
      monday: true,
      tuesday: true,
      wednesday: true,
      thursday: true,
      friday: true,
      saturday: false,
      sunday: false
    };

    // Get unavailable dates (busy with bookings)
    const unavailableDates = bookingsResult.rows.map(row => {
      const date = new Date(row.booking_date);
      return date.toISOString().split('T')[0];
    });

    res.json({
      specialistId,
      weeklyAvailability: defaultWeeklyAvailability,
      unavailableDates,
      month: targetMonth,
      year: targetYear
    });
  } catch (error) {
    console.error('Error fetching specialist availability:', error);
    res.status(500).json({ error: 'Failed to fetch availability' });
  }
});

module.exports = router;

