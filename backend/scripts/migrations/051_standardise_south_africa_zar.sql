-- ============================================================================
-- MIGRATION 051: Standardise on South Africa / ZAR
-- ============================================================================
--
-- WHY
-- ---
-- Itiyum is a South African business, but several defaults still assumed Uganda:
--
--   * backend/scripts/migrations/039_add_address_fields.sql created
--       users.delivery_country        DEFAULT 'Uganda'
--       businesses.country            DEFAULT 'Uganda'
--   * backend/scripts/migrations/032_create_geo_targeting_tables.sql seeded a
--       geo-targeting row for Uganda / UGX.
--
-- So an address created without a country silently became "Uganda", and any
-- code path that displayed the default told diners the wrong country.
--
-- The delivery-fee constants in backend/services/distanceCalculator.js were the
-- worst of these: 2000 and 500 were UGX amounts that had been relabelled as ZAR,
-- giving a R2000 base fee plus R500/km. The code constants are fixed separately;
-- this migration fixes the stored defaults and the geo seed.
--
-- Historical migrations are never edited - they may already have run - so the
-- correction is applied forward here.
--
-- IDEMPOTENT: safe to run repeatedly.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Column defaults
-- ----------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_name = 'users' AND column_name = 'delivery_country'
    ) THEN
        ALTER TABLE users ALTER COLUMN delivery_country SET DEFAULT 'South Africa';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_name = 'businesses' AND column_name = 'country'
    ) THEN
        ALTER TABLE businesses ALTER COLUMN country SET DEFAULT 'South Africa';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_name = 'cart' AND column_name = 'country'
    ) THEN
        ALTER TABLE cart ALTER COLUMN country SET DEFAULT 'South Africa';
    END IF;

    -- COMMENT must be guarded too: delivery_country only exists once migration
    -- 039 has run, and this file must also work on a database that never applied it.
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_name = 'users' AND column_name = 'delivery_country'
    ) THEN
        COMMENT ON COLUMN users.delivery_country IS
            'Delivery country. Defaults to South Africa - Itiyum is a South African platform.';
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Geo seed: ensure South Africa / ZAR exists in the `countries` reference table
--    created by migration 032 (tables: regions, countries, cities).
-- ----------------------------------------------------------------------------
DO $$
DECLARE
    v_region_id UUID;
BEGIN
    IF to_regclass('countries') IS NOT NULL THEN
        -- Southern Africa region, if migration 032 defined one.
        SELECT id INTO v_region_id FROM regions WHERE code = 'southern-africa' LIMIT 1;

        INSERT INTO countries (region_id, name, code, currency_code, currency_symbol, currency_name, phone_code)
        VALUES (v_region_id, 'South Africa', 'ZA', 'ZAR', 'R', 'South African Rand', '+27')
        ON CONFLICT (code) DO UPDATE SET
            currency_code = EXCLUDED.currency_code,
            currency_symbol = EXCLUDED.currency_symbol,
            currency_name = EXCLUDED.currency_name,
            phone_code = EXCLUDED.phone_code,
            is_active = true;
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. Normalise existing rows that took the old default and never changed it.
--    Only rows still literally 'Uganda' are touched, so any genuinely Ugandan
--    record that an owner entered deliberately is preserved.
-- ----------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_name = 'users' AND column_name = 'delivery_country') THEN
        UPDATE users
           SET delivery_country = 'South Africa'
         WHERE delivery_country = 'Uganda'
           AND NOT EXISTS (
                 SELECT 1 FROM businesses b
                  WHERE b.owner_id = users.id
                    AND b.country = 'Uganda'
           );
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- DONE
-- ----------------------------------------------------------------------------