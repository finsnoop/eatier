const { authenticateToken, requireBusinessOwner, requireOwnedBusiness, optionalAuth, isAdmin } = require('../middleware/auth');
const express = require('express');
const pool = require('../config/database');
const router = express.Router();
const { setBusinessCuisines, refreshPriceClassification } = require('../utils/businessCuisines');
const { getBusinessCapabilities } = require('../services/subscriptionService');

// Get all businesses
router.get('/', optionalAuth, async (req, res) => {
    try {
      const {
        page = 1,
        limit = 10,
        type,
        country,
        cuisine,
        cuisines,
        priceRange,
        search
      } = req.query;
      const pageNum = Math.max(1, parseInt(page, 10) || 1);
      const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 10));
      const offset = (pageNum - 1) * limitNum;

      // Build the shared WHERE clauses once so the page query and the count query
      // cannot drift apart (previously `total` ignored every filter).
      const where = [`b.account_status != 'deleted'`];
      const params = [];
      const add = (sql, value) => {
        params.push(value);
        // replaceAll: some filters bind the same value in several places.
        where.push(sql.replaceAll('$?', `$${params.length}`));
      };

      if (type) add(` AND b.business_type = $?`, String(type));
      if (country) add(` AND b.country = $?`, String(country));
      if (priceRange) add(` AND b.price_range = $?`, String(priceRange));

      // Accept ?cuisine=a,b,c and ?cuisines=a&cuisines=b; match ANY.
      const cuisineList = []
        .concat(cuisines || [])
        .concat(cuisine ? String(cuisine).split(',') : [])
        .map(c => String(c).trim().toLowerCase())
        .filter(Boolean);
      if (cuisineList.length) {
        // Normalise slugs so 'Italian', 'italian' and 'Pad Thai' all match the
        // catalog slug stored in business_cuisines.cuisine_id.
        const slugged = [...new Set(cuisineList.map(c =>
          c.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
        ))].filter(Boolean);
        if (slugged.length) {
          add(` AND EXISTS (
                  SELECT 1
                    FROM business_cuisines bc
                    JOIN cuisines c ON c.id = bc.cuisine_id
                   WHERE bc.business_id = b.id
                     AND c.slug = ANY($?::text[])
              )`, slugged);
        }
      }

      if (search) {
        const term = String(search).trim();
        if (term) {
          // Matches name, description, address, city and cuisine name, so a
          // diner searching "pizza" finds a pizza place even when the owner
          // tagged it "Italian".
          add(` AND (
                  b.business_name ILIKE $?
               OR COALESCE(b.description, '') ILIKE $?
               OR COALESCE(b.address, '')      ILIKE $?
               OR COALESCE(b.city, '')         ILIKE $?
               OR EXISTS (
                    SELECT 1
                      FROM business_cuisines bc2
                      JOIN cuisines c2 ON c2.id = bc2.cuisine_id
                     WHERE bc2.business_id = b.id
                       AND c2.name ILIKE $?
               )
          )`, `%${term}%`);
        }
      }

      const whereSql = where.join('\n              ');

      const countResult = await pool.query(
        `SELECT count(*)::int AS total
           FROM public.businesses b
              JOIN public.users u ON b.owner_id = u.id
           WHERE ${whereSql}`,
        params
      );
      const total = countResult.rows[0]?.total || 0;

      // LIMIT/OFFSET are positional, so append them after all filter params.
      const listQuery = `
        SELECT
          b.*,
          u.first_name || ' ' || u.last_name as owner_name,
          u.email as owner_email
        FROM public.businesses b
        JOIN public.users u ON b.owner_id = u.id
        WHERE ${whereSql}
        ORDER BY b.is_featured DESC, b.created_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}
      `;
      const result = await pool.query(listQuery, [...params, limitNum, offset]);

    // Fetch the per-day opening hours for this page of businesses in ONE query.
    //
    // The owner-facing Hours tab writes to business_hours, but this endpoint previously
    // returned only the businesses.opens_at / closes_at columns - which nothing in the
    // owner UI ever writes. So an owner could set their hours and the public Open/Closed
    // badge would not change, because it was reading a different, permanently-NULL pair of
    // columns. Return the real rows so the badge reflects what was actually saved.
const businessIds = result.rows.map(b => b.id);

      // Fetch the relational cuisines (with display names) for this page in ONE query.
      // `businesses.cuisine_types` is the legacy slug array; the catalog join gives
      // us proper display names and lets the UI bind to the catalog dropdown.
      const cuisinesByBusiness = new Map();
      if (businessIds.length) {
        const cuisineResult = await pool.query(
          `SELECT bc.business_id, c.slug, c.name
             FROM business_cuisines bc
             JOIN cuisines c ON c.id = bc.cuisine_id
            WHERE bc.business_id = ANY($1::uuid[])
            ORDER BY bc.is_primary DESC, c.sort_order, c.name`,
          [businessIds]
        );
        for (const row of cuisineResult.rows) {
          const list = cuisinesByBusiness.get(row.business_id) || [];
          list.push({ slug: row.slug, name: row.name });
          cuisinesByBusiness.set(row.business_id, list);
        }
      }

      // Fetch business photos from the business_photos table
      // The businesses.profile_photos column is legacy; actual photos are in business_photos
      const photosByBusiness = new Map();
      if (businessIds.length) {
        const photosResult = await pool.query(
          `SELECT business_id, photo_url, photo_type, is_primary
             FROM business_photos
            WHERE business_id = ANY($1::uuid[])
            ORDER BY is_primary DESC, display_order ASC`,
          [businessIds]
        );
        
        // Get the base URL for constructing photo URLs
        const baseUrl = process.env.API_BASE_URL || `http://localhost:${process.env.PORT || 3001}`;
        
        for (const row of photosResult.rows) {
          const list = photosByBusiness.get(row.business_id) || [];
          // Construct full URL from relative path
          let photoUrl = row.photo_url;
          if (photoUrl && !photoUrl.startsWith('http')) {
            photoUrl = `${baseUrl}${photoUrl}`;
          }
          list.push(photoUrl);
          photosByBusiness.set(row.business_id, list);
        }
      }

      const hoursByBusiness = new Map();
    if (businessIds.length) {
      const hoursResult = await pool.query(
        `SELECT business_id, day_of_week, open_time, close_time, is_closed
           FROM business_hours
          WHERE business_id = ANY($1::uuid[])
          ORDER BY day_of_week`,
        [businessIds]
      );
      for (const row of hoursResult.rows) {
        const list = hoursByBusiness.get(row.business_id) || [];
        list.push({
          dayOfWeek: row.day_of_week,
          // TIME columns come back as 'HH:MM:SS'; trim to the 'HH:MM' an <input type="time"> expects.
          openTime: row.open_time ? String(row.open_time).slice(0, 5) : null,
          closeTime: row.close_time ? String(row.close_time).slice(0, 5) : null,
          isClosed: row.is_closed
        });
        hoursByBusiness.set(row.business_id, list);
      }
    }

    const businesses = result.rows.map(business => ({
      id: business.id,
      ownerId: business.owner_id,
      ownerName: business.owner_name,
      ownerEmail: isAdmin(req) ? business.owner_email : undefined,
      businessName: business.business_name,
      businessType: business.business_type,
      cuisineTypes: business.cuisine_types || [], // Array of cuisine slugs (legacy)
      // Catalog-backed cuisines with display names: [{ slug, name }].
      cuisines: cuisinesByBusiness.get(business.id) || [],
      email: business.email,
      phone: business.phone,
      country: business.country,
      address: business.address,
      sustainabilityEthos: business.sustainability_ethos,
      // Legacy single-window columns, kept for existing consumers. Prefer `hours`.
      opensAt: business.opens_at,
      closesAt: business.closes_at,
      // The per-day hours the owner actually set. Null when they have never set any,
      // which callers should treat as "assume open" rather than "closed".
      hours: hoursByBusiness.get(business.id) || null,
      // The API already selected these columns all along and then used to drop them, which is why
      // every restaurant card showed "New" and "No reviews yet" regardless of reviews.
      averageRating: business.average_rating !== undefined && business.average_rating !== null
        ? parseFloat(business.average_rating) : 0,
      totalReviews: business.total_reviews || 0,
      facilities: business.facilities || [],
      locationLinks: business.location_links || [],
      bio: business.bio,
      // Use photos from business_photos table, not the legacy profile_photos column
      profilePhotos: photosByBusiness.get(business.id) || [],
      backgroundImage: business.background_image,
      accountStatus: business.account_status,
      priceRange: business.price_range, // Auto-calculated based on menu prices
      createdAt: business.created_at,
      updatedAt: business.updated_at
    }));

res.json({
        businesses,
        total,
        pagination: {
          page: pageNum,
          limit: limitNum,
          total,
          totalPages: Math.ceil(total / limitNum),
          hasMore: offset + businesses.length < total
        }
      });

  } catch (error) {
    console.error('Error fetching businesses:', error);
    res.status(500).json({ error: 'Failed to fetch businesses' });
  }
});

