const pool = require('../config/database');

class AdTrackingService {
  /**
   * Charge a campaign for a billable event, enforcing both the campaign's
   * remaining balance and its daily budget.
   *
   * Must be called inside an open transaction. Locks the campaign row
   * (FOR UPDATE) so concurrent impressions/clicks cannot overspend.
   *
   * @param {Object} client - pg client inside a transaction
   * @param {string} adId - Campaign ID
   * @param {'cpc'|'cpm'} pricing - Which price to apply
   * @returns {Promise<{charged: boolean, cost: number, remaining?: number, error?: string}>}
   */
  async chargeCampaign(client, adId, pricing) {
    const campaignResult = await client.query(`
      SELECT
        id,
        cpc,
        cpm,
        daily_budget,
        COALESCE(remaining_amount, 0) AS remaining_amount,
        status
      FROM ad_campaigns
      WHERE id = $1
      FOR UPDATE
    `, [adId]);

    if (campaignResult.rows.length === 0 || campaignResult.rows[0].status !== 'active') {
      return { charged: false, cost: 0, error: 'Campaign not found or not active' };
    }

    const campaign = campaignResult.rows[0];

    // CPM is expressed per 1000 impressions.
    let cost = 0;
    if (pricing === 'cpm') {
      cost = campaign.cpm ? parseFloat(campaign.cpm) / 1000 : 0;
    } else {
      cost = campaign.cpc ? parseFloat(campaign.cpc) : 0;
    }
    if (!Number.isFinite(cost) || cost < 0) cost = 0;
    cost = Math.round(cost * 10000) / 10000;

    const remaining = parseFloat(campaign.remaining_amount) || 0;

    // No budget left: stop the campaign so it can never serve again.
    if (cost > 0 && remaining < cost) {
      await this.completeCampaign(client, adId);
      return { charged: false, cost: 0, error: 'Campaign budget exhausted' };
    }

    // Respect the daily budget (does not stop the campaign, it resumes tomorrow).
    const dailyBudget = parseFloat(campaign.daily_budget) || 0;
    if (cost > 0 && dailyBudget > 0) {
      const spendResult = await client.query(`
        SELECT COALESCE(spend, 0) AS spend
        FROM ad_campaign_daily_stats
        WHERE campaign_id = $1 AND stat_date = CURRENT_DATE
      `, [adId]);
      const todaySpend = parseFloat(spendResult.rows[0]?.spend) || 0;
      if (todaySpend + cost > dailyBudget) {
        return { charged: false, cost: 0, error: 'Daily budget reached' };
      }
    }

    if (cost === 0) {
      return { charged: true, cost: 0, remaining };
    }

    // Atomic, guarded decrement. Completes the campaign when the balance hits 0.
    const updateResult = await client.query(`
      UPDATE ad_campaigns
      SET
        spent = COALESCE(spent, 0) + $2,
        remaining_amount = remaining_amount - $2,
        status = CASE WHEN remaining_amount - $2 <= 0 THEN 'completed' ELSE status END,
        is_active = CASE WHEN remaining_amount - $2 <= 0 THEN false ELSE is_active END,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
        AND status = 'active'
        AND COALESCE(remaining_amount, 0) >= $2
      RETURNING remaining_amount, status
    `, [adId, cost]);

    if (updateResult.rows.length === 0) {
      // Lost a race to another event that consumed the balance.
      await this.completeCampaign(client, adId);
      return { charged: false, cost: 0, error: 'Campaign budget exhausted' };
    }

    return {
      charged: true,
      cost,
      remaining: parseFloat(updateResult.rows[0].remaining_amount) || 0
    };
  }

  /**
   * Mark a campaign as completed/stopped (no longer servable).
   */
  async completeCampaign(client, adId) {
    await client.query(`
      UPDATE ad_campaigns
      SET status = 'completed', is_active = false, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND status = 'active'
    `, [adId]);
  }

  /**
   * Track an ad impression with CPM-based cost calculation.
   * @param {string} adId - Campaign ID
   * @param {Object} options - { userId, ipAddress, userAgent, placement }
   * @returns {Object} - { success, costPerImpression }
   */
  /**
   * MONEY/FRAUD: the tracking endpoints are public, so without this anyone could
   * drain a competitor's budget by replaying clicks/impressions. Only the first
   * event per IP per campaign within the window is billable.
   */
  async isDuplicate(client, table, adId, ipAddress, minutes) {
    if (!ipAddress) return false;
    const { rows } = await client.query(
      `SELECT 1 FROM ${table} WHERE campaign_id = $1 AND ip_address = $2
         AND created_at > NOW() - make_interval(mins => $3) LIMIT 1`,
      [adId, String(ipAddress).slice(0, 50), minutes]
    );
    return rows.length > 0;
  }

