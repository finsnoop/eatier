const express = require('express');
const pool = require('../config/database');
const zapperService = require('../services/zapperService');
const adTrackingService = require('../services/adTrackingService');
const { authenticateToken, requireAdvertiser } = require('../middleware/auth');
const { validateAdContent } = require('../utils/adContent');
const router = express.Router();

// =====================================================
// ADVERTISING SYSTEM API
// =====================================================
// Comprehensive API for business owners and specialists
// to create and manage ads with geo-targeting
// =====================================================

// =====================================================
// 1. GEO-TARGETING ENDPOINTS
// =====================================================

// Get all regions
router.get('/regions', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT id, name, code, description
      FROM regions
      WHERE is_active = true
      ORDER BY name ASC
    `);

    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching regions:', error);
    res.status(500).json({ error: 'Failed to fetch regions' });
  }
});

// Get all countries
router.get('/countries', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        c.id, c.name, c.code, c.currency_code, c.currency_symbol,
        c.region_id,
        r.name as region_name
      FROM countries c
      LEFT JOIN regions r ON c.region_id = r.id
      WHERE c.is_active = true
      ORDER BY c.name ASC
    `);

    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching countries:', error);
    res.status(500).json({ error: 'Failed to fetch countries' });
  }
});

// Get countries by region
router.get('/countries/region/:regionId', async (req, res) => {
  try {
    const { regionId } = req.params;

    const result = await pool.query(`
      SELECT id, name, code, currency_code, currency_symbol
      FROM countries
      WHERE region_id = $1 AND is_active = true
      ORDER BY name ASC
    `, [regionId]);

    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching countries by region:', error);
    res.status(500).json({ error: 'Failed to fetch countries' });
  }
});

