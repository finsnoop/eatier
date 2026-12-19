-- Older installations either lack these slots or use 728x90 artwork.
-- Keep existing placement IDs, prices, campaigns and deliberately disabled rows.
WITH slots(location, label, ordering) AS (
  VALUES ('blog', 'Blog List', 9), ('grow_page', 'Grow Page', 10)
)
INSERT INTO ad_placements (
  tier_id, name, display_name, description, page_location, position,
  width, height, aspect_ratio, rotation_interval_ms, max_concurrent_ads, sort_order, is_active
)
SELECT t.id, CASE WHEN s.location = 'blog' THEN 'blog_list' ELSE 'grow_page' END || '_' || t.name,
       s.label || ' (' || t.display_name || ')', s.label || ' banner (468x60).',
       s.location, 'inline', 468, 60, '39:5', 10000, 3, s.ordering, true
FROM ad_space_tiers t CROSS JOIN slots s
WHERE t.is_active AND NOT EXISTS (
  SELECT 1 FROM ad_placements p
  WHERE p.tier_id = t.id AND p.position = 'inline' AND p.page_location = s.location
)
-- A placement may already exist under this name with a different tier/position
-- (e.g. from migration 047 or an admin edit). Keep it rather than failing.
ON CONFLICT (name) DO NOTHING;

UPDATE ad_placements
SET width = 468, height = 60, aspect_ratio = '39:5',
    description = CASE WHEN page_location = 'blog' THEN 'Banner in the blog listing (468x60).'
                       ELSE 'Banner on the business Grow page (468x60).' END
WHERE position = 'inline' AND page_location IN ('blog', 'grow_page');
