-- Migration 047: Add the missing blog and grow page ad placements
-- Date: 2026-09-26
--
-- WHY
-- Two ad spaces are RENDERED on the site but could never be SOLD, because no
-- ad_placements row has ever existed for them:
--
--   <app-inline-ad placement="blog_list">  on /blog
--   <app-inline-ad placement="grow_page">  on /grow
--
-- Both slots request a page_location ('blog' and 'grow_page') that the schema seed in
-- schema-with-rbac-multitenancy.sql never creates. The seed does create
-- restaurant_list (page_location 'restaurant_list') and specialist_list (page_location
-- 'specialists') for the same 'inline' position, but not blog or grow_page.
--
-- The result was that the blog and grow pages have always rendered their ad slot as an
-- empty "Advertise Here" state, the campaign form could never offer that inventory, and
-- nobody could pay for it. Verified against a database built from the seed: both spaces
-- returned 0 sellable rows.
--
-- WHAT
-- Create the two missing placement families, one row per tier, matching the dimensions
-- and rotation of the other listing-page banners (468x60 inline).
--
-- IDEMPOTENT: safe to run more than once.

-- ============================================
-- BLOG LISTING BANNER
-- ============================================
INSERT INTO ad_placements (
    tier_id, name, display_name, description, page_location, position,
    width, height, aspect_ratio, rotation_interval_ms, max_concurrent_ads,
    sort_order, is_active
)
SELECT
    t.id,
    'blog_list_' || t.name,
    'Blog List (' || t.display_name || ')',
    'Banner in the blog listing (468x60).',
    'blog',
    'inline',
    468, 60, '8:1',
    10000, 3,
    9, true
FROM ad_space_tiers t
WHERE NOT EXISTS (SELECT 1 FROM ad_placements p WHERE p.name = 'blog_list_' || t.name);

-- ============================================
-- GROW PAGE BANNER
-- ============================================
INSERT INTO ad_placements (
    tier_id, name, display_name, description, page_location, position,
    width, height, aspect_ratio, rotation_interval_ms, max_concurrent_ads,
    sort_order, is_active
)
SELECT
    t.id,
    'grow_page_' || t.name,
    'Grow Page (' || t.display_name || ')',
    'Banner on the business Grow page (468x60).',
    'grow_page',
    'inline',
    468, 60, '8:1',
    10000, 3,
    10, true
FROM ad_space_tiers t
WHERE NOT EXISTS (SELECT 1 FROM ad_placements p WHERE p.name = 'grow_page_' || t.name);

-- ============================================
-- REPORT
-- ============================================
DO $$
DECLARE
    blog_count  INTEGER;
    grow_count  INTEGER;
BEGIN
    SELECT COUNT(*) INTO blog_count FROM ad_placements
     WHERE page_location = 'blog' AND is_active;
    SELECT COUNT(*) INTO grow_count FROM ad_placements
     WHERE page_location = 'grow_page' AND is_active;

    RAISE NOTICE 'Migration 047 complete: % blog placements, % grow_page placements created (previously 0 - both slots were dead inventory)', blog_count, grow_count;
END $$;