// Get all cities
router.get('/cities', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        ci.id, ci.name, ci.state_province, ci.is_capital, ci.is_major_city,
        ci.country_id,
        c.name as country_name,
        c.code as country_code,
        c.currency_code,
        c.currency_symbol
      FROM cities ci
      JOIN countries c ON ci.country_id = c.id
      WHERE ci.is_active = true
      ORDER BY c.name ASC, ci.name ASC
    `);

    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching cities:', error);
    res.status(500).json({ error: 'Failed to fetch cities' });
  }
});

// Get cities by country
router.get('/cities/country/:countryId', async (req, res) => {
  try {
    const { countryId } = req.params;

    const result = await pool.query(`
      SELECT
        id, name, state_province, is_capital, is_major_city
      FROM cities
      WHERE country_id = $1 AND is_active = true
      ORDER BY name ASC
    `, [countryId]);

    res.json(result.rows);
  } catch (error) {
    console.error('Error fetching cities by country:', error);
    res.status(500).json({ error: 'Failed to fetch cities' });
  }
});

// =====================================================
// 2. ADS MANAGEMENT ENDPOINTS (Using ad_campaigns table)
// =====================================================

// Get all ads for current user/business
router.get('/my-ads', authenticateToken, requireAdvertiser, async (req, res) => {
  try {
    const { businessId } = req.query;
    const { status, page = 1, limit = 10 } = req.query;

    // SECURITY: Derive identity from the authenticated user
    const userId = req.user.userId;

    if (!userId && !businessId) {
      return res.status(400).json({ error: 'User ID or Business ID is required' });
    }

    const offset = (page - 1) * limit;

    let query = `
      SELECT
        ac.*,
        t.name as tier_name,
        t.display_name as tier_display_name,
        t.base_price_daily as tier_price_daily,
        t.priority_weight as tier_priority,
        p.name as placement_name,
        p.display_name as placement_display_name,
        p.page_location,
        p.position,
        b.business_name
      FROM ad_campaigns ac
      LEFT JOIN ad_space_tiers t ON ac.tier_id = t.id
      LEFT JOIN ad_placements p ON ac.placement_id = p.id
      LEFT JOIN businesses b ON ac.business_id = b.id AND ac.tenant_id = b.tenant_id
      WHERE ac.tenant_id = (SELECT tenant_id FROM users WHERE id = $1)
    `;

    const params = [];

    if (userId) {
      params.push(userId);
      query += ` AND ac.user_id = $${params.length}`;
    }

    if (businessId) {
      params.push(businessId);
      query += ` AND ac.business_id = $${params.length}`;
    }

    if (status) {
      params.push(status);
      query += ` AND ac.status = $${params.length}`;
    }

    query += ` ORDER BY ac.created_at DESC`;
    params.push(parseInt(limit));
    query += ` LIMIT $${params.length}`;
    params.push(offset);
    query += ` OFFSET $${params.length}`;

    const result = await pool.query(query, params);

    // Get total count
    let countQuery = `SELECT COUNT(*) as total FROM ad_campaigns ac WHERE ac.tenant_id = (SELECT tenant_id FROM users WHERE id = $1)`;
    const countParams = [];

    if (userId) {
      countParams.push(userId);
      countQuery += ` AND ac.user_id = $${countParams.length}`;
    }
    if (businessId) {
      countParams.push(businessId);
      countQuery += ` AND ac.business_id = $${countParams.length}`;
    }
    if (status) {
      countParams.push(status);
      countQuery += ` AND ac.status = $${countParams.length}`;
    }

    const countResult = await pool.query(countQuery, countParams);

    res.json({
      ads: result.rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: parseInt(countResult.rows[0].total)
      }
    });

  } catch (error) {
    console.error('Error fetching user ads:', error);
    res.status(500).json({ error: 'Failed to fetch ads' });
  }
});

// Get single ad by ID
router.get('/my-ads/:adId', authenticateToken, requireAdvertiser, async (req, res) => {
  try {
    const { adId } = req.params;
    const userId = req.user.userId;

    const result = await pool.query(`
      SELECT
        ac.*,
        t.name as tier_name,
        t.display_name as tier_display_name,
        t.base_price_daily as tier_price_daily,
        t.priority_weight as tier_priority,
        t.supports_video,
        t.supports_animation,
        p.name as placement_name,
        p.display_name as placement_display_name,
        p.page_location,
        p.position,
        p.width as placement_width,
        p.height as placement_height,
        b.business_name
      FROM ad_campaigns ac
      LEFT JOIN ad_space_tiers t ON ac.tier_id = t.id
      LEFT JOIN ad_placements p ON ac.placement_id = p.id
      LEFT JOIN businesses b ON ac.business_id = b.id AND ac.tenant_id = b.tenant_id
      WHERE ac.id = $1 AND ac.user_id = $2 AND ac.tenant_id = (SELECT tenant_id FROM users WHERE id = $2)
    `, [adId, userId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Ad not found' });
    }

    res.json(result.rows[0]);

  } catch (error) {
    console.error('Error fetching ad:', error);
    res.status(500).json({ error: 'Failed to fetch ad' });
  }
});

/**
 * Create new ad campaign
 * RBAC: Only business owners and specialists can create ads
 * Multi-tenancy: Uses user's tenant_id from database
 */
router.post('/my-ads', authenticateToken, requireAdvertiser, async (req, res) => {
  try {
    const {
      businessId: providedBusinessId,
      tierId,
      placementId,
      title,
      description,
      headline,
      bodyText,
      callToAction,
      ctaType,
      ctaUrl,
      ctaPhone,
      mediaUrls,
      videoUrls,
      targetRegions,
      targetLocations,
      targetCities,
      currency,
      totalBudget,
      dailyBudget,
      startDate,
      endDate
    } = req.body;

    // SECURITY: Derive identity from the authenticated user
    const userId = req.user.userId;

    // Validation
    if (!userId) {
      return res.status(400).json({ error: 'User ID is required' });
    }

    if (!title) {
      return res.status(400).json({ error: 'Title is required' });
    }

    if (!tierId || !placementId) {
      return res.status(400).json({ error: 'Tier ID and Placement ID are required' });
    }

    const contentError = validateAdContent(req.body);
    if (contentError) return res.status(400).json({ error: contentError });

    if (!totalBudget || totalBudget < 5) {
      return res.status(400).json({
        error: 'Minimum budget is R5',
        minimumBudget: 5
      });
    }

    // Look up user's tenant_id and business_id from database
    const userQuery = await pool.query(`
      SELECT u.tenant_id, b.id as business_id
      FROM users u
      LEFT JOIN businesses b ON b.owner_id = u.id AND b.tenant_id = u.tenant_id
      WHERE u.id = $1
    `, [userId]);

    if (userQuery.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    // SECURITY: Always derive tenant/business from the database, not the client
    const tenantId = userQuery.rows[0].tenant_id;
    const businessId = providedBusinessId || userQuery.rows[0].business_id;

    // SECURITY: Ensure a provided business_id actually belongs to this user
    if (providedBusinessId) {
      const bizCheck = await pool.query(
        'SELECT id FROM businesses WHERE id = $1 AND owner_id = $2 AND tenant_id = $3',
        [providedBusinessId, userId, tenantId]
      );
      if (bizCheck.rows.length === 0) {
        return res.status(403).json({ error: 'The selected business does not belong to your account' });
      }
    }

    if (!tenantId) {
      return res.status(400).json({ error: 'User is not associated with a tenant' });
    }

    // Verify the tier and placement exist and match, and get pricing
    const tierCheck = await pool.query(`
      SELECT
        t.id,
        t.priority_weight,
        t.cost_per_click,
        t.cost_per_impression,
        p.id as placement_id,
        COALESCE(p.custom_price_daily, t.base_price_daily) AS price_daily,
        p.tier_id
      FROM ad_space_tiers t
      JOIN ad_placements p ON p.tier_id = t.id
      WHERE t.id = $1 AND p.id = $2 AND t.is_active = true AND p.is_active = true
    `, [tierId, placementId]);

    if (tierCheck.rows.length === 0) {
      return res.status(400).json({
        error: 'Invalid tier or placement selection',
        details: 'The selected placement does not match the tier'
      });
    }

    const budgetError = validateAdBudget(totalBudget, dailyBudget ?? totalBudget, tierCheck.rows[0].price_daily, currency);
    if (budgetError) return res.status(400).json({ error: budgetError });

    // Calculate priority score based on tier and budget
    const tierPriority = tierCheck.rows[0].priority_weight;
    const priorityScore = Math.floor(tierPriority + (parseFloat(dailyBudget || 0) / 10));

    // Get CPC and CPM from tier
    const costPerClick = tierCheck.rows[0].cost_per_click || 0;
    const costPerImpression = tierCheck.rows[0].cost_per_impression || 0;

    const dailyBudgetValue = dailyBudget || totalBudget;

    // MONEY: Enforce the plan's advertising-credit allowance BEFORE creating the
    // campaign, so a rejected request never leaves an orphaned draft behind.
    {
      const { getUserPlanLimits } = require('../services/subscriptionService');
      const limits = await getUserPlanLimits(userId);
      const credits = limits.advertising_credits || 0;
      if (credits <= 0) {
        return res.status(403).json({
          error: `Your current plan (${limits.plan_name}) does not include advertising. Please upgrade to run ads.`,
          plan: limits.plan_name
        });
      }
      if (parseFloat(totalBudget) > credits) {
        return res.status(403).json({
          error: `Your plan includes R${limits.advertising_credits} in advertising credits. Increase your plan to run a larger campaign.`,
          credits: limits.advertising_credits,
          plan: limits.plan_name
        });
      }
    }

    const result = await pool.query(`
      INSERT INTO ad_campaigns (
        tenant_id, user_id, business_id,
        tier_id, placement_id,
        title, description, headline, body_text,
        call_to_action, cta_type, cta_url, cta_phone,
        media_urls, video_urls,
        target_regions, target_locations, target_cities,
        currency, total_budget, daily_budget, remaining_amount,
        cpc, cpm,
        start_date, end_date,
        priority_score, payment_required,
        status, is_active
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, true, 'draft', false)
      RETURNING *
    `, [
      tenantId, userId, businessId || null,
      tierId, placementId,
      title, description || null, headline || null, bodyText || null,
      callToAction || 'Learn More', ctaType || 'learn_more', ctaUrl || null, ctaPhone || null,
      mediaUrls || [], videoUrls || [],
      targetRegions || [], targetLocations || [], targetCities || [],
      currency || 'ZAR', totalBudget, dailyBudgetValue, totalBudget,
      costPerClick, costPerImpression,
      startDate || new Date(), endDate || null,
      priorityScore
    ]);

    const adCampaign = result.rows[0];

    // Initialize Zapper Hosted Payment Page for the ad campaign
    const userResult = await pool.query(`SELECT email FROM users WHERE id = $1`, [userId]);
    const userEmail = userResult.rows[0]?.email;

    if (userEmail && totalBudget > 0) {
      try {
        const reference = `AD_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        const callback = process.env.ZAPPER_CALLBACK_URL || 'https://itiyum.com/payment/callback';
        let origin = 'https://itiyum.com';
        try { origin = new URL(callback).origin; } catch (_) { /* keep default */ }

        const zapperResult = await zapperService.createSession({
          requestId: zapperService.uuid(),
          merchantOrderId: reference,
          amountZAR: totalBudget,
          notificationUrl: process.env.ZAPPER_WEBHOOK_URL || `${origin}/api/payments/zapper/webhook`,
          returnUrl: `${callback}?provider=zapper`,
          cancelUrl: `${callback}?provider=zapper&cancelled=1`,
          origin,
          siteName: 'Itiyum Ads',
          customFields: [
            { key: 'Payment Type', value: 'ad_campaign' },
            { key: 'Ad', value: adCampaign.id }
          ]
        });

        // Store pending payment transaction
        await pool.query(`
          INSERT INTO payment_transactions (tenant_id, user_id, reference, email, amount, currency, status, ad_campaign_id, metadata)
          VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8)
        `, [tenantId, userId, reference, userEmail, totalBudget, currency || 'ZAR', adCampaign.id,
             { type: 'ad_campaign', ad_campaign_id: adCampaign.id, tier_id: tierId, user_id: userId, tenant_id: tenantId, zapper_session_id: zapperResult.sessionId }]);

        res.status(201).json({
          message: 'Ad campaign created successfully. Complete payment to activate.',
          ad: adCampaign,
          paymentRequired: true,
          payment: {
            redirectUrl: zapperResult.redirectUrl,
            sessionId: zapperResult.sessionId,
            reference: zapperResult.reference && zapperResult.reference !== reference ? zapperResult.reference : reference,
            amount: totalBudget
          }
        });
      } catch (paymentError) {
        console.error('Payment initialization failed:', paymentError);
        res.status(201).json({
          message: 'Ad campaign created. Payment initialization failed - please try again from the ad management page.',
          ad: adCampaign,
          paymentRequired: true,
          paymentError: paymentError.message
        });
      }
    } else {
      res.status(201).json({
        message: 'Ad campaign created successfully. Payment required to activate.',
        ad: adCampaign,
        paymentRequired: true
      });
    }

  } catch (error) {
    console.error('Error creating ad:', error);
    res.status(500).json({ error: 'Failed to create ad' });
  }
});

