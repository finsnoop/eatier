const express = require('express');
const router = express.Router();
const pool = require('../config/database');

/**
 * GET /api/search?q=...&limit=20
 * Public search across venues, dishes, specialists and blog posts. Used by the website
 * header search and the iOS / Android apps.
 *
 * Only public data is searched: never other people's bookings, reviews or accounts.
 * (The previous version imported the pool incorrectly, so every query failed, and then
 * answered with made-up demo restaurants. A failure now returns a real error.)
 */
router.get('/', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
  if (q.length < 2) return res.json({ results: [], total: 0, hasMore: false });

  // Escape LIKE wildcards so "%" or "_" in the query match literally.
  const term = `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const per = limit + 1;

  const queries = [
    `SELECT b.id::text AS id, 'business' AS type, b.business_name AS title,
            COALESCE(NULLIF(array_to_string(b.cuisine_types, ', '), ''), b.city, b.business_type) AS subtitle,
            LEFT(COALESCE(b.description, b.bio, ''), 150) AS description,
            COALESCE(b.logo_url, b.background_image) AS image_url,
            '/restaurants/' || b.id AS link, '🍽️' AS icon, 1 AS priority
     FROM businesses b
     WHERE COALESCE(b.account_status, 'active') = 'active' AND COALESCE(b.status, 'active') = 'active'
       AND (LOWER(b.business_name) LIKE $1 OR LOWER(COALESCE(b.description, '')) LIKE $1
            OR LOWER(COALESCE(b.city, '')) LIKE $1
            OR EXISTS (SELECT 1 FROM unnest(COALESCE(b.cuisine_types, '{}'::text[])) c WHERE LOWER(c) LIKE $1))
     ORDER BY (LOWER(b.business_name) LIKE $1) DESC, COALESCE(b.average_rating, 0) DESC
     LIMIT $2`,
    `SELECT m.id::text AS id, 'menu_item' AS type, m.title AS title,
            b.business_name || ' · R' || TO_CHAR(m.price, 'FM999990.00') AS subtitle,
            LEFT(COALESCE(m.description, ''), 150) AS description, m.background_image AS image_url,
            '/restaurants/' || b.id AS link, '🍕' AS icon, 2 AS priority
     FROM menus m
     JOIN businesses b ON b.id = m.business_id
     WHERE m.is_active = true AND COALESCE(b.account_status, 'active') = 'active'
       AND (LOWER(m.title) LIKE $1 OR LOWER(COALESCE(m.description, '')) LIKE $1 OR LOWER(m.category) LIKE $1)
     LIMIT $2`,
    `SELECT u.id::text AS id, 'user' AS type, TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) AS title,
            'Food specialist' AS subtitle, LEFT(COALESCE(u.bio, ''), 150) AS description,
            u.profile_photo AS image_url, '/specialists/' || u.id AS link, '👨‍🍳' AS icon, 3 AS priority
     FROM users u
     JOIN user_roles ur ON ur.user_id = u.id
     JOIN roles r ON r.id = ur.role_id AND LOWER(r.name) = 'specialist'
     WHERE u.account_status = 'active'
       AND (LOWER(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) LIKE $1 OR LOWER(COALESCE(u.bio, '')) LIKE $1)
     LIMIT $2`,
    `SELECT bp.id::text AS id, 'post' AS type, bp.title AS title, COALESCE(bp.category, 'Blog') AS subtitle,
            LEFT(COALESCE(bp.excerpt, ''), 150) AS description, bp.featured_image AS image_url,
            '/blog/' || bp.slug AS link, '📝' AS icon, 4 AS priority
     FROM blog_posts bp
     WHERE bp.status = 'published' AND (LOWER(bp.title) LIKE $1 OR LOWER(COALESCE(bp.excerpt, '')) LIKE $1)
     ORDER BY bp.published_at DESC NULLS LAST
     LIMIT $2`
  ];

  try {
    const settled = await Promise.allSettled(queries.map((sql) => pool.query(sql, [term, per])));
    const failed = settled.filter((s) => s.status === 'rejected');
    failed.forEach((f) => console.error('Search query failed:', f.reason?.message));
    if (failed.length === settled.length) throw new Error('all search queries failed');

    let rows = settled.flatMap((s) => (s.status === 'fulfilled' ? s.value.rows : []));
    rows.sort((a, b) => a.priority - b.priority);
    const hasMore = rows.length > limit;
    rows = rows.slice(0, limit);

    res.set('Cache-Control', 'public, max-age=30');
    res.json({
      results: rows.map((r) => ({
        id: r.id,
        type: r.type,
        title: r.title,
        subtitle: r.subtitle || undefined,
        description: r.description || undefined,
        imageUrl: r.image_url || undefined,
        link: r.link,
        icon: r.icon
      })),
      total: rows.length,
      hasMore
    });
  } catch (error) {
    console.error('Search error:', error.message);
    res.status(500).json({ error: 'Search is temporarily unavailable' });
  }
});

module.exports = router;
