-- Migration 074: payment orchestration, merchant settlement and the financial ledger
--
-- Customer money for restaurant orders never passes through Itiyum: each restaurant
-- connects its own gateway account (Paystack subaccount with automatic commission
-- split, or its own Zapper merchant account), or takes cash. Itiyum's fees that are
-- not split at source are accrued in a double-entry ledger and invoiced (075).

-- ------------------------------------------------------------------ merchant settlement
-- settlement_strategy (management proposal, slide 21):
--   AUTO                         split at source where the gateway can, else accrue and invoice
--   GATEWAY_SPLIT                always split at source (Paystack); unsupported gateways are not offered
--   DEFERRED_COMMISSION          never split; commission accrued and invoiced
--   MERCHANT_DIRECT              same money flow as DEFERRED_COMMISSION (funds settle to the merchant)
--   SUBSCRIPTION_ONLY            no transaction commission; recurring platform fee only
--   APPROVED_MANAGED_SETTLEMENT  reserved: needs regulatory and provider approval; never used automatically
ALTER TABLE businesses
  ADD COLUMN IF NOT EXISTS settlement_strategy VARCHAR(40) NOT NULL DEFAULT 'AUTO',
  ADD COLUMN IF NOT EXISTS orders_restricted_reason TEXT,
  ADD COLUMN IF NOT EXISTS orders_restricted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS credit_limit NUMERIC(12,2);
DO $$ BEGIN
  ALTER TABLE businesses ADD CONSTRAINT businesses_settlement_strategy_check CHECK (settlement_strategy IN
    ('AUTO','GATEWAY_SPLIT','DEFERRED_COMMISSION','MERCHANT_DIRECT','SUBSCRIPTION_ONLY','APPROVED_MANAGED_SETTLEMENT'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS merchant_payment_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  provider VARCHAR(20) NOT NULL CHECK (provider IN ('paystack', 'zapper')),
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'rejected', 'disabled')),
  -- Paystack: the subaccount that receives the restaurant's share
  subaccount_code VARCHAR(64),
  bank_code VARCHAR(20),
  bank_name VARCHAR(120),
  account_last4 VARCHAR(4),
  account_name VARCHAR(160),
  account_type VARCHAR(20),
  verification JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Zapper: the restaurant's own merchant credentials (encrypted with secretBox)
  credentials_encrypted TEXT,
  external_merchant_id VARCHAR(80),
  status_reason TEXT,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (business_id, provider)
);

-- Merchant onboarding / KYC (FICA where applicable)
CREATE TABLE IF NOT EXISTS merchant_verifications (
  business_id UUID PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  legal_name VARCHAR(200),
  trading_name VARCHAR(200),
  entity_type VARCHAR(40),                 -- sole_proprietor | company | partnership | npo | other
  registration_number VARCHAR(60),         -- CIPC number (companies)
  vat_number VARCHAR(30),
  owner_id_number_last4 VARCHAR(4),        -- only the last 4 digits are kept
  contact_phone VARCHAR(40),
  physical_address TEXT,
  documents JSONB NOT NULL DEFAULT '[]'::jsonb,  -- [{type, url, uploaded_at}]
  terms_version VARCHAR(20),
  terms_accepted_at TIMESTAMPTZ,
  terms_accepted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'not_started'
    CHECK (status IN ('not_started', 'submitted', 'verified', 'rejected')),
  risk_level VARCHAR(10) NOT NULL DEFAULT 'normal' CHECK (risk_level IN ('low', 'normal', 'high')),
  notes TEXT,
  reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------ payments
CREATE TABLE IF NOT EXISTS payment_intents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference VARCHAR(80) NOT NULL UNIQUE,      -- immutable; sent to the gateway
  purpose VARCHAR(30) NOT NULL CHECK (purpose IN ('order', 'booking_deposit', 'invoice', 'ad_purchase', 'subscription', 'card_setup')),
  purpose_id UUID,
  business_id UUID REFERENCES businesses(id) ON DELETE SET NULL,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  customer_email VARCHAR(255),
  provider VARCHAR(20) NOT NULL,
  merchant_account_id UUID REFERENCES merchant_payment_accounts(id) ON DELETE SET NULL,
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'ZAR',
  platform_fee NUMERIC(12,2) NOT NULL DEFAULT 0,   -- Itiyum's share split at source (0 when deferred)
  settlement_mode VARCHAR(20) NOT NULL DEFAULT 'platform'
    CHECK (settlement_mode IN ('split', 'merchant_direct', 'platform')),
  status VARCHAR(24) NOT NULL DEFAULT 'initiated'
    CHECK (status IN ('initiated', 'pending', 'succeeded', 'failed', 'cancelled', 'refunded', 'partially_refunded')),
  amount_refunded NUMERIC(12,2) NOT NULL DEFAULT 0,
  gateway_fee NUMERIC(12,2),
  provider_reference VARCHAR(120),
  checkout_url TEXT,
  authorization_code_encrypted TEXT,               -- reusable card authorization (card_setup / invoices)
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payment_intents_purpose ON payment_intents(purpose, purpose_id);
CREATE INDEX IF NOT EXISTS idx_payment_intents_business ON payment_intents(business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_intents_status ON payment_intents(status, created_at);

-- Every verified gateway event, once (idempotency and audit trail)
CREATE TABLE IF NOT EXISTS payment_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider VARCHAR(20) NOT NULL,
  event_key VARCHAR(200) NOT NULL,              -- provider event id, or type:reference:status
  event_type VARCHAR(60) NOT NULL,
  reference VARCHAR(120),
  payload JSONB NOT NULL,
  outcome VARCHAR(20) NOT NULL DEFAULT 'received',  -- received | applied | ignored | error
  error TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, event_key)
);

