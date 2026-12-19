-- Migration 070: back every advertised plan feature with real data structures.
-- Idempotent and guarded: safe on databases where some of these already exist.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ------------------------------------------------------------------ subscription lifecycle
ALTER TABLE user_subscriptions ADD COLUMN IF NOT EXISTS pending_plan_id UUID REFERENCES subscription_plans(id) ON DELETE SET NULL;
ALTER TABLE user_subscriptions ADD COLUMN IF NOT EXISTS pending_billing_cycle VARCHAR(20);
ALTER TABLE user_subscriptions ADD COLUMN IF NOT EXISTS pending_change_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE user_subscriptions ADD COLUMN IF NOT EXISTS renewal_reminder_sent_at TIMESTAMP WITH TIME ZONE;

CREATE TABLE IF NOT EXISTS subscription_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    event VARCHAR(40) NOT NULL,
    from_plan_id UUID,
    to_plan_id UUID,
    actor_id UUID,
    details JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_subscription_events_user ON subscription_events(user_id, created_at DESC);

-- Plans that advertise multi-location but allow only one location
UPDATE subscription_plans
SET max_locations = CASE WHEN COALESCE((features->>'apiAccess')::boolean, false) THEN -1 ELSE 3 END
WHERE COALESCE((features->>'multiLocation')::boolean, false) = true
  AND COALESCE(max_locations, 1) BETWEEN 0 AND 1;

-- ------------------------------------------------------------------ API keys (hashed)
CREATE TABLE IF NOT EXISTS api_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS key_prefix VARCHAR(20);
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS key_hash VARCHAR(64);
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMP WITH TIME ZONE;
DO $$
BEGIN
  -- Older installs stored keys in plain text: hash them and drop the clear value
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'api_keys' AND column_name = 'api_key') THEN
    UPDATE api_keys SET key_hash = encode(digest(api_key, 'sha256'), 'hex'), key_prefix = LEFT(api_key, 12)
     WHERE api_key IS NOT NULL AND key_hash IS NULL;
    ALTER TABLE api_keys DROP COLUMN api_key;
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys(key_hash);

-- ------------------------------------------------------------------ webhooks + delivery log
CREATE TABLE IF NOT EXISTS webhooks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    events JSONB NOT NULL DEFAULT '[]',
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS secret VARCHAR(80);
ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS last_delivery_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS consecutive_failures INTEGER DEFAULT 0;
UPDATE webhooks SET secret = 'whsec_' || encode(gen_random_bytes(24), 'hex') WHERE secret IS NULL;

CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    webhook_id UUID NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    event VARCHAR(60) NOT NULL,
    attempt SMALLINT NOT NULL DEFAULT 1,
    status_code INTEGER,
    success BOOLEAN NOT NULL DEFAULT false,
    error TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_hook ON webhook_deliveries(webhook_id, created_at DESC);

-- ------------------------------------------------------------------ loyalty programme
CREATE TABLE IF NOT EXISTS loyalty_programs (
    business_id UUID PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
    is_active BOOLEAN NOT NULL DEFAULT true,
    visits_required INTEGER NOT NULL DEFAULT 10 CHECK (visits_required BETWEEN 2 AND 50),
    reward_description VARCHAR(200) NOT NULL DEFAULT 'A free main course',
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS loyalty_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    visits INTEGER NOT NULL DEFAULT 0,
    rewards_available INTEGER NOT NULL DEFAULT 0,
    rewards_redeemed INTEGER NOT NULL DEFAULT 0,
    last_visit_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (business_id, user_id)
);
CREATE TABLE IF NOT EXISTS loyalty_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind VARCHAR(20) NOT NULL,           -- visit | reward | redeem
    source_type VARCHAR(20),             -- booking | order | manual
    source_id UUID,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
-- one stamp per completed booking/order
CREATE UNIQUE INDEX IF NOT EXISTS idx_loyalty_events_source ON loyalty_events(source_type, source_id, kind) WHERE source_id IS NOT NULL;

-- ------------------------------------------------------------------ email marketing (POPIA: opt-in + unsubscribe)
CREATE TABLE IF NOT EXISTS marketing_consents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    email VARCHAR(254) NOT NULL,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    name VARCHAR(200),
    source VARCHAR(30),
    consented_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    unsubscribed_at TIMESTAMP WITH TIME ZONE,
    unsubscribe_token VARCHAR(64) NOT NULL DEFAULT encode(gen_random_bytes(24), 'hex'),
    UNIQUE (business_id, email)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_marketing_consents_token ON marketing_consents(unsubscribe_token);

CREATE TABLE IF NOT EXISTS email_campaigns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    subject VARCHAR(200) NOT NULL,
    body TEXT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'draft',   -- draft | sending | sent | failed
    recipients INTEGER DEFAULT 0,
    sent_count INTEGER DEFAULT 0,
    failed_count INTEGER DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    sent_at TIMESTAMP WITH TIME ZONE
);
CREATE INDEX IF NOT EXISTS idx_email_campaigns_business ON email_campaigns(business_id, created_at DESC);

-- ------------------------------------------------------------------ support tickets
CREATE TABLE IF NOT EXISTS support_tickets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    business_id UUID REFERENCES businesses(id) ON DELETE SET NULL,
    subject VARCHAR(200) NOT NULL,
    message TEXT NOT NULL,
    category VARCHAR(40) DEFAULT 'general',
    priority VARCHAR(20) NOT NULL DEFAULT 'standard',  -- standard | priority
    plan_name VARCHAR(100),
    status VARCHAR(20) NOT NULL DEFAULT 'open',        -- open | in_progress | resolved | closed
    admin_response TEXT,
    responded_at TIMESTAMP WITH TIME ZONE,
    due_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_support_tickets_queue ON support_tickets(status, priority, created_at);
CREATE INDEX IF NOT EXISTS idx_support_tickets_user ON support_tickets(user_id, created_at DESC);

-- ------------------------------------------------------------------ branding + social links
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS social_links JSONB DEFAULT '{}';
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS brand_color VARCHAR(9);
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS brand_logo_url TEXT;
CREATE INDEX IF NOT EXISTS idx_businesses_owner ON businesses(owner_id, created_at);
