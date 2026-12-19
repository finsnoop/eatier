-- Migration 062: schema drift fixes found while testing the launch hardening.
-- Every step is guarded so it is a no-op wherever the table/column/function is
-- missing or already correct; it can never fail a deployment.

-- 1) businesses.slug is NOT NULL since migration 055, but no INSERT supplies it, so
--    business-owner registration and business creation failed. Fill it automatically.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'businesses' AND column_name = 'slug') THEN
    CREATE OR REPLACE FUNCTION businesses_fill_slug()
    RETURNS TRIGGER AS $fn$
    DECLARE
      base TEXT;
    BEGIN
      IF NEW.slug IS NULL OR NEW.slug = '' THEN
        NEW.id := COALESCE(NEW.id, gen_random_uuid());
        IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'generate_business_slug') THEN
          NEW.slug := generate_business_slug(COALESCE(NEW.business_name, 'business'), NEW.city, NEW.id);
        ELSE
          base := TRIM(BOTH '-' FROM REGEXP_REPLACE(LOWER(COALESCE(NEW.business_name, 'business')), '[^a-z0-9]+', '-', 'g'));
          NEW.slug := SUBSTRING(base FROM 1 FOR 180) || '-' || SUBSTRING(REPLACE(NEW.id::text, '-', '') FROM 1 FOR 8);
        END IF;
        IF NEW.slug IS NULL OR NEW.slug = '' THEN
          NEW.slug := 'business-' || SUBSTRING(REPLACE(NEW.id::text, '-', '') FROM 1 FOR 8);
        END IF;
      END IF;
      RETURN NEW;
    END;
    $fn$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS trg_businesses_fill_slug ON businesses;
    CREATE TRIGGER trg_businesses_fill_slug
      BEFORE INSERT ON businesses
      FOR EACH ROW EXECUTE FUNCTION businesses_fill_slug();
  END IF;
END $$;

-- 2) contact_inquiries: columns used by routes/inquiries.js
DO $$
BEGIN
  IF to_regclass('public.contact_inquiries') IS NOT NULL THEN
    ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS recipient_id UUID REFERENCES users(id) ON DELETE CASCADE;
    ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS inquirer_name VARCHAR(255);
    ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS inquirer_email VARCHAR(255);
    ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS inquirer_phone VARCHAR(50);
    ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS inquiry_type VARCHAR(50) DEFAULT 'general';
    ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS priority VARCHAR(20) DEFAULT 'normal';
    ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS tags TEXT[] DEFAULT '{}';
    ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS reply_message TEXT;
    ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS replied_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS follow_up_required BOOLEAN DEFAULT false;
    ALTER TABLE contact_inquiries ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;
    CREATE INDEX IF NOT EXISTS idx_contact_inquiries_recipient ON contact_inquiries(recipient_id, created_at DESC);

    -- Legacy columns name/email were NOT NULL; the route writes inquirer_name/inquirer_email.
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'contact_inquiries' AND column_name = 'name') THEN
      ALTER TABLE contact_inquiries ALTER COLUMN name DROP NOT NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'contact_inquiries' AND column_name = 'email') THEN
      ALTER TABLE contact_inquiries ALTER COLUMN email DROP NOT NULL;
    END IF;
  END IF;
END $$;

-- 3) notifications.tenant_id: every notifications query filters on it
DO $$
BEGIN
  IF to_regclass('public.notifications') IS NOT NULL THEN
    ALTER TABLE notifications ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
    UPDATE notifications n SET tenant_id = u.tenant_id FROM users u WHERE n.user_id = u.id AND n.tenant_id IS NULL;
    CREATE INDEX IF NOT EXISTS idx_notifications_user_tenant ON notifications(user_id, tenant_id, created_at DESC);
  END IF;
END $$;
