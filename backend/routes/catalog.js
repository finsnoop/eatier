/**
 * Reference catalog endpoints.
 *
 * These back every "reference data" dropdown in the frontend so the UI stops
 * carrying hardcoded arrays that drift from the database. Added by migration 050.
 *
 *   GET /api/catalog/cuisines       - world cuisine catalog (+ optional counts)
 *   GET /api/catalog/business-types - venue types (deliberately NOT cuisines)
 *   GET /api/catalog/price-ranges   - industry-standard ZAR price bands
 *   GET /api/catalog/countries      - countries that actually have businesses
 *
 * All are public, cacheable and read-only.
 */
const express = require('express');
const pool = require('../config/database');
const router = express.Router();

// Reference data changes rarely; let the CDN/Angular cache it for an hour.
const CACHE_SECONDS = 3600;

/**
 * GET /api/catalog/cuisines
 * Optional: ?region=Europe, ?search=sushi, ?withCounts=true
 */
router.get('/cuisines', async (req, res) => {
  try {
    const { region, search, withCounts } = req.query;

    const params = [];
    let where = 'WHERE c.is_active = true';

    if (region) {
      params.push(region);
      where += ` AND c.region = $${params.length}`;
    }
    if (search) {
      params.push(`%${String(search).toLowerCase()}%`);
      where += ` AND (lower(c.name) LIKE $${params.length} OR lower(c.slug) LIKE $${params.length})`;
    }

    // LEFT JOIN the join table so a cuisine with zero businesses still appears:
    // an owner must be able to pick a cuisine before any business uses it.
    const countSelect = withCounts === 'true'
      ? `, (SELECT count(*) FROM business_cuisines bc WHERE bc.cuisine_id = c.id) AS business_count`
      : '';

    const query = `
      SELECT c.id, c.slug, c.name, c.region, c.description, c.sort_order${countSelect}
        FROM cuisines c
        ${where}
       ORDER BY c.sort_order, c.name
    `;

    const result = await pool.query(query, params);

    res.set('Cache-Control', `public, max-age=${CACHE_SECONDS}`);
    res.json({ cuisines: result.rows });
  } catch (error) {
    console.error('Error fetching cuisine catalog:', error);
    res.status(500).json({ error: 'Failed to fetch cuisines' });
  }
});

/**
 * GET /api/catalog/business-types
 */
router.get('/business-types', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT bt.id, bt.slug, bt.name, bt.description, bt.sort_order,
              (SELECT count(*) FROM businesses b
                WHERE b.business_type = bt.slug AND b.account_status <> 'deleted') AS business_count
         FROM business_types bt
        WHERE bt.is_active = true
        ORDER BY bt.sort_order, bt.name`
    );
    res.set('Cache-Control', `public, max-age=${CACHE_SECONDS}`);
    res.json({ businessTypes: result.rows });
  } catch (error) {
    console.error('Error fetching business type catalog:', error);
    res.status(500).json({ error: 'Failed to fetch business types' });
  }
});

/**
 * GET /api/catalog/price-ranges[?scope=restaurant|specialist]
 *
 * The band definition is data, so the UI never hardcodes a price tier again.
 *
 * `scope` selects the thresholds the calling page needs: a restaurant is
 * classified from its average available menu price (R100 / R250 / R500), while a
 * specialist is classified from their entry fee (R1,000 / R3,000 / R5,000).
 * The tier NAMES are deliberately identical across both scopes - Budget,
 * Moderate, Premium, Luxury - so one label format works everywhere and the two
 * pages can no longer disagree about what a tier is called. Only the money
 * differs, because a meal and a consultation are not the same purchase.
 */
router.get('/price-ranges', async (req, res) => {
  try {
    const scope = req.query.scope === 'specialist' ? 'specialist' : 'restaurant';

    const result = await pool.query(
      `SELECT pb.id, pb.scope, pb.slug, pb.name, pb.symbol, pb.min_amount, pb.max_amount,
              pb.currency_code, pb.sort_order,
              (SELECT count(*) FROM businesses b
                WHERE b.price_range = pb.slug AND b.account_status <> 'deleted') AS business_count
         FROM price_range_bands pb
        WHERE pb.is_active = true
          AND pb.scope = $1
        ORDER BY pb.sort_order, pb.name`,
      [scope]
    );
    res.set('Cache-Control', `public, max-age=${CACHE_SECONDS}`);
    res.json({
      scope,
      priceRanges: result.rows.map(r => ({
        id: r.id,
        scope: r.scope,
        slug: r.slug,
        name: r.name,
        symbol: r.symbol,
        minAmount: parseFloat(r.min_amount),
        maxAmount: r.max_amount === null ? null : parseFloat(r.max_amount),
        currencyCode: r.currency_code,
        sortOrder: r.sort_order,
        businessCount: parseInt(r.business_count, 10) || 0
      }))
    });
  } catch (error) {
    console.error('Error fetching price range catalog:', error);
    res.status(500).json({ error: 'Failed to fetch price ranges' });
  }
});

/**
 * GET /api/catalog/countries
 * Returns all countries with their business counts.
 * Countries without businesses will show count of 0.
 */
router.get('/countries', async (req, res) => {
  try {
    // Get all countries with business counts
    const result = await pool.query(
      `SELECT 
        c.code,
        c.name,
        COALESCE(counts.business_count, 0)::int AS business_count
      FROM countries c
      LEFT JOIN (
        SELECT country, COUNT(*) as business_count
        FROM businesses
        WHERE country IS NOT NULL 
          AND TRIM(country) <> ''
          AND account_status <> 'deleted'
        GROUP BY country
      ) counts ON c.name = counts.country
      WHERE c.is_active = true
      ORDER BY c.name`
    );
    
    res.set('Cache-Control', `public, max-age=${CACHE_SECONDS}`);
    res.json({ 
      countries: result.rows.map(r => ({
        code: r.code,
        name: r.name,
        businessCount: r.business_count
      }))
    });
  } catch (error) {
    console.error('Error fetching country list:', error);
    res.status(500).json({ error: 'Failed to fetch countries' });
  }
});

module.exports = router;