// Get business by ID or slug (PUBLIC endpoint)
router.get('/:businessId', optionalAuth, async (req, res) => {
  try {
    const { businessId } = req.params;

    // Check if businessId is a UUID or a slug
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const isUUID = uuidRegex.test(businessId);

    // Query by UUID or slug
    const query = `
      SELECT
        b.*,
        u.first_name || ' ' || u.last_name as owner_name,
        u.email as owner_email
      FROM businesses b
      JOIN users u ON b.owner_id = u.id
      WHERE ${isUUID ? 'b.id = $1' : 'b.slug = $1'} AND b.account_status != 'deleted'
    `;

const result = await pool.query(query, [businessId]);
  
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Business not found' });
      }

      // Catalog cuisines with display names for the detail page.
      let detailCuisines = [];
      try {
        const cuisineResult = await pool.query(
          `SELECT c.slug, c.name
             FROM business_cuisines bc
             JOIN cuisines c ON c.id = bc.cuisine_id
            WHERE bc.business_id = $1
            ORDER BY bc.is_primary DESC, c.sort_order, c.name`,
          [result.rows[0].id]
        );
        detailCuisines = cuisineResult.rows;
      } catch (cuisineError) {
        // Migration 050 may not have run yet on this environment; fall back to
        // the legacy slug array rather than failing the whole page.
        console.error('Error fetching business cuisines:', cuisineError.message);
      }

    const business = result.rows[0];

    // Fetch business hours from business_hours table
    const hoursResult = await pool.query(`
      SELECT day_of_week, open_time, close_time, is_closed
      FROM business_hours
      WHERE business_id = $1
      ORDER BY day_of_week
    `, [businessId]);

    // Fetch business photos from business_photos table
    const photosResult = await pool.query(`
      SELECT photo_url, photo_type, is_primary
      FROM business_photos
      WHERE business_id = $1
      ORDER BY is_primary DESC, display_order ASC
    `, [businessId]);

    // Get the base URL for constructing photo URLs
    const baseUrl = process.env.API_BASE_URL || `http://localhost:${process.env.PORT || 3001}`;
    
    const profilePhotos = photosResult.rows.map(row => {
      // Construct full URL from relative path
      let photoUrl = row.photo_url;
      if (photoUrl && !photoUrl.startsWith('http')) {
        photoUrl = `${baseUrl}${photoUrl}`;
      }
      return photoUrl;
    });

    // What this venue offers diners right now depends on its owner's plan
    const capabilities = await getBusinessCapabilities(business.id);

    res.json({
      business: {
        id: business.id,
        capabilities,
        socialLinks: capabilities.socialLinks ? (business.social_links || {}) : {},
        brandColor: capabilities.branding ? business.brand_color : null,
        brandLogoUrl: capabilities.branding ? business.brand_logo_url : null,
        ownerId: business.owner_id,
        ownerName: business.owner_name,
        ownerEmail: isAdmin(req) ? business.owner_email : undefined,
        businessName: business.business_name,
        businessType: business.business_type,
        // Legacy slug array, kept for existing consumers.
        cuisineTypes: business.cuisine_types || [],
        // Catalog-backed cuisines with display names: [{ slug, name }].
 cuisines: detailCuisines,
        email: business.email,
        phone: business.phone,
        country: business.country,
        address: business.address,
        sustainabilityEthos: business.sustainability_ethos,
        opensAt: business.opens_at,
        closesAt: business.closes_at,
        facilities: business.facilities || [],
        locationLinks: business.location_links || [],
        bio: business.bio,
        // Use photos from business_photos table, not the legacy profile_photos column
        profilePhotos: profilePhotos,
        backgroundImage: business.background_image,
        accountStatus: business.account_status,
        priceRange: business.price_range, // Auto-calculated based on menu prices
        freezeUntil: business.freeze_until,
        freezeDuration: business.freeze_duration,
        // Same camelCase / 'HH:MM' shape the list endpoint returns, so a caller can use
        // one format for both. Previously these were raw rows (snake_case keys, and TIME
        // values serialised as 'HH:MM:SS' which an <input type="time"> rejects).
        hours: hoursResult.rows.length
          ? hoursResult.rows.map(row => ({
              dayOfWeek: row.day_of_week,
              openTime: row.open_time ? String(row.open_time).slice(0, 5) : null,
              closeTime: row.close_time ? String(row.close_time).slice(0, 5) : null,
              isClosed: row.is_closed
            }))
          : null,
        averageRating: business.average_rating !== undefined && business.average_rating !== null
          ? parseFloat(business.average_rating) : 0,
        totalReviews: business.total_reviews || 0,
        createdAt: business.created_at,
        updatedAt: business.updated_at
      }
    });

  } catch (error) {
    console.error('Error fetching business:', error);
    res.status(500).json({ error: 'Failed to fetch business' });
  }
});