// Use the complete placement price. A custom rate already includes the tier.
function validateAdBudget(total, daily, minimum, currency) {
  const money = value => ['string', 'number'].includes(typeof value) &&
    /^\d+(\.\d{1,2})?$/.test(String(value)) && Number.isSafeInteger(Math.round(Number(value) * 100));
  if (currency != null && currency !== 'ZAR') return 'Ad budgets must be in South African rand.';
  if (!money(total) || !money(daily) || !money(minimum) || Number(minimum) <= 0) {
    return 'Enter valid amounts in rand and cents.';
  }
  if (Number(daily) < Number(minimum) || Number(total) < Number(daily)) {
    return 'The daily budget must be at least R' + Number(minimum).toFixed(2) + ' and cannot exceed the total budget.';
  }
  return null;
}

// Update ad
router.put('/my-ads/:adId', authenticateToken, requireAdvertiser, async (req, res) => {
  try {
    const { adId } = req.params;
    const userId = req.user.userId;

    const {
      title,
      description,
      imageUrl,
      videoUrl,
      ctaText,
      ctaUrl,
      adType,
      placement,
      targetRegions,
      targetCountries,
      targetCities,
      targetLocations,
      targetAgeMin,
      targetAgeMax,
      targetGender,
      targetInterests,
      currency,
      totalBudget,
      dailyBudget,
      startDate,
      endDate,
      status,
      headline,
      bodyText,
      callToAction,
      ctaType,
      ctaPhone,
      mediaUrls,
      videoUrls,
      tierId,
      placementId
    } = req.body;

    const contentError = validateAdContent(req.body);
    if (contentError) return res.status(400).json({ error: contentError });

    // MONEY: once paid, the price-defining fields are locked to what was paid for.
    if ([tierId, placementId, totalBudget, dailyBudget, currency].some(value => value !== undefined)) {
      const paidCheck = await pool.query(
        'SELECT payment_required, payment_completed_at FROM ad_campaigns WHERE id = $1 AND user_id = $2',
        [adId, userId]
      );
      const paidRow = paidCheck.rows[0];
      if (paidRow && (paidRow.payment_required === false || paidRow.payment_completed_at !== null)) {
        return res.status(400).json({ error: 'The budget and placement of a paid ad cannot be changed. Create a new ad instead.' });
      }
    }

    // MONEY: block activating a campaign without a completed payment / budget.
    if ([tierId, placementId, totalBudget, dailyBudget, currency].some(value => value !== undefined)) {
      if (tierId === null || placementId === null || totalBudget === null || dailyBudget === null) {
        return res.status(400).json({ error: 'Select a tier, placement and budget.' });
      }
      const current = await pool.query(`
        SELECT ac.total_budget, ac.daily_budget, COALESCE(p.custom_price_daily, t.base_price_daily) AS price_daily
        FROM ad_campaigns ac
        JOIN ad_space_tiers t ON t.id = COALESCE($3::uuid, ac.tier_id) AND t.is_active
        JOIN ad_placements p ON p.id = COALESCE($4::uuid, ac.placement_id) AND p.tier_id = t.id AND p.is_active
        WHERE ac.id = $1 AND ac.user_id = $2 AND ac.tenant_id = (SELECT tenant_id FROM users WHERE id = $2)
      `, [adId, userId, tierId, placementId]);
      const row = current.rows[0];
      if (!row) return res.status(400).json({ error: 'Choose an available placement for this tier.' });
      const budgetError = validateAdBudget(totalBudget ?? row.total_budget, dailyBudget ?? row.daily_budget, row.price_daily, currency);
      if (budgetError) return res.status(400).json({ error: budgetError });
    }

    if (status === 'active') {
      const ownerResult = await pool.query(
        'SELECT total_budget, payment_required, payment_completed_at, COALESCE(remaining_amount, 0) AS remaining_amount FROM ad_campaigns WHERE id = $1 AND user_id = $2 AND tenant_id = (SELECT tenant_id FROM users WHERE id = $2)',
        [adId, userId]
      );
      if (ownerResult.rows.length === 0) {
        return res.status(404).json({ error: 'Ad not found' });
      }
      const ownAd = ownerResult.rows[0];
      const paid = parseFloat(ownAd.total_budget) > 0
        ? (ownAd.payment_required === false && ownAd.payment_completed_at !== null)
        : true; // Free ads may activate freely
      if (!paid) {
        return res.status(402).json({
          error: 'Payment required before activating this ad. Complete payment first.',
          paymentRequired: true,
          adId
        });
      }
      if (parseFloat(ownAd.remaining_amount) <= 0) {
        return res.status(402).json({
          error: 'This ad has no remaining budget. Add funds before reactivating.',
          budgetExhausted: true,
          adId
        });
      }
    }

    // Build dynamic update query
    const updates = [];
    const params = [adId, userId];
    let paramCount = 2;

    if (title !== undefined) {
      updates.push(`title = $${++paramCount}`);
      params.push(title);
    }
    if (description !== undefined) {
      updates.push(`description = $${++paramCount}`);
      params.push(description);
    }
    if (imageUrl !== undefined) {
      updates.push(`image_url = $${++paramCount}`);
      params.push(imageUrl);
    }
    if (videoUrl !== undefined) {
      updates.push(`video_url = $${++paramCount}`);
      params.push(videoUrl);
    }
    if (ctaText !== undefined) {
      updates.push(`cta_text = $${++paramCount}`);
      params.push(ctaText);
    }
    if (ctaUrl !== undefined) {
      updates.push(`cta_url = $${++paramCount}`);
      params.push(ctaUrl);
    }
    if (adType !== undefined) {
      updates.push(`ad_type = $${++paramCount}`);
      params.push(adType);
    }
    if (placement !== undefined) {
      updates.push(`placement = $${++paramCount}`);
      params.push(placement);
    }
    if (targetRegions !== undefined) {
      updates.push(`target_regions = $${++paramCount}`);
      params.push(targetRegions);
    }
    if (targetCountries !== undefined) {
      updates.push(`target_countries = $${++paramCount}`);
      params.push(targetCountries);
    }
    if (totalBudget !== undefined) {
      if (totalBudget < 5) {
        return res.status(400).json({ error: 'Minimum budget is R5' });
      }
      updates.push(`total_budget = $${++paramCount}`);
      params.push(totalBudget);
    }
    if (dailyBudget !== undefined) {
      updates.push(`daily_budget = $${++paramCount}`);
      params.push(dailyBudget);
    }
    if (startDate !== undefined) {
      updates.push(`start_date = $${++paramCount}`);
      params.push(startDate);
    }
    if (endDate !== undefined) {
      updates.push(`end_date = $${++paramCount}`);
      params.push(endDate);
    }
    if (status !== undefined) {
      updates.push(`status = $${++paramCount}`);
      params.push(status);
    }
    if (headline !== undefined) {
      updates.push(`headline = $${++paramCount}`);
      params.push(headline);
    }
    if (bodyText !== undefined) {
      updates.push(`body_text = $${++paramCount}`);
      params.push(bodyText);
    }
    if (callToAction !== undefined) {
      updates.push(`call_to_action = $${++paramCount}`);
      params.push(callToAction);
    }
    if (ctaType !== undefined) {
      updates.push(`cta_type = $${++paramCount}`);
      params.push(ctaType);
    }
    if (ctaPhone !== undefined) {
      updates.push(`cta_phone = $${++paramCount}`);
      params.push(ctaPhone);
    }
    if (mediaUrls !== undefined) {
      updates.push(`media_urls = $${++paramCount}`);
      params.push(mediaUrls);
    }
    if (videoUrls !== undefined) {
      updates.push(`video_urls = $${++paramCount}`);
      params.push(videoUrls);
    }
    if (tierId !== undefined) {
      updates.push(`tier_id = $${++paramCount}`);
      params.push(tierId);
    }
    if (placementId !== undefined) {
      updates.push(`placement_id = $${++paramCount}`);
      params.push(placementId);
    }
    if (targetCities !== undefined) {
      updates.push(`target_cities = $${++paramCount}`);
      params.push(targetCities);
    }
    if (targetLocations !== undefined) {
      updates.push(`target_locations = $${++paramCount}`);
      params.push(targetLocations);
    }
    if (targetAgeMin !== undefined) {
      updates.push(`target_age_min = $${++paramCount}`);
      params.push(targetAgeMin);
    }
    if (targetAgeMax !== undefined) {
      updates.push(`target_age_max = $${++paramCount}`);
      params.push(targetAgeMax);
    }
    if (targetGender !== undefined) {
      updates.push(`target_gender = $${++paramCount}`);
      params.push(targetGender);
    }
    if (targetInterests !== undefined) {
      updates.push(`target_interests = $${++paramCount}`);
      params.push(targetInterests);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    const query = `
      UPDATE ad_campaigns
      SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND user_id = $2 AND tenant_id = (SELECT tenant_id FROM users WHERE id = $2)
      RETURNING *
    `;

    const result = await pool.query(query, params);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Ad not found' });
    }

    res.json({
      message: 'Ad updated successfully',
      ad: result.rows[0]
    });

  } catch (error) {
    console.error('Error updating ad:', error);
    res.status(500).json({ error: 'Failed to update ad' });
  }
});

