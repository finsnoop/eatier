-- Migration 045: Ad campaign balance integrity
-- Date: 2026-09-12
-- Description:
--   * Adds the payment tracking columns the ad routes/serving already reference
--     (payment_completed_at, amount_paid) so paid campaigns can be activated.
--   * Backfills balances for existing campaigns.
--   * Adds a non-negative balance guard so an ad can never spend more than it
--     was funded with (ads stop serving once remaining_amount reaches 0).

-- ============================================
-- AD_CAMPAIGNS PAYMENT / BALANCE COLUMNS
-- ============================================
ALTER TABLE ad_campaigns ADD COLUMN IF NOT EXISTS payment_completed_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE ad_campaigns ADD COLUMN IF NOT EXISTS amount_paid DECIMAL(12, 2) DEFAULT 0;
ALTER TABLE ad_campaigns ADD COLUMN IF NOT EXISTS spent DECIMAL(10, 2) DEFAULT 0;
ALTER TABLE ad_campaigns ADD COLUMN IF NOT EXISTS cpc DECIMAL(10, 4);
ALTER TABLE ad_campaigns ADD COLUMN IF NOT EXISTS cpm DECIMAL(10, 4);

-- ============================================
-- BACKFILL EXISTING ROWS
-- ============================================
-- Any campaign with no remaining balance falls back to its total budget.
UPDATE ad_campaigns
SET remaining_amount = COALESCE(total_budget, budget, 0)
WHERE remaining_amount IS NULL;

UPDATE ad_campaigns
SET spent = 0
WHERE spent IS NULL;

-- Campaigns that are already paid should reflect the amount they were funded with.
UPDATE ad_campaigns
SET amount_paid = COALESCE(total_budget, 0)
WHERE payment_required = false
  AND COALESCE(amount_paid, 0) = 0
  AND COALESCE(total_budget, 0) > 0;

-- Grandfather campaigns that are already live under the old system: they are
-- treated as funded so the new payment_required serving gate does not hide them.
UPDATE ad_campaigns
SET payment_required = false,
    payment_completed_at = COALESCE(payment_completed_at, updated_at, created_at, CURRENT_TIMESTAMP),
    amount_paid = CASE
      WHEN COALESCE(amount_paid, 0) = 0 THEN COALESCE(total_budget, 0)
      ELSE amount_paid
    END
WHERE status = 'active'
  AND is_active = true
  AND payment_required = true;

-- ============================================
-- GUARDRAIL: NEVER SPEND BELOW ZERO
-- ============================================
-- NOT VALID so legacy rows (from before this fix) cannot block the migration;
-- the constraint is still enforced for every INSERT/UPDATE from now on.
ALTER TABLE ad_campaigns
  DROP CONSTRAINT IF EXISTS chk_ad_campaigns_remaining_non_negative;
ALTER TABLE ad_campaigns
  ADD CONSTRAINT chk_ad_campaigns_remaining_non_negative
  CHECK (remaining_amount IS NULL OR remaining_amount >= 0) NOT VALID;

-- ============================================
-- SERVING INDEX
-- ============================================
CREATE INDEX IF NOT EXISTS idx_ad_campaigns_active_budget
  ON ad_campaigns (status, is_active, remaining_amount);

-- ============================================
-- DAILY STATS CTR PRECISION
-- ============================================
-- The tracking service stores CTR as a percentage (e.g. 12.34). The original
-- DECIMAL(5,4) column only holds up to 9.9999 and would raise a numeric overflow
-- once a campaign's CTR passed ~10%, rolling back the impression/click charge.
ALTER TABLE IF EXISTS ad_campaign_daily_stats
  ALTER COLUMN ctr TYPE DECIMAL(7, 2) USING ctr::numeric;