// Create new business
router.post('/', authenticateToken, requireBusinessOwner, async (req, res) => {
  try {
    const {
      businessName,
      businessType,
      email,
      phone,
      country,
      address,
      sustainabilityEthos,
      opensAt,
      closesAt,
facilities = [],
        locationLinks = [],
        bio,
        cuisines
      } = req.body;

    // Validate required fields
    const ownerId = req.user.id;
    if (!ownerId || !businessName || !businessType || !email || !phone || !country) {
      return res.status(400).json({
        error: 'Owner ID, business name, type, email, phone, and country are required'
      });
    }

    // Check if owner exists
    const ownerCheck = await pool.query('SELECT id FROM users WHERE id = $1', [ownerId]);
    if (ownerCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Owner not found' });
    }

    const result = await pool.query(`
      INSERT INTO businesses (
        tenant_id, owner_id, business_name, business_type, email, phone, country,
        address, sustainability_ethos, opens_at, closes_at, facilities,
        location_links, bio
      )
      VALUES ((SELECT tenant_id FROM users WHERE id = $1), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      RETURNING *
    `, [
      ownerId, businessName, businessType, email, phone, country,
      address, sustainabilityEthos, opensAt, closesAt, facilities,
      locationLinks, bio
    ]);

const business = result.rows[0];
  
      // Persist cuisines to the relational catalog. Without this the business
      // had cuisine_types = NULL and was invisible to the cuisine filter.
      let savedCuisines = { slugs: [], cuisines: [], unknown: [] };
      try {
        savedCuisines = await setBusinessCuisines(pool, business.id, cuisines, {
          primarySlug: Array.isArray(cuisines) ? cuisines[0] : cuisines
        });
      } catch (cuisineError) {
        // Migration 050 may not be applied on this environment; do not fail
        // business creation, just report that cuisines were not saved.
        console.error('Error saving business cuisines:', cuisineError.message);
      }
  
      res.status(201).json({
        message: 'Business created successfully',
        business: {
          id: business.id,
          ownerId: business.owner_id,
          businessName: business.business_name,
          businessType: business.business_type,
          // Catalog objects, matching the list/detail endpoints.
          cuisines: savedCuisines.cuisines,
          unknownCuisines: savedCuisines.unknown,
        email: business.email,
        phone: business.phone,
        country: business.country,
        address: business.address,
        sustainabilityEthos: business.sustainability_ethos,
        opensAt: business.opens_at,
        closesAt: business.closes_at,
        facilities: business.facilities || [],
        locationLinks: business.location_links || [],
        bio: business.bio,
        accountStatus: business.account_status,
        createdAt: business.created_at
      }
    });

  } catch (error) {
    console.error('Error creating business:', error);
    res.status(500).json({ error: 'Failed to create business' });
  }
});

