-- Migration 046: Split the single 'sidebar' ad space into distinct left/right spaces
-- Date: 2026-09-26
--
-- WHY
-- ad_placements had exactly one sidebar space per tier with position = 'sidebar'.
-- The serving layer mapped BOTH the left and the right ad column onto that single
-- position, so:
--   * the left column and the right column returned the identical ad set, and both
--     started on index 0 => the same ad was visible in both columns at the same time
--   * a buyer could not choose left or right, because only "Sidebar" was sold
--   * the right column is the premium unit (taller container, slower rotation) yet
--     it was priced identically to the left
--
-- WHAT
--   1. Add a distinct placement per tier for each column:
--        sidebar_left_<tier>   position=sidebar_left  300x250  5s rotation
--        sidebar_right_<tier>  position=sidebar_right 300x600  15s rotation, premium priced
--   2. Move any existing campaign that was sold as a generic "Sidebar" onto the
--      matching sidebar_left placement of the SAME tier.
--   3. Deactivate (do not delete) the legacy generic sidebar placements, so historical
--      rows keep resolving through the placement_id FK.
--
-- IDEMPOTENT: safe to run more than once.
--
-- ---------------------------------------------------------------------------
-- PRICING BASIS (the one tunable in this migration)
-- ---------------------------------------------------------------------------
-- RIGHT_PREMIUM_FACTOR below sets how much more the right column costs than the
-- left. 2.0 was chosen from the physical difference between the two units:
--
--   * 300x600 is 2.4x the creative area of the left column's 300x250
--   * the tall unit can carry video and animation, which only the upper tiers support
--   * it is the designated premium column, distinct visual treatment
--
-- Rotation speed is deliberately NOT part of the calculation. With every advert in a
-- column rotating together, each advert's share of voice is 1/N of the slot regardless
-- of the interval, so a slower rotation does not mean less exposure - it means each
-- advert holds the slot longer, which is what makes the tall unit readable.
--
-- Price is NOT linear in area, so 2.0x on a 2.4x area difference is a deliberate
-- discount rather than an accident. To reprice, change the single constant below and
-- re-run this migration after clearing custom_price_* on the sidebar_right rows.
-- The left column keeps custom_price_* NULL so it always tracks the tier base price.
-- ---------------------------------------------------------------------------

-- ============================================
-- 1. CREATE THE LEFT COLUMN PLACEMENTS
-- ============================================
-- custom_price_* intentionally left NULL: the left column IS the base-priced unit.
INSERT INTO ad_placements (
    tier_id, name, display_name, description, page_location, position,
    width, height, aspect_ratio, rotation_interval_ms, max_concurrent_ads,
    sort_order, is_active
)
SELECT
    t.id,
    'sidebar_left_' || t.name,
    'Sidebar Left (' || t.display_name || ')',
    'Left sidebar column (300x250). Blue standard unit, rotates every 5 seconds.',
    'all_pages',
    'sidebar_left',
    300, 250, '1:1',
    5000, 3,
    2, true
FROM ad_space_tiers t
WHERE NOT EXISTS (SELECT 1 FROM ad_placements p WHERE p.name = 'sidebar_left_' || t.name);

-- ============================================
-- 2. CREATE THE RIGHT COLUMN PLACEMENTS
-- ============================================
WITH premium AS (
    SELECT 2.0::numeric AS right_premium_factor   -- <- the one tunable; see header
)
INSERT INTO ad_placements (
    tier_id, name, display_name, description, page_location, position,
    width, height, aspect_ratio, rotation_interval_ms, max_concurrent_ads,
    sort_order, is_active, custom_price_daily, custom_price_weekly, custom_price_monthly
)
SELECT
    t.id,
    'sidebar_right_' || t.name,
    'Sidebar Right (' || t.display_name || ')',
    'Right sidebar column (300x600). Premium tall unit, rotates every 15 seconds so visitors have time to read it.',
    'all_pages',
    'sidebar_right',
    300, 600, '1:2',
    15000, 2,
    3, true,
    ROUND(t.base_price_daily   * premium.right_premium_factor, 2),
    ROUND(t.base_price_weekly  * premium.right_premium_factor, 2),
    ROUND(t.base_price_monthly * premium.right_premium_factor, 2)
