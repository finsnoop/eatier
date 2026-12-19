-- Migration 069: make the Blog List and Grow Page ad spaces sellable again.
-- Production already had rows named blog_list_<tier> / grow_page_<tier>, but pointing
-- at a different tier/position or switched off, so 047/060 skipped them and /grow
-- showed 9 of the 11 spaces. Repair those rows in place (keeping their ids, prices
-- and campaigns) and insert any that are genuinely missing.
DO $$
DECLARE
  slot RECORD;
  t RECORD;
BEGIN
  IF to_regclass('public.ad_placements') IS NULL OR to_regclass('public.ad_space_tiers') IS NULL THEN
    RETURN;
  END IF;

  FOR slot IN SELECT * FROM (VALUES
      ('blog_list', 'blog', 'Blog List', 'Banner in the blog listing (468x60).', 9),
      ('grow_page', 'grow_page', 'Grow Page', 'Banner on the business Grow page (468x60).', 10)
    ) AS v(prefix, location, label, description, ordering)
  LOOP
    FOR t IN SELECT id, name, display_name FROM ad_space_tiers WHERE is_active LOOP
      IF EXISTS (SELECT 1 FROM ad_placements WHERE name = slot.prefix || '_' || t.name) THEN
        UPDATE ad_placements SET
          tier_id = t.id,
          page_location = slot.location,
          position = 'inline',
          width = 468, height = 60, aspect_ratio = '39:5',
          display_name = COALESCE(NULLIF(display_name, ''), slot.label || ' (' || t.display_name || ')'),
          description = slot.description,
          is_active = true
        WHERE name = slot.prefix || '_' || t.name;
      ELSIF NOT EXISTS (SELECT 1 FROM ad_placements p WHERE p.tier_id = t.id AND p.position = 'inline' AND p.page_location = slot.location) THEN
        INSERT INTO ad_placements (tier_id, name, display_name, description, page_location, position,
                                   width, height, aspect_ratio, rotation_interval_ms, max_concurrent_ads, sort_order, is_active)
        VALUES (t.id, slot.prefix || '_' || t.name, slot.label || ' (' || t.display_name || ')', slot.description,
                slot.location, 'inline', 468, 60, '39:5', 10000, 3, slot.ordering, true);
      ELSE
        UPDATE ad_placements SET is_active = true
        WHERE tier_id = t.id AND position = 'inline' AND page_location = slot.location;
      END IF;
    END LOOP;
  END LOOP;
END $$;