CREATE TABLE IF NOT EXISTS payment_refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_intent_id UUID NOT NULL REFERENCES payment_intents(id) ON DELETE CASCADE,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  reason TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processed', 'failed', 'manual')),
  provider_refund_id VARCHAR(120),
  requested_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Saved card mandates for monthly invoices (Paystack reusable authorizations)
CREATE TABLE IF NOT EXISTS merchant_billing_cards (
  business_id UUID PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  provider VARCHAR(20) NOT NULL DEFAULT 'paystack',
  authorization_encrypted TEXT NOT NULL,
  email VARCHAR(255) NOT NULL,
  brand VARCHAR(30),
  last4 VARCHAR(4),
  exp_month VARCHAR(2),
  exp_year VARCHAR(4),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------ orders
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS payment_provider VARCHAR(20),
  ADD COLUMN IF NOT EXISTS payment_intent_id UUID REFERENCES payment_intents(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS commission_rate NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS commission_base NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS commission_amount NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS commission_mode VARCHAR(20),          -- split | deferred | none
  ADD COLUMN IF NOT EXISTS commission_status VARCHAR(20);        -- pending | collected | accrued | reversed | waived

-- ------------------------------------------------------------------ double-entry ledger
CREATE TABLE IF NOT EXISTS ledger_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(120) NOT NULL UNIQUE,     -- e.g. receivable:<business_id>, revenue:commission
  name VARCHAR(160) NOT NULL,
  type VARCHAR(12) NOT NULL CHECK (type IN ('asset', 'liability', 'revenue', 'expense', 'equity')),
  business_id UUID REFERENCES businesses(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key VARCHAR(200) NOT NULL UNIQUE,
  kind VARCHAR(40) NOT NULL,
  description TEXT NOT NULL,
  business_id UUID REFERENCES businesses(id) ON DELETE SET NULL,
  source_type VARCHAR(30),
  source_id UUID,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_tx_business ON ledger_transactions(business_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_ledger_tx_source ON ledger_transactions(source_type, source_id);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id BIGSERIAL PRIMARY KEY,
  transaction_id UUID NOT NULL REFERENCES ledger_transactions(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES ledger_accounts(id),
  debit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  CHECK ((debit = 0) <> (credit = 0))
);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_account ON ledger_entries(account_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_tx ON ledger_entries(transaction_id);

-- Every ledger transaction must balance (checked at commit).
CREATE OR REPLACE FUNCTION itiyum_ledger_balanced() RETURNS trigger AS $$
DECLARE d NUMERIC; c NUMERIC;
BEGIN
  SELECT COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0) INTO d, c
  FROM ledger_entries WHERE transaction_id = NEW.transaction_id;
  IF d <> c THEN
    RAISE EXCEPTION 'Ledger transaction % does not balance (debits %, credits %)', NEW.transaction_id, d, c;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_ledger_balanced ON ledger_entries;
CREATE CONSTRAINT TRIGGER trg_ledger_balanced
  AFTER INSERT OR UPDATE ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION itiyum_ledger_balanced();

-- Ledger entries are append-only: corrections are reversing transactions.
CREATE OR REPLACE FUNCTION itiyum_ledger_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Ledger entries cannot be changed or deleted; post a reversing transaction';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_ledger_immutable ON ledger_entries;
CREATE TRIGGER trg_ledger_immutable BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION itiyum_ledger_immutable();

-- ------------------------------------------------------------------ finance settings
CREATE TABLE IF NOT EXISTS finance_settings (
  key VARCHAR(60) PRIMARY KEY,
  value TEXT NOT NULL,
  description TEXT,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO finance_settings (key, value, description) VALUES
  ('vat_enabled', 'false', 'Add VAT to Itiyum invoices (switch on once VAT registered)'),
  ('vat_rate', '15', 'VAT rate in percent'),
  ('vat_number', '', 'Itiyum VAT registration number'),
  ('legal_name', 'Itiyum', 'Legal name on invoices'),
  ('legal_address', '', 'Registered address on invoices'),
  ('invoice_day', '1', 'Day of the month invoices are issued'),
  ('payment_terms_days', '7', 'Days to pay an invoice'),
  ('overdue_restrict_days', '30', 'Days overdue before new online orders are restricted'),
  ('default_credit_limit', '5000', 'Largest unpaid balance (ZAR) before new online orders are restricted')
ON CONFLICT (key) DO NOTHING;
