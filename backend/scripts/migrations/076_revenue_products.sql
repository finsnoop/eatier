-- Migration 076: revenue products (management proposal slides 3, 15, 16)
--   reservations: monthly limits, confirmed-booking and seated-guest fees, deposits paid
--                 directly to the restaurant
--   advertising:  self-service promotions (featured venue, sponsored search per click,
--                 homepage feature, featured dish, sponsored category, geographic
--                 targeting, push and email campaigns, managed campaigns, add-ons)
--   leads:        qualified event / catering / group requests routed to venues for a fee
-- Every price is Itiyum's own starting price and editable in Admin → Finance → Products.

-- ------------------------------------------------------------------ reservations
CREATE TABLE IF NOT EXISTS booking_deposit_settings (
  business_id UUID PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT false,
  amount_per_guest NUMERIC(10,2) NOT NULL DEFAULT 0,
  min_party_size INTEGER NOT NULL DEFAULT 1,
  refund_window_hours INTEGER NOT NULL DEFAULT 24,   -- diner cancels earlier than this: refunded
  policy_text TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE bookings
  ADD COLUMN IF NOT EXISTS deposit_amount NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS deposit_status VARCHAR(20),          -- required | paid | refunded | forfeited | waived
  ADD COLUMN IF NOT EXISTS deposit_intent_id UUID REFERENCES payment_intents(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_group_booking BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS lead_id UUID;

-- ------------------------------------------------------------------ advertising catalogue
CREATE TABLE IF NOT EXISTS ad_products (
  code VARCHAR(40) PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  description TEXT NOT NULL,
  pricing_model VARCHAR(20) NOT NULL CHECK (pricing_model IN ('per_day', 'per_week', 'per_month', 'cpc', 'per_send')),
  price NUMERIC(10,2) NOT NULL,                 -- per unit; for cpc the minimum bid; for per_send the base price
  included_units INTEGER NOT NULL DEFAULT 0,    -- per_send: recipients included in the base price
  extra_unit_price NUMERIC(10,2) NOT NULL DEFAULT 0,  -- per_send: per extra 1000 recipients
  min_quantity INTEGER NOT NULL DEFAULT 1,
  max_concurrent INTEGER,                       -- slots per city at the same time (scarce placements)
  requires_target VARCHAR(20),                  -- city | category | menu_item | keywords
  is_addon BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO ad_products (code, name, description, pricing_model, price, included_units, extra_unit_price, min_quantity, max_concurrent, requires_target, is_addon, sort_order) VALUES
  ('featured_restaurant', 'Featured restaurant', 'Your venue at the top of restaurant listings in your city, with a Featured badge.', 'per_day', 39, 0, 0, 1, 6, 'city', false, 1),
  ('sponsored_search', 'Sponsored search', 'Appear first when diners search for your keywords. You pay only when someone opens your page.', 'cpc', 1.80, 0, 0, 1, NULL, 'keywords', false, 2),
  ('homepage_feature', 'Homepage feature', 'A spot in the featured row on the Itiyum home screen (web and apps).', 'per_week', 249, 0, 0, 1, 8, NULL, false, 3),
  ('featured_dish', 'Featured dish', 'One of your dishes in the Featured dishes row and highlighted on your page.', 'per_week', 79, 0, 0, 1, 12, 'menu_item', false, 4),
  ('sponsored_category', 'Sponsored category', 'Top place when diners browse a cuisine or category.', 'per_week', 389, 0, 0, 1, 2, 'category', false, 5),
  ('geo_targeting', 'Geographic targeting', 'Show a featured placement in one more city of your choice.', 'per_week', 159, 0, 0, 1, NULL, 'city', true, 6),
  ('push_campaign', 'Push notification campaign', 'One message to diners in your city who opted in to offers (up to 1,000 people; extra per 1,000).', 'per_send', 169, 1000, 89, 1, NULL, 'city', false, 7),
  ('email_campaign', 'Email campaign', 'One email to diners in your city who opted in to offers (up to 2,000 people; extra per 1,000).', 'per_send', 129, 2000, 45, 1, NULL, 'city', false, 8),
  ('campaign_management', 'Managed campaigns', 'Itiyum plans, writes and runs your promotions every month.', 'per_month', 459, 0, 0, 1, NULL, NULL, false, 9),
  ('premium_reservations', 'Premium reservations', 'Deposits, group and event bookings and no-show protection, for plans that do not include them.', 'per_month', 229, 0, 0, 1, NULL, NULL, true, 10)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS venue_promotions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  product_code VARCHAR(40) NOT NULL REFERENCES ad_products(code),
  status VARCHAR(20) NOT NULL DEFAULT 'pending_payment'
    CHECK (status IN ('pending_payment', 'scheduled', 'active', 'paused', 'completed', 'cancelled', 'rejected')),
  start_date DATE NOT NULL,
  end_date DATE,                                  -- NULL for per_send (sent once) and open monthly services
  quantity INTEGER NOT NULL DEFAULT 1,            -- days / weeks / months / sends
  target JSONB NOT NULL DEFAULT '{}'::jsonb,      -- { city, category, keywords[], menu_item_id }
  creative JSONB NOT NULL DEFAULT '{}'::jsonb,    -- { headline, body, image_url }
  price_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  credits_applied NUMERIC(12,2) NOT NULL DEFAULT 0,
  payment_mode VARCHAR(10) NOT NULL DEFAULT 'card' CHECK (payment_mode IN ('card', 'invoice', 'credits')),
  payment_intent_id UUID REFERENCES payment_intents(id) ON DELETE SET NULL,
  bid_cpc NUMERIC(10,2),                          -- sponsored search
  budget NUMERIC(12,2),                           -- sponsored search: prepaid
  daily_cap NUMERIC(12,2),
  spent NUMERIC(12,2) NOT NULL DEFAULT 0,
  recipients INTEGER,                             -- campaigns: people reached
  sent_at TIMESTAMPTZ,
  impressions INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  review_note TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_venue_promotions_live ON venue_promotions(product_code, status, start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_venue_promotions_business ON venue_promotions(business_id, created_at DESC);

-- One charged click per visitor per promotion per day (sponsored search)
CREATE TABLE IF NOT EXISTS venue_promotion_clicks (
  promotion_id UUID NOT NULL REFERENCES venue_promotions(id) ON DELETE CASCADE,
  visitor_hash CHAR(64) NOT NULL,
  day DATE NOT NULL DEFAULT CURRENT_DATE,
  charged NUMERIC(10,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (promotion_id, visitor_hash, day)
);

-- Plan advertising credits used per business per month (Pro, Business, Enterprise)
CREATE TABLE IF NOT EXISTS ad_credit_usage (
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  period VARCHAR(7) NOT NULL,
  used NUMERIC(12,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (business_id, period)
);

-- Marketing pushes only to diners who opted in (POPIA); off by default.
ALTER TABLE notification_settings ADD COLUMN IF NOT EXISTS push_marketing BOOLEAN DEFAULT false;

-- ------------------------------------------------------------------ leads
CREATE TABLE IF NOT EXISTS leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('event', 'catering', 'group_booking', 'private_chef')),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  contact_name VARCHAR(160) NOT NULL,
  contact_email VARCHAR(255) NOT NULL,
  contact_phone VARCHAR(40),
  city VARCHAR(120) NOT NULL,
  event_date DATE,
  guests INTEGER,
  budget NUMERIC(12,2),
  cuisine VARCHAR(80),
  details TEXT,
  consent_share BOOLEAN NOT NULL,                 -- agreed to share details with up to 3 matched venues
  status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'matched', 'closed', 'spam')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS lead_matches (
  lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'offered' CHECK (status IN ('offered', 'accepted', 'declined', 'expired')),
  fee NUMERIC(10,2),
  responded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (lead_id, business_id)
);

INSERT INTO finance_settings (key, value, description) VALUES
  ('lead_fee', '35', 'Fee per qualified lead a venue accepts (ZAR)'),
  ('group_booking_size', '10', 'Party size treated as a group booking')
ON CONFLICT (key) DO NOTHING;