// Update business
router.put('/:businessId', authenticateToken, requireBusinessOwner, requireOwnedBusiness, async (req, res) => {
  try {
    const { businessId } = req.params;
    const {
      businessName,
      businessType,
      email,
      phone,
      country,
      address,
      sustainabilityEthos,
      opensAt,
      closesAt,
      facilities,
      locationLinks,
      bio,
      profilePhotos,
        backgroundImage,
        cuisines
    } = req.body;

    // Build dynamic update query
    const updates = [];
    const values = [];
    let paramCount = 1;

    if (businessName !== undefined) {
      updates.push(`business_name = $${paramCount++}`);
      values.push(businessName);
    }
    if (businessType !== undefined) {
      updates.push(`business_type = $${paramCount++}`);
      values.push(businessType);
    }
    if (email !== undefined) {
      updates.push(`email = $${paramCount++}`);
      values.push(email);
    }
    if (phone !== undefined) {
      updates.push(`phone = $${paramCount++}`);
      values.push(phone);
    }
    if (country !== undefined) {
      updates.push(`country = $${paramCount++}`);
      values.push(country);
    }
    if (address !== undefined) {
      updates.push(`address = $${paramCount++}`);
      values.push(address);
    }
    if (sustainabilityEthos !== undefined) {
      updates.push(`sustainability_ethos = $${paramCount++}`);
      values.push(sustainabilityEthos);
    }
    if (opensAt !== undefined) {
      updates.push(`opens_at = $${paramCount++}`);
      values.push(opensAt);
    }
    if (closesAt !== undefined) {
      updates.push(`closes_at = $${paramCount++}`);
      values.push(closesAt);
    }
    if (facilities !== undefined) {
      updates.push(`facilities = $${paramCount++}`);
      values.push(facilities);
    }
    if (locationLinks !== undefined) {
      updates.push(`location_links = $${paramCount++}`);
      values.push(locationLinks);
    }
    if (bio !== undefined) {
      updates.push(`bio = $${paramCount++}`);
      values.push(bio);
    }
    if (profilePhotos !== undefined) {
      updates.push(`profile_photos = $${paramCount++}`);
      values.push(profilePhotos);
    }
    if (backgroundImage !== undefined) {
      updates.push(`background_image = $${paramCount++}`);
      values.push(backgroundImage);
    }

// `cuisines` is written to the relational catalog rather than to the
      // businesses row, so a cuisines-only request legitimately produces no SQL
      // SET clause. Fetch the row instead of rejecting it.
      if (updates.length === 0 && cuisines === undefined) {
        return res.status(400).json({ error: 'No fields to update' });
      }

      let result;
      if (updates.length > 0) {
        values.push(businessId);
        const query = `
          UPDATE businesses
          SET ${updates.join(', ')}
          WHERE id = $${paramCount} AND account_status != 'deleted'
          RETURNING *
        `;
        result = await pool.query(query, values);

        if (result.rows.length === 0) {
          return res.status(404).json({ error: 'Business not found' });
        }
      } else {
result = await pool.query(
            `SELECT * FROM businesses
              WHERE id = $1 AND account_status != 'deleted'`,
            [businessId]
          );
          if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Business not found' });
          }
        }

      const business = result.rows[0];
  
      // Cuisines live in the relational catalog, not in the businesses row, so
      // they are written separately. Only when the client sends the field -
      // an absent field must not wipe existing cuisines.
      let savedCuisines = null;
      let unknownCuisines = [];
      if (cuisines !== undefined) {
        try {
          const written = await setBusinessCuisines(pool, business.id, cuisines, {
            primarySlug: Array.isArray(cuisines) ? cuisines[0] : cuisines
          });
          savedCuisines = written.cuisines;
          unknownCuisines = written.unknown;
          // Re-read so the response reflects the trigger-updated column.
          const refreshed = await pool.query(
            'SELECT cuisine_types FROM businesses WHERE id = $1', [business.id]
          );
          business.cuisine_types = refreshed.rows[0]?.cuisine_types || [];
        } catch (cuisineError) {
          console.error('Error saving business cuisines:', cuisineError.message);
        }
      }
  
      res.json({
        message: 'Business updated successfully',
        business: {
          id: business.id,
          ownerId: business.owner_id,
          businessName: business.business_name,
          businessType: business.business_type,
          cuisineTypes: business.cuisine_types || [],
          cuisines: savedCuisines,
          unknownCuisines,
        email: business.email,
        phone: business.phone,
        country: business.country,
        address: business.address,
        sustainabilityEthos: business.sustainability_ethos,
        opensAt: business.opens_at,
        closesAt: business.closes_at,
        facilities: business.facilities || [],
        locationLinks: business.location_links || [],
        bio: business.bio,
        profilePhotos: business.profile_photos || [],
        backgroundImage: business.background_image,
        accountStatus: business.account_status,
        updatedAt: business.updated_at
      }
    });

  } catch (error) {
    console.error('Error updating business:', error);
    res.status(500).json({ error: 'Failed to update business' });
  }
});

