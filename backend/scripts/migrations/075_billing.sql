-- Migration 075: merchant billing (deferred fees, monthly invoices, credit control)
-- Management proposal slides 7–9: "Itiyum records fees → merchant pays invoice", with
-- automated billing, recurring card payments, credit limits, reminders and restrictions.

-- Every fee Itiyum earns that is not split at payment time, waiting to be invoiced.
-- Negative amounts are credits (reversals, refunds) that net off on the next invoice.
CREATE TABLE IF NOT EXISTS billable_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key VARCHAR(200) NOT NULL UNIQUE,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind VARCHAR(30) NOT NULL,           -- commission | subscription | booking_fee | seated_guest_fee | lead_fee
                                       -- | delivery_dispatch | advertising | white_label | adjustment
  description TEXT NOT NULL,
  quantity NUMERIC(12,2) NOT NULL DEFAULT 1,
  amount NUMERIC(12,2) NOT NULL,       -- net of VAT; negative = credit
  vat_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  source_type VARCHAR(30),
  source_id UUID,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  invoice_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_billable_uninvoiced ON billable_items(business_id) WHERE invoice_id IS NULL;

CREATE SEQUENCE IF NOT EXISTS merchant_invoice_seq START 1001;

CREATE TABLE IF NOT EXISTS merchant_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number VARCHAR(30) NOT NULL UNIQUE,
  business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  issue_date DATE NOT NULL,
  due_date DATE NOT NULL,
  subtotal NUMERIC(12,2) NOT NULL,
  vat_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  total NUMERIC(12,2) NOT NULL,
  amount_paid NUMERIC(12,2) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'issued'
    CHECK (status IN ('issued', 'partially_paid', 'paid', 'overdue', 'void', 'written_off')),
  vat_enabled BOOLEAN NOT NULL DEFAULT false,
  vat_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  seller JSONB NOT NULL DEFAULT '{}'::jsonb,   -- Itiyum's legal details when issued
  buyer JSONB NOT NULL DEFAULT '{}'::jsonb,    -- the merchant's legal details when issued
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,  -- e.g. commission collected at source (for information)
  auto_charge_attempted_at TIMESTAMPTZ,
  auto_charge_error TEXT,
  reminder_count INTEGER NOT NULL DEFAULT 0,
  last_reminder_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  voided_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (business_id, period_start, period_end)
);
CREATE INDEX IF NOT EXISTS idx_invoices_business ON merchant_invoices(business_id, issue_date DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_open ON merchant_invoices(status, due_date) WHERE status IN ('issued', 'partially_paid', 'overdue');

DO $$ BEGIN
  ALTER TABLE billable_items ADD CONSTRAINT billable_items_invoice_fk FOREIGN KEY (invoice_id) REFERENCES merchant_invoices(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS invoice_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES merchant_invoices(id) ON DELETE CASCADE,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  method VARCHAR(20) NOT NULL,          -- card | saved_card | eft | adjustment
  reference VARCHAR(120),
  payment_intent_id UUID REFERENCES payment_intents(id) ON DELETE SET NULL,
  recorded_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (invoice_id, reference)
);

-- Restrictions applied by credit control are lifted automatically once paid;
-- manual ones (admin) stay until an admin lifts them.
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS orders_restricted_by VARCHAR(20);

-- One row per invoicing run (a period is invoiced once, whichever API instance runs it)
CREATE TABLE IF NOT EXISTS billing_runs (
  period VARCHAR(7) PRIMARY KEY,        -- YYYY-MM invoiced
  ran_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  summary JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- Month in which a merchant was last warned about nearing its credit limit (once a month)
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS credit_warned_period VARCHAR(7);
