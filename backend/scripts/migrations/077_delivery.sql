-- Migration 077: asset-light delivery (management proposal slide 13)
--   Phase 1: restaurants deliver with their own drivers. The diner pays the restaurant's
--   delivery charge plus an Itiyum service margin; Itiyum adds a small dispatch fee per
--   delivered order to the monthly invoice. Third-party couriers (Uber Direct, Picup, ...)
--   plug into the same deliveries table later through services/delivery/providers.js.

-- What the restaurant charges for delivery (its courier cost). No row: Itiyum's default
-- distance pricing (R25 + R8/km, R25 to R150).
CREATE TABLE IF NOT EXISTS delivery_settings (
  business_id UUID PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  fee_mode VARCHAR(10) NOT NULL DEFAULT 'distance' CHECK (fee_mode IN ('flat', 'distance')),
  flat_fee NUMERIC(10,2) NOT NULL DEFAULT 30,
  base_fee NUMERIC(10,2) NOT NULL DEFAULT 25,
  per_km NUMERIC(10,2) NOT NULL DEFAULT 8,
  min_fee NUMERIC(10,2) NOT NULL DEFAULT 25,
  max_fee NUMERIC(10,2) NOT NULL DEFAULT 150,
  max_distance_km NUMERIC(6,2) NOT NULL DEFAULT 10,
  min_order NUMERIC(10,2) NOT NULL DEFAULT 0,
  free_over NUMERIC(10,2),                       -- restaurant covers delivery above this food value
  prep_minutes INTEGER NOT NULL DEFAULT 25,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS delivery_drivers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  phone VARCHAR(40) NOT NULL,
  vehicle VARCHAR(60),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_delivery_drivers_business ON delivery_drivers(business_id) WHERE is_active;

CREATE TABLE IF NOT EXISTS deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  provider VARCHAR(20) NOT NULL DEFAULT 'merchant',      -- merchant | uber_direct | picup | ...
  provider_reference VARCHAR(120),
  driver_id UUID REFERENCES delivery_drivers(id) ON DELETE SET NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'assigned', 'picked_up', 'on_the_way', 'delivered', 'failed', 'cancelled')),
  driver_token CHAR(40) NOT NULL UNIQUE,                 -- the driver's link (no account needed)
  tracking_token CHAR(40) NOT NULL UNIQUE,               -- the diner's tracking link
  distance_km NUMERIC(6,2),
  eta_at TIMESTAMPTZ,
  last_lat NUMERIC(9,6),
  last_lng NUMERIC(9,6),
  last_location_at TIMESTAMPTZ,
  failed_reason TEXT,
  assigned_at TIMESTAMPTZ,
  picked_up_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_deliveries_business_status ON deliveries(business_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS delivery_events (
  id BIGSERIAL PRIMARY KEY,
  delivery_id UUID NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL,
  note TEXT,
  actor VARCHAR(20) NOT NULL,                            -- restaurant | driver | system | provider
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_delivery_events_delivery ON delivery_events(delivery_id, created_at);

-- What the diner's delivery fee is made of
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS delivery_courier_fee NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivery_margin NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivery_margin_status VARCHAR(20);   -- pending | collected | accrued | reversed

-- Itiyum's margin on the delivery charge, editable in Admin → Finance → Settings
INSERT INTO finance_settings (key, value, description) VALUES
  ('delivery_margin_percent', '10', 'Itiyum margin added to the restaurant''s delivery charge (%)'),
  ('delivery_margin_min', '2', 'Smallest delivery margin per order (ZAR)'),
  ('delivery_margin_max', '12', 'Largest delivery margin per order (ZAR)')
ON CONFLICT (key) DO NOTHING;

-- Dispatch fee per delivered order on plans that include delivery (Enterprise negotiates)
UPDATE subscription_plans SET delivery_dispatch_fee = CASE LOWER(name)
    WHEN 'starter' THEN 3 WHEN 'pro' THEN 2 WHEN 'business' THEN 1 ELSE delivery_dispatch_fee END,
  updated_at = NOW()
WHERE user_type = 'business_owner' AND is_active AND LOWER(name) IN ('starter', 'pro', 'business') AND delivery_dispatch_fee = 0;