// Delete ad
router.delete('/my-ads/:adId', authenticateToken, requireAdvertiser, async (req, res) => {
  try {
    const { adId } = req.params;
    const userId = req.user.userId;

    const result = await pool.query(`
      DELETE FROM ad_campaigns
      WHERE id = $1 AND user_id = $2 AND tenant_id = (SELECT tenant_id FROM users WHERE id = $2)
      RETURNING id, title
    `, [adId, userId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Ad not found' });
    }

    res.json({
      message: 'Ad deleted successfully',
      deletedAd: result.rows[0]
    });

  } catch (error) {
    console.error('Error deleting ad:', error);
    res.status(500).json({ error: 'Failed to delete ad' });
  }
});

// =====================================================
// 3. AD STATISTICS & ANALYTICS
// =====================================================

// Get ad statistics for current user
router.get('/stats', authenticateToken, requireAdvertiser, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { businessId } = req.query;

    if (!userId && !businessId) {
      return res.status(400).json({ error: 'User ID or Business ID is required' });
    }

    let whereClause = '';
    const params = [];

    if (userId) {
      params.push(userId);
      whereClause = `tenant_id = (SELECT tenant_id FROM users WHERE id = $1) AND user_id = $${params.length}`;
    }
    if (businessId) {
      if (whereClause) whereClause += ' AND ';
      params.push(businessId);
      whereClause += `business_id = $${params.length}`;
    }

    const result = await pool.query(`
      SELECT
        COUNT(*) as total_ads,
        COUNT(*) FILTER (WHERE status = 'active') as active_ads,
        COUNT(*) FILTER (WHERE status = 'draft') as draft_ads,
        COUNT(*) FILTER (WHERE status = 'paused') as paused_ads,
        COUNT(*) FILTER (WHERE status = 'completed') as completed_ads,
        COALESCE(SUM(total_budget), 0) as total_budget,
        COALESCE(SUM(total_budget - remaining_amount), 0) as total_spent,
        COALESCE(SUM(impressions), 0) as total_impressions,
        COALESCE(SUM(clicks), 0) as total_clicks,
        COALESCE(SUM(conversions), 0) as total_conversions,
        CASE
          WHEN SUM(impressions) > 0
          THEN ROUND((SUM(clicks)::numeric / SUM(impressions)::numeric * 100), 2)
          ELSE 0
        END as average_ctr,
        CASE
          WHEN SUM(clicks) > 0
          THEN ROUND((SUM(conversions)::numeric / SUM(clicks)::numeric * 100), 2)
          ELSE 0
        END as conversion_rate
      FROM ad_campaigns
      WHERE ${whereClause}
    `, params);

    res.json(result.rows[0]);

  } catch (error) {
    console.error('Error fetching ad stats:', error);
    res.status(500).json({ error: 'Failed to fetch statistics' });
  }
});

