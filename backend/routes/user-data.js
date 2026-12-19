const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken } = require('../middleware/auth');

// Apply authentication to all routes
// Only this router's own paths require sign-in. A blanket router.use(authenticateToken)
// also intercepted every other /api/users/* request (it is mounted first), which made
// public profiles (/api/users/:id/profile) demand a login.
router.use((req, res, next) =>
  (/^\/[^/]+\/(stats|activity|favorites|recommendations)(\/|$)/.test(req.path) ? authenticateToken(req, res, next) : next()));

// ===================================
// USER STATISTICS
// ===================================

/**
 * GET /api/users/:userId/stats
 * Get user statistics (reviews, bookings, favorites, photos)
 */
router.get('/:userId/stats', async (req, res) => {
  try {
    const { userId } = req.params;
    const tenantId = req.user.tenant_id;
    const userEmail = req.user.email;

    // Verify user can access this data (own data or admin)
    if (req.user.id !== userId && !(req.user.roles || []).includes('Itiyum Admin')) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Get review count (filtered by user_id and tenant_id for proper multi-tenancy)
    const reviewsResult = await pool.query(`
      SELECT COUNT(*) as count FROM reviews
      WHERE user_id = $1 AND tenant_id = $2 AND status = 'published'
    `, [userId, tenantId]);

    // Get restaurant booking count (include guest bookings made with user's email)
    const restaurantBookingsResult = await pool.query(`
      SELECT COUNT(*) as count FROM bookings
      -- Bookings live in the restaurant's tenant, not the diner's: ownership is the boundary
      WHERE (user_id = $1 OR (user_id IS NULL AND LOWER(contact_email) = LOWER($3))) AND $2::uuid IS NOT NULL
    `, [userId, tenantId, userEmail]);

    // Get specialist/chef booking count
    const specialistBookingsResult = await pool.query(`
      SELECT COUNT(*) as count FROM specialist_bookings
      WHERE client_id = $1 AND tenant_id = $2
    `, [userId, tenantId]);

    // Get unique restaurants visited (based on page views)
    const restaurantsVisitedResult = await pool.query(`
      SELECT COUNT(DISTINCT business_id) as count
      FROM page_view_events
      WHERE user_id = $1 AND tenant_id = $2 AND page_type = 'profile'
    `, [userId, tenantId]);

    // Total bookings = restaurant + specialist
    const totalBookings = parseInt(restaurantBookingsResult.rows[0].count) + parseInt(specialistBookingsResult.rows[0].count);

    // Restaurants visited = unique page views
    const restaurantsVisited = parseInt(restaurantsVisitedResult.rows[0].count) || 0;

    // Get favorites count
    const favoritesResult = await pool.query(`
      SELECT COUNT(*) as count FROM favorites
      WHERE user_id = $1 AND tenant_id = $2
    `, [userId, tenantId]);

    // Get photos count (from reviews with images - images is JSONB)
    // Use CASE to safely handle non-array values and avoid jsonb_array_length errors
    const photosResult = await pool.query(`
      SELECT COUNT(*) as count FROM reviews
      WHERE user_id = $1 AND tenant_id = $2
        AND images IS NOT NULL
        AND CASE
              WHEN jsonb_typeof(images) = 'array' THEN jsonb_array_length(images) > 0
              ELSE false
            END
    `, [userId, tenantId]);

    res.json({
      totalReviews: parseInt(reviewsResult.rows[0].count),
      totalBookings: totalBookings,
      totalFavorites: parseInt(favoritesResult.rows[0].count),
      totalPhotos: parseInt(photosResult.rows[0].count),
      restaurantsVisited: restaurantsVisited  // Add this for the dashboard
    });

  } catch (error) {
    console.error('Error fetching user stats:', error);
    res.status(500).json({ error: 'Failed to fetch user statistics' });
  }
});

// ===================================
// USER ACTIVITY
// ===================================

/**
 * GET /api/users/:userId/activity
 * Get user recent activity (reviews, bookings, favorites)
 */
