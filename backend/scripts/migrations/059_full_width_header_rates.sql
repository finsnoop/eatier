-- Full-width header artwork keeps the ratio of existing 728 x 90 creatives.
-- Custom prices are complete placement rates, including the tier base.
UPDATE ad_placements AS p
SET width = 1456,
    height = 180,
    aspect_ratio = '364:45',
    description = 'Full-width banner below the navigation. Recommended artwork 1456 x 180 px.',
    custom_price_daily = ROUND(t.base_price_daily * 1.50, 2),
    custom_price_weekly = ROUND(t.base_price_weekly * 1.50, 2),
    custom_price_monthly = ROUND(t.base_price_monthly * 1.50, 2)
FROM ad_space_tiers AS t
WHERE p.tier_id = t.id AND p.position = 'header';