// =====================================================
// 4. PAYMENT PROCESSING
// =====================================================

/**
 * Initialize payment for an existing ad campaign
 * Returns the Zapper Hosted Payment Page redirect URL
 */
router.post('/my-ads/:adId/payment', authenticateToken, requireAdvertiser, async (req, res) => {
  try {
    const { adId } = req.params;
    const userId = req.user.userId;
    const email = req.body.email || req.user.email;

    if (!userId) {
      return res.status(400).json({ error: 'User ID is required' });
    }

    // Get the ad with tier info
    const adResult = await pool.query(`
      SELECT ac.*, t.base_price_daily, t.display_name as tier_name, u.email as user_email
      FROM ad_campaigns ac
      LEFT JOIN ad_space_tiers t ON ac.tier_id = t.id
      LEFT JOIN users u ON ac.user_id = u.id
      WHERE ac.id = $1 AND ac.user_id = $2 AND ac.tenant_id = (SELECT tenant_id FROM users WHERE id = $2)
    `, [adId, userId]);

    if (adResult.rows.length === 0) {
      return res.status(404).json({ error: 'Ad not found' });
    }

    const ad = adResult.rows[0];
    const userEmail = email || ad.user_email;

    if (!userEmail) {
      return res.status(400).json({ error: 'Email is required for payment' });
    }

    if (!ad.payment_required) {
      return res.status(400).json({ error: 'This ad has already been paid for' });
    }

    // Initialize Zapper payment session
    const reference = `AD_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const callback = process.env.ZAPPER_CALLBACK_URL || 'https://itiyum.com/payment/callback';
    let origin = 'https://itiyum.com';
    try { origin = new URL(callback).origin; } catch (_) { /* keep default */ }

    const paymentResult = await zapperService.createSession({
      requestId: zapperService.uuid(),
      merchantOrderId: reference,
      amountZAR: parseFloat(ad.total_budget),
      notificationUrl: process.env.ZAPPER_WEBHOOK_URL || `${origin}/api/payments/zapper/webhook`,
      returnUrl: `${callback}?provider=zapper`,
      cancelUrl: `${callback}?provider=zapper&cancelled=1`,
      origin,
      siteName: 'Itiyum Ads',
      customFields: [{ key: 'Payment Type', value: 'ad_campaign' }]
    });

    // Store pending payment transaction
    await pool.query(`
      INSERT INTO payment_transactions (tenant_id, user_id, reference, email, amount, currency, status, ad_campaign_id, metadata)
      VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8)
      ON CONFLICT (reference) DO NOTHING
    `, [ad.tenant_id, userId, reference, userEmail, ad.total_budget, ad.currency || 'ZAR', adId,
         { type: 'ad_campaign', ad_campaign_id: adId, tier_id: ad.tier_id, user_id: userId, tenant_id: ad.tenant_id, zapper_session_id: paymentResult.sessionId }]);

    res.json({
      success: true,
      message: 'Payment initialized. Redirect to complete payment.',
      payment: {
        redirectUrl: paymentResult.redirectUrl,
        sessionId: paymentResult.sessionId,
        reference: paymentResult.reference,
        amount: ad.total_budget
      },
      ad: { id: ad.id, title: ad.title, tier_name: ad.tier_name }
    });

  } catch (error) {
    console.error('Error initializing payment:', error);
    res.status(500).json({ error: 'Failed to initialize payment' });
  }
});

/**
 * Verify ad payment (called after the Zapper redirect)
 * Activates the ad campaign if payment is successful
 */
router.post('/my-ads/:adId/verify-payment', authenticateToken, requireAdvertiser, async (req, res) => {
  try {
    const { adId } = req.params;
    const { reference, sessionId } = req.body;
    const userId = req.user.userId;

    if (!reference && !sessionId) {
      return res.status(400).json({ error: 'Payment reference or sessionId is required' });
    }

    const payment = await pool.query(`
      SELECT reference, amount FROM payment_transactions
      WHERE ad_campaign_id = $1 AND user_id = $2 AND tenant_id = $3
        AND ($4::text IS NULL OR reference = $4)
        AND ($5::text IS NULL OR metadata->>'zapper_session_id' = $5)
    `, [adId, userId, req.user.tenant_id, reference || null, sessionId || null]);
    if (payment.rows.length !== 1) return res.status(404).json({ error: 'Payment unavailable' });

    // Verify payment with Zapper (by reference or session)
    let paymentResult;
    if (sessionId) {
      paymentResult = await zapperService.getPaymentBySession(sessionId);
    } else {
      paymentResult = await zapperService.getPaymentByReference(reference);
    }

    if (paymentResult.paymentStatus !== 'Success') {
      return res.status(400).json({
        error: 'Payment not successful',
        status: paymentResult.paymentStatus,
        userMessage: paymentResult.userMessage
      });
    }

    // Zapper echoes the merchant order reference; fall back to it when the
    // client verified with a sessionId only.
    const txReference = payment.rows[0].reference;
    if (paymentResult.merchantOrderId && paymentResult.merchantOrderId !== txReference) {
      return res.status(400).json({ error: 'Payment does not match this campaign' });
    }

    // SECURITY: only the owner may verify/activate their own campaign.
    const adCheck = await pool.query(
      'SELECT id, total_budget, payment_required FROM ad_campaigns WHERE id = $1 AND user_id = $2 AND tenant_id = (SELECT tenant_id FROM users WHERE id = $2)',
      [adId, userId]
    );
    if (adCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Ad not found' });
    }
    const ad = adCheck.rows[0];

    if (ad.payment_required === false) {
      // Already funded/activated (e.g. webhook already processed it).
      const existing = await pool.query('SELECT * FROM ad_campaigns WHERE id = $1', [adId]);
      return res.json({
        success: true,
        message: 'Payment already verified. Your ad is active.',
        ad: existing.rows[0]
      });
    }

    const paidAmount = Math.round(((paymentResult.amount || 0) / 100) * 100) / 100;
    if (!(paidAmount > 0) || paidAmount !== Number(payment.rows[0].amount) || paidAmount !== Number(ad.total_budget)) {
      return res.status(400).json({ error: 'Payment amount could not be verified' });
    }

    // Update payment transaction
    await pool.query(`
      UPDATE payment_transactions
      SET status = 'success', paid_at = NOW(), channel = 'zapper'
      WHERE reference = $1
    `, [txReference]);

    // MONEY: fund the campaign with exactly what was paid and activate it.
    const result = await pool.query(`
      UPDATE ad_campaigns
      SET
        payment_required = false,
        payment_completed_at = CURRENT_TIMESTAMP,
        amount_paid = $2,
        total_budget = $2,
        remaining_amount = $2,
        spent = 0,
        status = 'active',
        is_active = true,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND user_id = $3 AND tenant_id = (SELECT tenant_id FROM users WHERE id = $3) AND payment_required = true
      RETURNING *
    `, [adId, paidAmount, userId]);

    if (result.rows.length === 0) {
      const existing = await pool.query('SELECT * FROM ad_campaigns WHERE id = $1 AND user_id = $2 AND tenant_id = (SELECT tenant_id FROM users WHERE id = $2)', [adId, userId]);
      return res.json({
        success: true,
        message: 'Payment already verified. Your ad is active.',
        ad: existing.rows[0]
      });
    }

    res.json({
      success: true,
      message: 'Payment verified! Your ad is now active!',
      ad: result.rows[0]
    });

  } catch (error) {
    console.error('Error verifying payment:', error);
    res.status(500).json({ error: 'Failed to verify payment' });
  }
});

// =====================================================
// 5. AD STATUS MANAGEMENT
// =====================================================

// Start ad (activate a draft ad).
// SECURITY/MONEY: A paid ad can ONLY be activated after successful payment.
// Only zero-budget (free) ads may be activated without payment.
router.post('/my-ads/:adId/start', authenticateToken, requireAdvertiser, async (req, res) => {
  try {
    const { adId } = req.params;
    const userId = req.user.userId;

    // Load the ad to verify ownership and payment state
    const adResult = await pool.query(`
      SELECT id, user_id, total_budget, payment_required, payment_completed_at, status
      FROM ad_campaigns
      WHERE id = $1 AND user_id = $2 AND tenant_id = (SELECT tenant_id FROM users WHERE id = $2)
    `, [adId, userId]);

    if (adResult.rows.length === 0) {
      return res.status(404).json({ error: 'Ad not found' });
    }

    const ad = adResult.rows[0];

    if (ad.status !== 'draft') {
      return res.status(400).json({ error: 'Only draft ads can be started' });
    }

    // Enforce payment before activation for any paid (budgeted) ad
    if (parseFloat(ad.total_budget) > 0) {
      const paid = ad.payment_required === false && ad.payment_completed_at !== null;
      if (!paid) {
        return res.status(402).json({
          error: 'Payment required to start this ad. Complete payment first.',
          paymentRequired: true,
          adId: ad.id
        });
      }
    }

    const result = await pool.query(`
      UPDATE ad_campaigns
      SET status = 'active', is_active = true, payment_required = false, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND user_id = $2 AND tenant_id = (SELECT tenant_id FROM users WHERE id = $2) AND status = 'draft'
      RETURNING *
    `, [adId, userId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Ad not found or not in draft status' });
    }

    res.json({
      message: 'Ad started successfully',
      ad: result.rows[0]
    });

  } catch (error) {
    console.error('Error starting ad:', error);
    res.status(500).json({ error: 'Failed to start ad' });
  }
});

// Pause ad
router.post('/my-ads/:adId/pause', authenticateToken, requireAdvertiser, async (req, res) => {
  try {
    const { adId } = req.params;
    const userId = req.user.userId;

    const result = await pool.query(`
      UPDATE ad_campaigns
      SET status = 'paused', is_active = false, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND user_id = $2 AND tenant_id = (SELECT tenant_id FROM users WHERE id = $2) AND status = 'active'
      RETURNING *
    `, [adId, userId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Ad not found or not active' });
    }

    res.json({
      message: 'Ad paused successfully',
      ad: result.rows[0]
    });

  } catch (error) {
    console.error('Error pausing ad:', error);
    res.status(500).json({ error: 'Failed to pause ad' });
  }
});

// Resume ad
router.post('/my-ads/:adId/resume', authenticateToken, requireAdvertiser, async (req, res) => {
  try {
    const { adId } = req.params;
    const userId = req.user.userId;

    const result = await pool.query(`
      UPDATE ad_campaigns
      SET status = 'active', is_active = true, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND user_id = $2 AND tenant_id = (SELECT tenant_id FROM users WHERE id = $2) AND status = 'paused'
      RETURNING *
    `, [adId, userId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Ad not found or not paused' });
    }

    res.json({
      message: 'Ad resumed successfully',
      ad: result.rows[0]
    });

  } catch (error) {
    console.error('Error resuming ad:', error);
    res.status(500).json({ error: 'Failed to resume ad' });
  }
});

// =====================================================
// 6. AD ANALYTICS TRACKING
// =====================================================

// Track ad impression
router.post('/track/impression/:adId', async (req, res) => {
  try {
    const { adId } = req.params;
    const result = await adTrackingService.trackImpression(adId, {
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });
    res.json(result);
  } catch (error) {
    console.error('Error tracking impression:', error);
    res.status(500).json({ error: 'Failed to track impression' });
  }
});

// Track ad click
router.post('/track/click/:adId', async (req, res) => {
  try {
    const { adId } = req.params;
    const result = await adTrackingService.trackClick(adId, {
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });
    res.json(result);
  } catch (error) {
    console.error('Error tracking click:', error);
    res.status(500).json({ error: 'Failed to track click' });
  }
});

// Track ad conversion
router.post('/track/conversion/:adId', async (req, res) => {
  try {
    const { adId } = req.params;
    const result = await adTrackingService.trackConversion(adId);
    res.json(result);
  } catch (error) {
    console.error('Error tracking conversion:', error);
    res.status(500).json({ error: 'Failed to track conversion' });
  }
});

// =====================================================
// 7. AD TIERS & PLACEMENTS (for business dashboard)
// =====================================================

// Get available tiers for ad creation
router.get('/tiers', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        t.id,
        t.name,
        t.display_name,
        t.description,
        t.base_price_daily,
        t.base_price_weekly,
        t.base_price_monthly,
        t.currency,
        t.max_width,
        t.max_height,
        t.supports_video,
        t.supports_animation,
        t.rotation_speed_seconds,
        t.priority_weight,
        t.features,
        json_agg(json_build_object(
          'id', p.id,
          'name', p.name,
          'display_name', p.display_name,
          'page_location', p.page_location,
          'position', p.position,
          'width', p.width,
          'height', p.height
        )) FILTER (WHERE p.id IS NOT NULL) as placements
      FROM ad_space_tiers t
      LEFT JOIN ad_placements p ON t.id = p.tier_id AND p.is_active = true
      WHERE t.is_active = true
      GROUP BY t.id
      ORDER BY t.sort_order
    `);

    res.json({
      tiers: result.rows,
      count: result.rows.length
    });

  } catch (error) {
    console.error('Error fetching ad tiers:', error);
    res.status(500).json({ error: 'Failed to fetch tiers' });
  }
});

// Get placements for a specific tier
router.get('/placements/:tierId', async (req, res) => {
  try {
    const { tierId } = req.params;

    const result = await pool.query(`
      SELECT
        p.id,
        p.name,
        p.display_name,
        p.description,
        p.page_location,
        p.position,
        p.width,
        p.height,
        p.aspect_ratio,
        p.max_concurrent_ads,
        p.rotation_interval_ms,
        COALESCE(p.custom_price_daily, t.base_price_daily) as price_daily,
        COALESCE(p.custom_price_weekly, t.base_price_weekly) as price_weekly,
        COALESCE(p.custom_price_monthly, t.base_price_monthly) as price_monthly
      FROM ad_placements p
      JOIN ad_space_tiers t ON p.tier_id = t.id
      WHERE p.tier_id = $1 AND p.is_active = true AND t.is_active = true
      ORDER BY p.sort_order
    `, [tierId]);

    res.json({
      placements: result.rows,
      count: result.rows.length
    });

  } catch (error) {
    console.error('Error fetching placements:', error);
    res.status(500).json({ error: 'Failed to fetch placements' });
  }
});

module.exports = router;