router.get('/:userId/activity', async (req, res) => {
  try {
    const { userId } = req.params;
    const { limit = 10 } = req.query;
    const tenantId = req.user.tenant_id;
    const userEmail = req.user.email;

    // Verify user can access this data
    if (req.user.id !== userId && !(req.user.roles || []).includes('Itiyum Admin')) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Get recent reviews (filtered by tenant_id for multi-tenancy)
    const reviewsQuery = `
      SELECT
        r.id,
        'review' as type,
        b.business_name,
        'Wrote a review' as action,
        r.rating,
        r.created_at
      FROM reviews r
      JOIN businesses b ON r.business_id = b.id
      WHERE r.user_id = $1 AND r.tenant_id = $2 AND r.status = 'published'
      ORDER BY r.created_at DESC
      LIMIT $3
    `;

    // Get recent bookings (include guest bookings made with user's email)
    const bookingsQuery = `
      SELECT
        bk.id,
        'booking' as type,
        b.business_name,
        'Made a booking' as action,
        bk.status,
        bk.created_at
      FROM bookings bk
      JOIN businesses b ON bk.business_id = b.id
      WHERE (bk.user_id = $1 AND $2::uuid IS NOT NULL)
         OR (bk.user_id IS NULL AND LOWER(bk.contact_email) = LOWER($4))
      ORDER BY bk.created_at DESC
      LIMIT $3
    `;

    // Get recent favorites
    const favoritesQuery = `
      SELECT
        f.id,
        'favorite' as type,
        b.business_name,
        'Added to favorites' as action,
        f.created_at
      FROM favorites f
      JOIN businesses b ON f.business_id = b.id
      WHERE f.user_id = $1 AND f.tenant_id = $2
      ORDER BY f.created_at DESC
      LIMIT $3
    `;

    // Execute all queries
    const [reviews, bookings, favorites] = await Promise.all([
      pool.query(reviewsQuery, [userId, tenantId, limit]),
      pool.query(bookingsQuery, [userId, tenantId, limit, userEmail]),
      pool.query(favoritesQuery, [userId, tenantId, limit])
    ]);

    // Combine and sort by date
    const activities = [
      ...reviews.rows,
      ...bookings.rows,
      ...favorites.rows
    ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
     .slice(0, parseInt(limit));

    res.json({ activities });

  } catch (error) {
    console.error('Error fetching user activity:', error);
    res.status(500).json({ error: 'Failed to fetch user activity' });
  }
});

// ===================================
// USER FAVORITES
// ===================================

/**
 * GET /api/users/:userId/favorites
 * Get user's favorite businesses
 */
router.get('/:userId/favorites', async (req, res) => {
  try {
    const { userId } = req.params;
    const { page = 1, limit = 10 } = req.query;
    const offset = (page - 1) * limit;
    const tenantId = req.user.tenant_id;

    // Verify user can access this data
    if (req.user.id !== userId && !(req.user.roles || []).includes('Itiyum Admin')) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Query by user_id and tenant_id for proper multi-tenancy
    const result = await pool.query(`
      SELECT
        f.id,
        f.user_id,
        f.business_id,
        b.business_name,
        b.business_type,
        b.address,
        (SELECT AVG(rating) FROM reviews WHERE business_id = b.id AND status = 'published') as business_rating,
        f.created_at
      FROM favorites f
      JOIN businesses b ON f.business_id = b.id
      WHERE f.user_id = $1 AND f.tenant_id = $2
      ORDER BY f.created_at DESC
      LIMIT $3 OFFSET $4
    `, [userId, tenantId, limit, offset]);

    // Get total count
    const countResult = await pool.query(`
      SELECT COUNT(*) FROM favorites
      WHERE user_id = $1 AND tenant_id = $2
    `, [userId, tenantId]);

    const totalCount = parseInt(countResult.rows[0].count);

    res.json({
      favorites: result.rows,
      total: totalCount,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        hasMore: result.rows.length === parseInt(limit)
      }
    });

  } catch (error) {
    console.error('Error fetching favorites:', error);
    res.status(500).json({ error: 'Failed to fetch favorites' });
  }
});

/**
 * POST /api/users/:userId/favorites
 * Add a business to favorites
 */
router.post('/:userId/favorites', async (req, res) => {
  try {
    const { userId } = req.params;
    const { business_id } = req.body;
    const tenantId = req.user.tenant_id;

    // Verify user can modify this data
    if (req.user.id !== userId) {
      return res.status(403).json({ error: 'Access denied' });
    }

    if (!business_id) {
      return res.status(400).json({ error: 'Business ID is required' });
    }

    // Check if already favorited (with tenant_id for multi-tenancy)
    const existingResult = await pool.query(`
      SELECT id FROM favorites
      WHERE user_id = $1 AND business_id = $2 AND tenant_id = $3
    `, [userId, business_id, tenantId]);

    if (existingResult.rows.length > 0) {
      return res.status(400).json({ error: 'Business already in favorites' });
    }

    // Add to favorites with user's tenant_id
    const result = await pool.query(`
      INSERT INTO favorites (user_id, business_id, tenant_id)
      VALUES ($1, $2, $3)
      RETURNING *
    `, [userId, business_id, tenantId]);

    res.status(201).json({
      message: 'Added to favorites',
      favorite: result.rows[0]
    });

  } catch (error) {
    console.error('Error adding favorite:', error);
    res.status(500).json({ error: 'Failed to add favorite' });
  }
});

/**
 * DELETE /api/users/:userId/favorites/:favoriteId
 * Remove a business from favorites
 */
