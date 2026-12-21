-- Migration 073: five merchant tiers with commission (management proposal, Dec 2026)
--
--   Free R0 · Starter R49 · Pro R249 · Business R599 · Enterprise R1499 (Enterprise: negotiated)
--   Commission on completed orders (food value only): 5% · 3.5% · 2.5% · 1.5% · 1.5% (per-merchant override)
--
-- Today's paid rows keep their subscribers: Basic (R249) becomes Pro and Professional
-- (R599) becomes Business; their feature sets only grow. A venue with no active plan
-- now runs on the Free plan (listing, menu and online ordering stay on) instead of
-- having its features paused. Every value here is editable in Admin → Plans & Billing.

ALTER TABLE subscription_plans
  ADD COLUMN IF NOT EXISTS commission_rate NUMERIC(5,2) NOT NULL DEFAULT 0,          -- % of food value per completed order
  ADD COLUMN IF NOT EXISTS booking_fee NUMERIC(10,2) NOT NULL DEFAULT 0,             -- per confirmed booking
  ADD COLUMN IF NOT EXISTS seated_guest_fee NUMERIC(10,2) NOT NULL DEFAULT 0,        -- per seated guest (completed booking)
  ADD COLUMN IF NOT EXISTS reservation_monthly_limit INTEGER NOT NULL DEFAULT -1,    -- online bookings per venue per month, -1 = unlimited
  ADD COLUMN IF NOT EXISTS delivery_dispatch_fee NUMERIC(10,2) NOT NULL DEFAULT 0;   -- per delivery dispatched through Itiyum

-- Negotiated terms per merchant (Enterprise and pilots). NULL = the plan's value.
ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS commission_rate_override NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS commission_notes TEXT;

DO $$
DECLARE
  itiyum UUID;
  free_id UUID;
BEGIN
  SELECT id INTO itiyum FROM tenants WHERE slug = 'itiyum';
  IF itiyum IS NULL THEN RETURN; END IF;

  -- Renames (rows and subscribers kept)
  UPDATE subscription_plans SET name = 'Pro', description = 'Pro plan', updated_at = NOW()
   WHERE tenant_id = itiyum AND user_type = 'business_owner' AND LOWER(name) = 'basic';
  UPDATE subscription_plans SET name = 'Business', description = 'Business plan', updated_at = NOW()
   WHERE tenant_id = itiyum AND user_type = 'business_owner' AND LOWER(name) = 'professional';

  -- Free tier
  SELECT id INTO free_id FROM subscription_plans
   WHERE tenant_id = itiyum AND user_type = 'business_owner' AND (plan_code = 'business_free_tier' OR LOWER(name) = 'free')
   ORDER BY is_active DESC, created_at LIMIT 1;
  IF free_id IS NULL THEN
    INSERT INTO subscription_plans (tenant_id, plan_code, user_type, name, description, monthly_price, yearly_price,
                                    features, max_menu_items, max_images, max_locations, advertising_credits,
                                    is_popular, is_active, display_order, trial_days)
    VALUES (itiyum, 'business_free_tier', 'business_owner', 'Free', 'Free plan', 0, 0, '{}'::jsonb,
            -1, 10, 1, 0, false, true, 0, 0)
    RETURNING id INTO free_id;
  END IF;

  -- Tier definitions (features only grow for existing subscribers)
  UPDATE subscription_plans sp SET
    monthly_price = t.price,
    yearly_price = CASE WHEN t.price = 0 THEN 0
                        WHEN sp.yearly_price BETWEEN t.price * 8 AND t.price * 12 THEN sp.yearly_price
                        ELSE t.price * 10 END,
    display_order = t.ord,
    is_popular = t.popular,
    is_active = true,
    max_locations = t.locations,
    advertising_credits = t.ad_credits,
    commission_rate = t.commission,
    booking_fee = t.booking_fee,
    reservation_monthly_limit = t.res_limit,
    delivery_dispatch_fee = t.dispatch_fee,
    features = COALESCE(sp.features, '{}'::jsonb) || t.features,
    updated_at = NOW()
  FROM (VALUES
    ('free', 0.00, 0, false, 1, 0.00, 5.00, 4.00, 20, 0.00,
      '{"onlineOrdering":true,"reservationSystem":true,"reviewManagement":true,"deliveryOrders":false,"customerManagement":false,"analyticsAccess":false,"loyaltyProgram":false,"socialMediaIntegration":false,"customBranding":false,"brandedOrderingSite":false,"aiInsights":false,"advancedAnalytics":false,"multiLocation":false,"emailMarketing":false,"prioritySupport":false,"premiumReservations":false,"apiAccess":false,"customIntegrations":false,"whiteLabel":false}'::jsonb),
    ('starter', 49.00, 1, false, 1, 0.00, 3.50, 0.00, -1, 0.00,
      '{"onlineOrdering":true,"reservationSystem":true,"reviewManagement":true,"deliveryOrders":true,"customerManagement":true,"analyticsAccess":true}'::jsonb),
    ('pro', 249.00, 2, true, 1, 25.00, 2.50, 0.00, -1, 0.00,
      '{"onlineOrdering":true,"reservationSystem":true,"reviewManagement":true,"deliveryOrders":true,"customerManagement":true,"analyticsAccess":true,"loyaltyProgram":true,"socialMediaIntegration":true,"advancedAnalytics":true,"customBranding":true,"brandedOrderingSite":true,"aiInsights":true}'::jsonb),
    ('business', 599.00, 3, false, 3, 100.00, 1.50, 0.00, -1, 0.00,
      '{"onlineOrdering":true,"reservationSystem":true,"reviewManagement":true,"deliveryOrders":true,"customerManagement":true,"analyticsAccess":true,"loyaltyProgram":true,"socialMediaIntegration":true,"advancedAnalytics":true,"customBranding":true,"brandedOrderingSite":true,"aiInsights":true,"multiLocation":true,"emailMarketing":true,"prioritySupport":true,"premiumReservations":true,"apiAccess":true}'::jsonb),
    ('enterprise', 1499.00, 4, false, -1, 250.00, 1.50, 0.00, -1, 0.00,
      '{"onlineOrdering":true,"reservationSystem":true,"reviewManagement":true,"deliveryOrders":true,"customerManagement":true,"analyticsAccess":true,"loyaltyProgram":true,"socialMediaIntegration":true,"advancedAnalytics":true,"customBranding":true,"brandedOrderingSite":true,"aiInsights":true,"multiLocation":true,"emailMarketing":true,"prioritySupport":true,"premiumReservations":true,"apiAccess":true,"customIntegrations":true,"whiteLabel":true}'::jsonb)
  ) AS t(tier, price, ord, popular, locations, ad_credits, commission, booking_fee, res_limit, dispatch_fee, features)
  WHERE sp.tenant_id = itiyum AND sp.user_type = 'business_owner' AND sp.is_active
    AND LOWER(sp.name) = t.tier;
END $$;