  async trackImpression(adId, { userId = null, ipAddress = null, userAgent = null, placement = null } = {}) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (await this.isDuplicate(client, 'ad_impressions', adId, ipAddress, 5)) {
        await client.query('ROLLBACK');
        return { success: true, duplicate: true, costPerImpression: 0 };
      }

      const charge = await this.chargeCampaign(client, adId, 'cpm');

      if (charge.error === 'Campaign not found or not active') {
        await client.query('ROLLBACK');
        return { success: false, error: charge.error };
      }

      // Record the event (even if unbilled) so analytics stay accurate.
      await client.query(`
        INSERT INTO ad_impressions (campaign_id, user_id, ip_address, user_agent, placement)
        VALUES ($1, $2, $3, $4, $5)
      `, [adId, userId, ipAddress ? String(ipAddress).slice(0, 50) : null, userAgent ? String(userAgent).slice(0, 500) : null,
          placement ? String(placement).slice(0, 100) : null]);

      await this.updateDailyStats(client, adId, 'impression', charge.cost);

      await client.query('COMMIT');
      return {
        success: charge.charged,
        costPerImpression: charge.cost,
        remainingAmount: charge.remaining,
        ...(charge.charged ? {} : { error: charge.error })
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Track an ad click with CPC-based cost calculation.
   * @param {string} adId - Campaign ID
   * @param {Object} options - { userId, impressionId, ipAddress, userAgent }
   * @returns {Object} - { success, costPerClick }
   */
  async trackClick(adId, { userId = null, impressionId = null, ipAddress = null, userAgent = null } = {}) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (await this.isDuplicate(client, 'ad_clicks', adId, ipAddress, 30)) {
        await client.query('ROLLBACK');
        return { success: true, duplicate: true, costPerClick: 0 };
      }

      const charge = await this.chargeCampaign(client, adId, 'cpc');

      if (charge.error === 'Campaign not found or not active') {
        await client.query('ROLLBACK');
        return { success: false, error: charge.error };
      }

      await client.query(`
        INSERT INTO ad_clicks (campaign_id, impression_id, user_id, ip_address, user_agent)
        VALUES ($1, $2, $3, $4, $5)
      `, [adId, impressionId, userId, ipAddress ? String(ipAddress).slice(0, 50) : null, userAgent ? String(userAgent).slice(0, 500) : null]);

      await this.updateDailyStats(client, adId, 'click', charge.cost);

      await client.query('COMMIT');
      return {
        success: charge.charged,
        costPerClick: charge.cost,
        remainingAmount: charge.remaining,
        ...(charge.charged ? {} : { error: charge.error })
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Track an ad conversion.
   * @param {string} adId - Campaign ID
   * @param {Object} options - { userId, value }
   * @returns {Object} - { success }
   */
  async trackConversion(adId, { userId = null, value = 0 } = {}) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const result = await client.query(`
        UPDATE ad_campaigns
        SET
          conversions = conversions + 1,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 AND status = 'active'
      `, [adId]);

      if (result.rowCount === 0) {
        await client.query('ROLLBACK');
        return { success: false, error: 'Campaign not found or not active' };
      }

      await this.updateDailyStats(client, adId, 'conversion', 0);

      await client.query('COMMIT');
      return { success: true };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Update daily stats (upsert)
   */
  async updateDailyStats(client, campaignId, type, cost) {
    const impressionIncrement = type === 'impression' ? 1 : 0;
    const clickIncrement = type === 'click' ? 1 : 0;
    const conversionIncrement = type === 'conversion' ? 1 : 0;

    await client.query(`
      INSERT INTO ad_campaign_daily_stats (campaign_id, stat_date, impressions, clicks, conversions, spend, ctr)
      VALUES ($1, CURRENT_DATE, $2, $3, $4, $5, 0)
      ON CONFLICT (campaign_id, stat_date)
      DO UPDATE SET
        impressions = ad_campaign_daily_stats.impressions + $2,
        clicks = ad_campaign_daily_stats.clicks + $3,
        conversions = ad_campaign_daily_stats.conversions + $4,
        spend = ad_campaign_daily_stats.spend + $5,
        ctr = CASE
          WHEN (ad_campaign_daily_stats.impressions + $2) > 0
          THEN ROUND(((ad_campaign_daily_stats.clicks + $3)::numeric / (ad_campaign_daily_stats.impressions + $2)::numeric * 100), 2)
          ELSE 0
        END
    `, [campaignId, impressionIncrement, clickIncrement, conversionIncrement, cost]);
  }
}

module.exports = new AdTrackingService();