router.delete('/:userId/favorites/:favoriteId', async (req, res) => {
  try {
    const { userId, favoriteId } = req.params;
    const tenantId = req.user.tenant_id;

    // Verify user can modify this data
    if (req.user.id !== userId) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Delete favorite (with tenant_id for multi-tenancy)
    const result = await pool.query(`
      DELETE FROM favorites
      WHERE id = $1 AND user_id = $2 AND tenant_id = $3
      RETURNING id
    `, [favoriteId, userId, tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Favorite not found' });
    }

    res.json({ message: 'Removed from favorites' });

  } catch (error) {
    console.error('Error removing favorite:', error);
    res.status(500).json({ error: 'Failed to remove favorite' });
  }
});

// ===================================
// USER RECOMMENDATIONS
// ===================================

/**
 * GET /api/users/:userId/recommendations
 * Get personalized restaurant recommendations for user based on:
 * - Page views (restaurants they've clicked on)
 * - Favorites
 * - Reviews
 * - User preferences
 * - Similar users' behavior
 */
router.get('/:userId/recommendations', async (req, res) => {
  try {
    const { userId } = req.params;
    const { limit = 10 } = req.query;
    const tenantId = req.user.tenant_id;

    // Verify user can access this data
    if (req.user.id !== userId && !(req.user.roles || []).includes('Itiyum Admin')) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Get user preferences
    const prefsResult = await pool.query(
      `SELECT cuisine_preferences, dietary_restrictions, price_preference
       FROM user_preferences WHERE user_id = $1 AND tenant_id = $2`,
      [userId, tenantId]
    );
    const prefs = prefsResult.rows[0];

    // Get businesses the user has already favorited or reviewed (exclude from recommendations)
    const excludeResult = await pool.query(
      `SELECT DISTINCT business_id FROM (
        SELECT business_id FROM favorites WHERE user_id = $1 AND tenant_id = $2
        UNION
        SELECT business_id FROM reviews WHERE user_id = $1 AND tenant_id = $2
      ) excluded`,
      [userId, tenantId]
    );
    const excludeIds = excludeResult.rows.map(r => r.business_id);

    // Get businesses the user has viewed (for collaborative filtering)
    const viewedResult = await pool.query(
      `SELECT business_id, COUNT(*) as view_count
       FROM page_view_events
       WHERE user_id = $1 AND tenant_id = $2 AND page_type = 'profile'
       GROUP BY business_id
       ORDER BY view_count DESC
       LIMIT 10`,
      [userId, tenantId]
    );
    const viewedBusinessIds = viewedResult.rows.map(r => r.business_id);

    // Get cuisine types from viewed businesses for collaborative filtering
    let viewedCuisines = [];
    if (viewedBusinessIds.length > 0) {
      const cuisinesResult = await pool.query(`
        SELECT DISTINCT unnest(cuisine_types) as cuisine
        FROM businesses
        WHERE id = ANY($1::uuid[])
      `, [viewedBusinessIds]);
      viewedCuisines = cuisinesResult.rows.map(r => r.cuisine);
    }

    // Build smart recommendation query with scoring
    let query = `
      SELECT
        b.id,
        b.business_name as name,
        b.cuisine_types as cuisine,
        b.price_range as "priceRange",
        COALESCE(b.cover_image_url, b.logo_url, b.profile_photos->0->>'url', b.profile_photos->>0) as image,
        b.address,
        COALESCE(AVG(r.rating), 0) as "avgRating",
        COUNT(DISTINCT r.id) as review_count,
        -- Scoring system
        (
          -- Base score: average rating
          COALESCE(AVG(r.rating), 0) * 10 +
          -- Cuisine match bonus
          CASE
            WHEN $2::text[] IS NOT NULL AND b.cuisine_types && $2::text[] THEN 20
            ELSE 0
          END +
          -- Similar to viewed restaurants (collaborative filtering)
          CASE
            WHEN $3::text[] IS NOT NULL AND b.cuisine_types && $3::text[] THEN 15
            ELSE 0
          END +
          -- Popularity bonus
          (COUNT(DISTINCT r.id) / 10.0)
        ) as recommendation_score
      FROM businesses b
      LEFT JOIN reviews r ON b.id = r.business_id AND r.status = 'published'
      WHERE b.account_status = 'active'
        AND b.tenant_id = $1
    `;

    const params = [tenantId, prefs?.cuisine_preferences || null, viewedCuisines.length > 0 ? viewedCuisines : null];
    let paramIndex = 4;

    // Exclude already interacted businesses
    if (excludeIds.length > 0) {
      query += ` AND b.id != ALL($${paramIndex}::uuid[])`;
      params.push(excludeIds);
      paramIndex++;
    }

    query += `
      GROUP BY b.id, b.business_name, b.cuisine_types, b.price_range, b.cover_image_url, b.logo_url, b.profile_photos, b.address
      ORDER BY recommendation_score DESC, review_count DESC
      LIMIT $${paramIndex}
    `;
    params.push(parseInt(limit));

    const result = await pool.query(query, params);

    const businesses = result.rows.map(b => ({
      id: b.id,
      name: b.name,
      cuisine: Array.isArray(b.cuisine) ? b.cuisine : (b.cuisine ? [b.cuisine] : []),
      rating: parseFloat(b.avgRating) || 0,
      avgRating: parseFloat(b.avgRating) || 0,
      image: b.image,
      logo: b.image,
      address: b.address,
      priceRange: b.priceRange || '$$',
      reviewCount: parseInt(b.review_count) || 0
    }));

    res.json({ businesses });

  } catch (error) {
    console.error('Error fetching recommendations:', error);
    res.status(500).json({ error: 'Failed to fetch recommendations' });
  }
});

module.exports = router;

