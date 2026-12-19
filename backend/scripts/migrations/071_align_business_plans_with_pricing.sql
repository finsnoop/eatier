-- Align the business-owner plans with the published pricing (/pricing, /grow, accounts):
--
--   Starter       R49/month    Review management, Reservation system                       1 location
--   Basic         R249/month   + Loyalty, Online ordering, Analytics, Social media (Most Popular) 1 location
--   Professional  R599/month   + Multi-location, Custom branding, Email marketing,
--                              Priority support, Advanced analytics                          3 locations
--   Enterprise    R1499/month  + API access, Custom integrations                             unlimited
--
-- Older installs seeded duplicate rows (e.g. 'professional' and 'business_owner_pro').
-- One row per tier stays active (the one with most subscribers, then the published
-- price, then the newest); duplicates are hidden but keep identical features so anyone
-- still subscribed to them gets exactly what the tier promises.
DO $$
DECLARE
  tier RECORD;
  keep_id UUID;
  itiyum UUID;
BEGIN
  SELECT id INTO itiyum FROM tenants WHERE slug = 'itiyum';
  IF itiyum IS NULL THEN RETURN; END IF;

  FOR tier IN
    SELECT * FROM (VALUES
      ('Starter',      49.00,   1, 1, false,
        '{"reviewManagement":true,"reservationSystem":true,"loyaltyProgram":false,"onlineOrdering":false,"analyticsAccess":false,"socialMediaIntegration":false,"multiLocation":false,"customBranding":false,"emailMarketing":false,"prioritySupport":false,"advancedAnalytics":false,"apiAccess":false,"customIntegrations":false}'::jsonb,
        ARRAY['starter','business_owner_free','business_owner_starter']),
      ('Basic',        249.00,  1, 2, true,
        '{"reviewManagement":true,"reservationSystem":true,"loyaltyProgram":true,"onlineOrdering":true,"analyticsAccess":true,"socialMediaIntegration":true,"multiLocation":false,"customBranding":false,"emailMarketing":false,"prioritySupport":false,"advancedAnalytics":false,"apiAccess":false,"customIntegrations":false}'::jsonb,
        ARRAY['basic','business_owner_basic']),
      ('Professional', 599.00,  3, 3, false,
        '{"reviewManagement":true,"reservationSystem":true,"loyaltyProgram":true,"onlineOrdering":true,"analyticsAccess":true,"socialMediaIntegration":true,"multiLocation":true,"customBranding":true,"emailMarketing":true,"prioritySupport":true,"advancedAnalytics":true,"apiAccess":false,"customIntegrations":false}'::jsonb,
        ARRAY['professional','business_owner_pro','business_owner_professional']),
      ('Enterprise',   1499.00, -1, 4, false,
        '{"reviewManagement":true,"reservationSystem":true,"loyaltyProgram":true,"onlineOrdering":true,"analyticsAccess":true,"socialMediaIntegration":true,"multiLocation":true,"customBranding":true,"emailMarketing":true,"prioritySupport":true,"advancedAnalytics":true,"apiAccess":true,"customIntegrations":true}'::jsonb,
        ARRAY['enterprise','business_owner_enterprise'])
    ) AS t(name, price, max_locations, display_order, popular, features, codes)
  LOOP
    SELECT sp.id INTO keep_id
    FROM subscription_plans sp
    WHERE sp.tenant_id = itiyum AND sp.user_type = 'business_owner'
      AND (LOWER(sp.name) = LOWER(tier.name) OR sp.plan_code = ANY(tier.codes))
    ORDER BY (SELECT COUNT(*) FROM user_subscriptions us WHERE us.plan_id = sp.id AND us.status = 'active') DESC,
             (sp.monthly_price = tier.price) DESC,
             sp.is_active DESC,
             sp.created_at DESC
    LIMIT 1;

    IF keep_id IS NULL THEN
      INSERT INTO subscription_plans (tenant_id, plan_code, user_type, name, description, monthly_price, yearly_price,
                                      features, max_menu_items, max_images, max_locations, advertising_credits,
                                      is_popular, is_active, display_order, trial_days)
      VALUES (itiyum, 'business_owner_' || LOWER(tier.name), 'business_owner', tier.name, tier.name || ' plan',
              tier.price, tier.price * 10, tier.features, -1, -1, tier.max_locations, 0,
              tier.popular, true, tier.display_order, 14)
      RETURNING id INTO keep_id;
    END IF;

    -- Every row of this tier (kept + duplicates) grants exactly the tier's features
    UPDATE subscription_plans sp
    SET features = COALESCE(sp.features, '{}'::jsonb) || tier.features,
        max_locations = tier.max_locations,
        updated_at = NOW()
    WHERE sp.tenant_id = itiyum AND sp.user_type = 'business_owner'
      AND (LOWER(sp.name) = LOWER(tier.name) OR sp.plan_code = ANY(tier.codes));

    UPDATE subscription_plans
    SET name = tier.name,
        monthly_price = tier.price,
        yearly_price = CASE WHEN yearly_price BETWEEN tier.price * 8 AND tier.price * 12 THEN yearly_price ELSE tier.price * 10 END,
        is_active = true,
        is_popular = tier.popular,
        display_order = tier.display_order
    WHERE id = keep_id;

    UPDATE subscription_plans
    SET is_active = false, is_popular = false
    WHERE tenant_id = itiyum AND user_type = 'business_owner' AND id <> keep_id
      AND (LOWER(name) = LOWER(tier.name) OR plan_code = ANY(tier.codes));
  END LOOP;
END $$;