// Freeze business account
router.post('/:businessId/freeze', authenticateToken, requireBusinessOwner, requireOwnedBusiness, async (req, res) => {
  try {
    const { businessId } = req.params;
    const { duration, reason } = req.body;

    if (!duration) {
      return res.status(400).json({ error: 'Freeze duration is required' });
    }

    let freezeUntil = null;

    if (duration !== 'indefinite') {
      const now = new Date();
      switch (duration) {
        case '1_week':
          freezeUntil = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
          break;
        case '1_month':
          freezeUntil = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
          break;
        case '6_months':
          freezeUntil = new Date(now.getTime() + 180 * 24 * 60 * 60 * 1000);
          break;
        default:
          return res.status(400).json({ error: 'Invalid freeze duration' });
      }
    }

    const result = await pool.query(`
      UPDATE businesses
      SET
        account_status = 'frozen',
        freeze_until = $1,
        freeze_duration = $2,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $3 AND account_status = 'active'
      RETURNING id, account_status, freeze_until, freeze_duration
    `, [freezeUntil, duration, businessId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Business not found or already frozen' });
    }

    res.json({
      message: 'Business account frozen successfully',
      accountStatus: result.rows[0].account_status,
      freezeUntil: result.rows[0].freeze_until,
      freezeDuration: result.rows[0].freeze_duration
    });

  } catch (error) {
    console.error('Error freezing business account:', error);
    res.status(500).json({ error: 'Failed to freeze business account' });
  }
});

// Delete business
router.delete('/:businessId', authenticateToken, requireBusinessOwner, requireOwnedBusiness, async (req, res) => {
  try {
    const { businessId } = req.params;
    const { confirmDelete } = req.body;

    if (!confirmDelete) {
      return res.status(400).json({ error: 'Business deletion must be confirmed' });
    }

    const result = await pool.query(`
      UPDATE businesses
      SET
        account_status = 'deleted',
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND account_status != 'deleted'
      RETURNING id
    `, [businessId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Business not found or already deleted' });
    }

    res.json({
      message: 'Business deleted successfully'
    });

  } catch (error) {
    console.error('Error deleting business:', error);
    res.status(500).json({ error: 'Failed to delete business' });
  }
});

module.exports = router;