FROM ad_space_tiers t
CROSS JOIN premium
WHERE NOT EXISTS (SELECT 1 FROM ad_placements p WHERE p.name = 'sidebar_right_' || t.name);

-- ============================================
-- 3. REASSIGN EXISTING CAMPAIGNS TO THE LEFT COLUMN
-- ============================================
-- WHY THE LEFT COLUMN, and not the right or a split:
--
--   The legacy "Sidebar" space was sold at the tier BASE price and rendered at
--   300x250. The left column is exactly that unit at exactly that price, so moving a
--   campaign there preserves what the buyer actually paid for. Moving them to the right
--   would silently move them onto a unit that is 2.4x larger and priced at a premium
--   multiplier, which both misrepresents the sale and gives away premium inventory that
--   has not been paid for.
--
--   Tier priority is preserved too. Ordering within a column is by tier
--   priority_weight, so a Featured buyer still bills first in the left column, exactly
--   as they did when the single space served both columns.
--
--   The join is on the campaign's own tier, so no campaign changes price band, and the
--   NOT EXISTS guard in step 1 guarantees a target row exists for every tier.
UPDATE ad_campaigns ac
SET placement_id = target.id
FROM ad_placements legacy
JOIN ad_space_tiers t2 ON t2.id = legacy.tier_id
JOIN ad_placements target
  ON target.tier_id = legacy.tier_id
 AND target.name = 'sidebar_left_' || t2.name
WHERE ac.placement_id = legacy.id
  AND legacy.position = 'sidebar'
  AND ac.placement_id IS DISTINCT FROM target.id;

-- ============================================
-- 4. DEACTIVATE THE LEGACY GENERIC SIDEBAR PLACEMENTS
-- ============================================
-- Deactivated rather than deleted: ad_campaigns.placement_id references them, and the
-- FK is ON DELETE SET NULL, so deleting would erase the record of what was sold.
UPDATE ad_placements
SET is_active = false
WHERE position = 'sidebar'
  AND name NOT LIKE 'sidebar\_left\_%'
  AND name NOT LIKE 'sidebar\_right\_%';

-- ============================================
-- 5. REPORT
-- ============================================
DO $$
DECLARE
    left_count    INTEGER;
    right_count   INTEGER;
    moved_count   INTEGER;
    orphan_count  INTEGER;
    price_report  TEXT;
BEGIN
    SELECT COUNT(*) INTO left_count  FROM ad_placements WHERE position = 'sidebar_left'  AND is_active;
    SELECT COUNT(*) INTO right_count FROM ad_placements WHERE position = 'sidebar_right' AND is_active;

    -- Any active campaign still pointing at a legacy slot would be invisible in both
    -- columns. Step 1 + the step 3 join make this impossible, so it is asserted here
    -- rather than left to chance.
    SELECT COUNT(*) INTO orphan_count
    FROM ad_campaigns ac
    JOIN ad_placements p ON p.id = ac.placement_id
    WHERE p.position = 'sidebar' AND ac.status = 'active';

    SELECT COUNT(*) INTO moved_count
    FROM ad_campaigns ac
    JOIN ad_placements p ON p.id = ac.placement_id
    WHERE p.position = 'sidebar_left' AND ac.status = 'active';

    SELECT string_agg(
        t.name || ' R' || COALESCE(p.custom_price_daily, t.base_price_daily)::text || '/day',
        ', ' ORDER BY t.priority_weight) INTO price_report
    FROM ad_placements p JOIN ad_space_tiers t ON t.id = p.tier_id
    WHERE p.position = 'sidebar_right' AND p.is_active;

    RAISE NOTICE 'Migration 046 complete.';
    RAISE NOTICE '  placements : % left, % right', left_count, right_count;
    RAISE NOTICE '  campaigns  : % now on sidebar_left, % orphaned on a legacy slot', moved_count, orphan_count;
    RAISE NOTICE '  right col  : %', price_report;

    IF orphan_count > 0 THEN
        RAISE EXCEPTION 'Migration 046: % active campaign(s) still reference a legacy sidebar slot and would not be served. Fix before deploying.', orphan_count;
    END IF;
END $$;
