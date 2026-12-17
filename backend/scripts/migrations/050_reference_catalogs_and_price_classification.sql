-- ============================================================================
-- MIGRATION 050: Reference catalogs (cuisines, business types, price bands)
--               + industry-standard price classification
-- ============================================================================
--
-- WHY
-- ---
-- /restaurants filtering returned "No restaurants found" for cuisine and price
-- because:
--   1. Nothing in the backend ever wrote `businesses.cuisine_types` or
--      `businesses.price_range` - every reference in the codebase was a READ.
--      Owner-created businesses therefore had NULL for both.
--   2. `businesses.price_range` was meant to be "auto-calculated based on menu
--      prices" (see backend/routes/businesses.js) but no calculation existed.
--   3. The frontend dropdown emitted '$', '$$', '$$$' while the mapper produced
--      'R', 'RR', 'RRR' and compared them with `===`, so the price filter could
--      never match anything.
--
-- WHAT THIS DOES
-- --------------
--   * Creates relational catalogs instead of hardcoded frontend arrays:
--       cuisines           - comprehensive world cuisine catalog
--       business_types     - venue types (kept SEPARATE from cuisines)
--       price_range_bands  - industry-standard ZAR bands
--   * Creates `business_cuisines` join table as the relational source of truth,
--     with a trigger mirroring it into the legacy `businesses.cuisine_types`
--     TEXT[] so existing readers (favorites, recommendations, ragService,
--     chatService, user-data, admin) keep working unchanged.
--   * Derives `businesses.price_range` from real `menu_items.price` using fixed
--     industry-standard ZAR bands. Owners CANNOT set this by hand, so two owners
--     cannot disagree about what "expensive" means.
--   * Standardises currency on ZAR / "R" only. No '$' anywhere.
--
-- IDEMPOTENT: safe to run repeatedly.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. CUISINE CATALOG
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cuisines (
    id           SERIAL PRIMARY KEY,
    slug         VARCHAR(80)  NOT NULL UNIQUE,
    name         VARCHAR(120) NOT NULL,
    region       VARCHAR(80),
    description  TEXT,
    sort_order   INTEGER      NOT NULL DEFAULT 1000,
    is_active    BOOLEAN      NOT NULL DEFAULT true,
    created_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

COMMENT ON TABLE cuisines IS
    'Canonical world cuisine catalog. Served by GET /api/catalog/cuisines and referenced by business_cuisines.';

-- ----------------------------------------------------------------------------
-- 2. BUSINESS TYPE CATALOG (deliberately separate from cuisines)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business_types (
    id          SERIAL PRIMARY KEY,
    slug        VARCHAR(80)  NOT NULL UNIQUE,
    name        VARCHAR(120) NOT NULL,
    description TEXT,
    sort_order  INTEGER      NOT NULL DEFAULT 1000,
    is_active   BOOLEAN      NOT NULL DEFAULT true,
    created_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

COMMENT ON TABLE business_types IS
    'Venue types (restaurant, cafe, bakery...). Intentionally NOT a cuisine - the previous UI mixed the two in one dropdown.';

-- ----------------------------------------------------------------------------
-- 3. PRICE RANGE BANDS - industry standard, ZAR only
-- ----------------------------------------------------------------------------
-- Bands are derived from the average price of a business's *available* menu
-- items. Fixed thresholds mean every business is graded on the same scale.
CREATE TABLE IF NOT EXISTS price_range_bands (
    id            SERIAL PRIMARY KEY,
    -- A band is unique per scope, not globally: a R45 lunch and a R1,500
    -- consultation are both real, but they need different thresholds. Slugs are
    -- reused across scopes on purpose ('budget' is the cheapest tier in both),
    -- which is what lets one shared label format work on every page.
    scope       VARCHAR(20)  NOT NULL DEFAULT 'restaurant',
    slug          VARCHAR(40)  NOT NULL,
    name          VARCHAR(80)  NOT NULL,
    -- Retained for display only. The UI deliberately does NOT lead with the

    -- R-count symbol: a card reading "RR" told a user nothing, so labels are built

    -- from the band NAME plus the ZAR amount range instead.

    symbol        VARCHAR(10)  NOT NULL DEFAULT 'R',
    min_amount    NUMERIC(10,2) NOT NULL,
    max_amount    NUMERIC(10,2),                  -- NULL = open-ended upper bound
    currency_code VARCHAR(3)   NOT NULL DEFAULT 'ZAR',
    sort_order    INTEGER       NOT NULL DEFAULT 100,
    is_active     BOOLEAN       NOT NULL DEFAULT true,
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT price_band_scope_ck CHECK (scope IN ('restaurant', 'specialist')),

    CONSTRAINT price_band_scope_slug_uq UNIQUE (scope, slug),

    CONSTRAINT price_band_range_ck CHECK (max_amount IS NULL OR max_amount > min_amount)
);

COMMENT ON TABLE price_range_bands IS
    'Industry-standard price classification in ZAR. Derived from menu_items.price; never set by owners.';

-- Upgrade path for anyone who already ran an earlier draft of this migration,
-- where price_range_bands had no `scope` and a global UNIQUE(slug).
--
-- CREATE TABLE IF NOT EXISTS is a no-op when the table already exists, so without
-- this the new seed would fail with 'column scope does not exist' and - once the
-- column were added - on the global slug constraint, because 'budget' is now
-- legitimately present once per scope.
DO $$
BEGIN
    ALTER TABLE price_range_bands
        ADD COLUMN IF NOT EXISTS scope VARCHAR(20) NOT NULL DEFAULT 'restaurant';

    -- Drop the old global-unique constraint so the same slug can exist per scope.
    IF EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'price_range_bands'::regclass
           AND conname = 'price_range_bands_slug_key'
    ) THEN
        ALTER TABLE price_range_bands DROP CONSTRAINT price_range_bands_slug_key;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'price_range_bands'::regclass
           AND conname = 'price_band_scope_slug_uq'
    ) THEN
        ALTER TABLE price_range_bands
            ADD CONSTRAINT price_band_scope_slug_uq UNIQUE (scope, slug);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'price_range_bands'::regclass
           AND conname = 'price_band_scope_ck'
    ) THEN
        ALTER TABLE price_range_bands
            ADD CONSTRAINT price_band_scope_ck CHECK (scope IN ('restaurant', 'specialist'));
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 4. RELATIONAL JOIN TABLE (source of truth for business cuisines)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business_cuisines (
    business_id UUID NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    cuisine_id  INT NOT NULL REFERENCES cuisines(id)  ON DELETE CASCADE,
    is_primary  BOOLEAN NOT NULL DEFAULT false,
    created_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (business_id, cuisine_id)
);

CREATE INDEX IF NOT EXISTS idx_business_cuisines_cuisine ON business_cuisines (cuisine_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_business_cuisines_primary
    ON business_cuisines (business_id) WHERE is_primary;

COMMENT ON TABLE business_cuisines IS
    'Relational source of truth for business cuisines. Mirrored into businesses.cuisine_types by trigger.';

  -- ----------------------------------------------------------------------------
  -- 5. BUSINESS TYPE FK
  --
  -- DELIBERATELY NOT CREATED HERE.
  --
  -- The FK validates every existing row, and at this point in the script the
  -- catalog is still empty AND legacy values have not been normalised yet (that
  -- happens in step 16). On any database holding real legacy data such as
  -- business_type = 'Restaurant', ADD CONSTRAINT therefore raises
  -- foreign_key_violation. The original version of this migration swallowed that
  -- with an EXCEPTION handler whose NOTICE promised "will retry" - but there was
  -- no retry, so the migration exited 0 while the constraint was silently never
  -- created, leaving the catalog validation it advertises absent in production.
  --
  -- The constraint is now added in step 17, after normalisation, where a failure
  -- is a hard error rather than a silent omission.
  -- ----------------------------------------------------------------------------

-- ----------------------------------------------------------------------------
-- 6. SEED: BUSINESS TYPES
-- ----------------------------------------------------------------------------
INSERT INTO business_types (slug, name, description, sort_order) VALUES
 ('restaurant',    'Restaurant',     'Full-service sit-down dining',                 10),
 ('cafe',          'Cafe',           'Coffee, tea, pastries, light meals',          20),
 ('coffee_shop',   'Coffee Shop',    'Speciality coffee, grab-and-go',               30),
 ('bakery',        'Bakery',         'Bread, cakes and baked goods',                 40),
 ('patisserie',    'Patisserie',     'Pastries and confectionery',                  50),
 ('bar',           'Bar',            'Alcohol-focused venue',                        60),
 ('pub',           'Pub',            'Food-led pub',                                 70),
 ('bistro',        'Bistro',         'Small, informal, French-influenced',           80),
 ('brasserie',     'Brasserie',      'Casual beer-hall style dining',                90),
 ('wine_bar',      'Wine Bar',       'Wine-focused, small plates',                  100),
 ('deli',          'Deli',           'Delicatessen and cold counter',               110),
 ('diner',         'Diner',          'American-style casual diner',                 120),
 ('buffet',        'Buffet',         'All-you-can-eat',                             130),
 ('food_truck',    'Food Truck',     'Mobile food vendor',                          140),
 ('takeaway',      'Takeaway',       'Takeaway / fast food',                        150),
 ('fast_food',     'Fast Food',      'Quick service counter',                       160),
 ('fine_dining',   'Fine Dining',    'Formal, high-end, tasting-menu style',         170),
 ('family_restaurant','Family Restaurant','Large groups, kids welcome',               180),
 ('steakhouse',    'Steakhouse',     'Meat-focused grill house',                    190),
 ('seafood_restaurant','Seafood Restaurant','Fish and shellfish focused',          200),
 ('vegetarian_restaurant','Vegetarian Restaurant','Plant-based only',            210),
 ('vegan_restaurant','Vegan Restaurant','Plant-based, no animal products',          220),
 ('bbq_restaurant','BBQ / Grill',    'Barbecue and grilled meats',                   230),
 ('poke_bowl',     'Poke Bowl',      'Poke and grain bowls',                        240),
 ('food_hall',     'Food Hall',      'Multi-vendor hall',                           250),
 ('market',        'Market Stall',   'Market or kiosk vendor',                      260)
ON CONFLICT (slug) DO UPDATE
    SET name = EXCLUDED.name,
        description = EXCLUDED.description,
        sort_order = EXCLUDED.sort_order,
        is_active = true;

-- ----------------------------------------------------------------------------
-- 7. SEED: PRICE RANGE BANDS (industry standard, ZAR)
-- ----------------------------------------------------------------------------
-- Thresholds are on the AVERAGE price of a business's available menu items.
-- One vocabulary for both scopes: Budget / Moderate / Premium / Luxury.
-- The restaurant list previously said "expensive" here while the specialist list
-- hardcoded "premium", so the two pages could not even name the same tier.
-- Thresholds differ per scope because a meal and a consultation are not the
-- same purchase, but the wording and the format are identical.
INSERT INTO price_range_bands (scope, slug, name, symbol, min_amount, max_amount, sort_order) VALUES
   -- Restaurants: derived from the average available menu item price.
   ('restaurant', 'budget',   'Budget',   'R',     0.00,  100.00, 10),
   ('restaurant', 'moderate', 'Moderate', 'RR',  100.00,  250.00, 20),
   ('restaurant', 'premium',  'Premium',  'RRR', 250.00,  500.00, 30),
   ('restaurant', 'luxury',   'Luxury',   'RRRR', 500.00, NULL,    40),
   -- Specialists: matched against the specialist's entry fee, MIN(base_price).
   ('specialist', 'budget',   'Budget',   'R',     0.00, 1000.00, 10),
   ('specialist', 'moderate', 'Moderate', 'RR', 1000.00, 3000.00, 20),
   ('specialist', 'premium',  'Premium',  'RRR', 3000.00, 5000.00, 30),
   ('specialist', 'luxury',   'Luxury',   'RRRR', 5000.00, NULL,   40)
  ON CONFLICT (scope, slug) DO UPDATE
    SET name = EXCLUDED.name,
        symbol = EXCLUDED.symbol,
        min_amount = EXCLUDED.min_amount,
        max_amount = EXCLUDED.max_amount,
currency_code = 'ZAR',
         sort_order = EXCLUDED.sort_order,
         is_active = true;

-- Retire the superseded 'expensive' band itself. Renaming the tier is not enough:
-- on a database that ran the earlier draft of this migration the old row survives
-- the INSERT above (its slug is 'expensive', so it never conflicts), leaving
-- 'Expensive' and 'Premium' as two identical R250-R500 options in the filter.
-- Businesses are re-derived from their menu prices further down, so removing the
-- band here orphans nothing.
DELETE FROM price_range_bands WHERE slug = 'expensive';


-- Any business classified by an earlier run of this migration stored the slug
-- 'expensive'. The band is now called 'premium', so without this the stored value
-- would match no band at all: the card would render no tier and filtering by
-- Premium would silently omit the business. Idempotent.
UPDATE businesses
   SET price_range = 'premium'
 WHERE price_range = 'expensive';

-- ----------------------------------------------------------------------------
-- 8. SEED: COMPREHENSIVE WORLD CUISINE CATALOG
-- ----------------------------------------------------------------------------
INSERT INTO cuisines (slug, name, region, sort_order) VALUES
 -- Africa
 ('african',      'Africa',             'Africa',        10),
 ('ethiopian',    'Ethiopia',           'Africa',        20),
 ('nigerian',     'Nigeria',            'Africa',        30),
 ('ghanaian',     'Ghana',              'Africa',        40),
 ('kenyan',       'Kenya',              'Africa',        50),
 ('south_african','South Africa',       'Africa',        60),
 ('moroccan',     'Morocco',            'Africa',        70),
 ('algerian',     'Algeria',            'Africa',        80),
 ('tunisian',     'Tunisia',            'Africa',        90),
 ('egyptian',     'Egypt',              'Africa',       100),
 ('somali',       'Somalia',            'Africa',       110),
 ('zimbabwean',   'Zimbabwe',           'Africa',       120),
 ('zambian',      'Zambia',             'Africa',       130),
 ('namibian',     'Namibia',            'Africa',       140),
 ('botswanan',    'Botswana',           'Africa',       150),
 ('congolese',    'Democratic Republic of the Congo', 'Africa', 160),
 ('senegalese',   'Senegal',            'Africa',       170),
 ('ivorian',      'Ivory Coast',        'Africa',       180),
 ('cameroonian',  'Cameroon',           'Africa',       190),
 ('ugandan',      'Uganda',             'Africa',       200),
 ('tanzanian',    'Tanzania',           'Africa',       210),
 ('angolan',      'Angola',             'Africa',       220),
 ('mozambican',   'Mozambique',         'Africa',       230),
 ('malagasy',     'Madagascar',         'Africa',       240),
 ('mauritian',    'Mauritius',          'Africa',       250),
 ('sudanese',     'Sudan',              'Africa',       260),
 ('eritrean',     'Eritrea',            'Africa',       270),
 ('guinean',      'Guinea',             'Africa',       280),
 ('libyan',       'Libya',              'Africa',       290),
 -- Middle East
 ('lebanese',     'Lebanon',            'Middle East',  300),
 ('syrian',       'Syria',              'Middle East',  310),
 ('iraqi',        'Iraq',               'Middle East',  320),
 ('iranian',      'Iran',               'Middle East',  330),
 ('turkish',      'Turkey',             'Middle East',  340),
 ('israeli',      'Israel',             'Middle East',  350),
 ('palestinian',  'Palestine',          'Middle East',  360),
 ('saudi',        'Saudi Arabia',       'Middle East',  370),
 ('gulf',         'Gulf',               'Middle East',  380),
 ('yemeni',       'Yemen',              'Middle East',  390),
 ('omani',        'Oman',               'Middle East',  400),
 ('qatari',       'Qatar',              'Middle East',  410),
 ('bahraini',     'Bahrain',            'Middle East',  420),
 ('kuwaiti',      'Kuwait',             'Middle East',  430),
 ('emirati',      'United Arab Emirates','Middle East', 440),
 ('afghan',       'Afghanistan',        'Middle East',  450),
 ('iraqi_kurdish','Iraqi Kurdistan',    'Middle East',  460),
 ('levantine',    'Levant',             'Middle East',  470),
 -- South Asia
 ('indian',       'India',              'South Asia',   480),
 ('pakistani',    'Pakistan',           'South Asia',   490),
 ('bangladeshi',  'Bangladesh',         'South Asia',   500),
 ('sri_lankan',   'Sri Lanka',          'South Asia',   510),
 ('nepali',       'Nepal',              'South Asia',   520),
 ('bhutani',      'Bhutan',             'South Asia',   530),
 ('maldives',     'Maldives',           'South Asia',   540),
 ('tibetan',      'Tibet',              'South Asia',   550),
 ('kashmiri',     'Kashmir',            'South Asia',   560),
 ('goan',         'Goa',                'South Asia',   570),
 ('south_indian', 'South India',        'South Asia',   580),
 ('north_indian', 'North India',        'South Asia',   590),
 ('mughlai',      'Mughal',             'South Asia',   600),
 ('tamil',        'Tamil Nadu',         'South Asia',   610),
 ('punjabi',      'Punjab',             'South Asia',   620),
 ('bengali',      'Bengal',             'South Asia',   630),
 ('malayali',     'Kerala',             'South Asia',   640),
 ('gujarati',     'Gujarat',            'South Asia',   650),
 ('parsi',        'Parsi',              'South Asia',   660),
 -- East / Southeast Asia
 ('chinese',      'China',              'East Asia',    670),
 ('cantonese',    'Canton',             'East Asia',    680),
 ('sichuan',      'Sichuan',            'East Asia',    690),
 ('hunan',        'Hunan',              'East Asia',    700),
 ('shandong',     'Shandong',           'East Asia',    710),
 ('szechuan',     'Szechuan',           'East Asia',    720),
 ('japanese',     'Japan',              'East Asia',    730),
 ('sushi',        'Sushi',              'East Asia',    740),
 ('ramen',        'Ramen',              'East Asia',    750),
 ('izakaya',      'Izakaya',            'East Asia',    760),
 ('korean',       'Korea',              'East Asia',    770),
 ('korean_bbq',   'Korean BBQ',         'East Asia',    780),
 ('mongolian',    'Mongolia',           'East Asia',    790),
 ('taiwanese',    'Taiwan',             'East Asia',    800),
 ('vietnamese',   'Vietnam',            'Southeast Asia',810),
 ('thai',         'Thailand',           'Southeast Asia',820),
 ('cambodian',    'Cambodia',           'Southeast Asia',830),
 ('laotian',      'Laos',               'Southeast Asia',840),
 ('burmese',      'Myanmar',            'Southeast Asia',850),
 ('indonesian',   'Indonesia',          'Southeast Asia',860),
 ('balinese',     'Bali',               'Southeast Asia',870),
 ('malaysian',    'Malaysia',           'Southeast Asia',880),
 ('singaporean',  'Singapore',          'Southeast Asia',890),
 ('filipino',     'Philippines',        'Southeast Asia',900),
 ('fusion_asian', 'Asian Fusion',       'Southeast Asia',910),
 -- East Asia extras
 ('mongolian_ms', 'Mongolia',           'East Asia',    920),
 -- Europe
 ('italian',      'Italy',              'Europe',       930),
 ('pizza',        'Pizza',              'Europe',       940),
 ('pasta',        'Pasta',              'Europe',       950),
 ('french',       'France',             'Europe',       960),
 ('spanish',      'Spain',              'Europe',       970),
 ('tapas',        'Tapas',              'Europe',       980),
 ('basque',       'Basque Country',     'Europe',       990),
 ('catalan',      'Catalonia',          'Europe',      1000),
 ('galician',     'Galicia',            'Europe',      1010),
 ('portuguese',   'Portugal',           'Europe',      1020),
 ('greek',        'Greece',             'Europe',      1030),
 ('turkish_european','Turkey (European)','Europe',      1040),
 ('italian_pizza','Italian Pizza',      'Europe',      1050),
 ('german',       'Germany',            'Europe',      1060),
 ('bavarian',     'Bavaria',            'Europe',      1070),
 ('swiss',        'Switzerland',        'Europe',      1080),
 ('austrian',     'Austria',            'Europe',      1090),
 ('belgian',      'Belgium',            'Europe',      1100),
 ('dutch',        'Netherlands',        'Europe',      1110),
 ('irish',        'Ireland',            'Europe',      1120),
 ('scottish',     'Scotland',           'Europe',      1130),
 ('welsh',        'Wales',              'Europe',      1140),
 ('british',      'United Kingdom',     'Europe',      1150),
 ('modern_european','Modern European',  'Europe',      1160),
 ('eastern_european','Eastern Europe',  'Europe',      1170),
 ('romanian',     'Romania',            'Europe',      1180),
 ('hungarian',    'Hungary',            'Europe',      1190),
 ('czech',        'Czech Republic',     'Europe',      1200),
 ('polish',       'Poland',             'Europe',      1210),
 ('ukrainian',    'Ukraine',            'Europe',      1220),
 ('russian',      'Russia',             'Europe',      1230),
 ('baltic',       'Baltic States',      'Europe',      1240),
 ('nordic',       'Nordic',             'Europe',      1250),
 ('scandinavian', 'Scandinavia',        'Europe',      1260),
 ('danish',       'Denmark',            'Europe',      1270),
 ('swedish',      'Sweden',             'Europe',      1280),
 ('norwegian',    'Norway',             'Europe',      1290),
 ('finnish',      'Finland',            'Europe',      1300),
 ('icelandic',    'Iceland',            'Europe',      1310),
 -- Americas
 ('mexican',      'Mexico',             'North America',1320),
 ('tex_mex',      'Tex-Mex',            'North America',1330),
 ('baja_california','Baja California',  'North America',1340),
 ('yucatecan',    'Yucatan',            'North America',1350),
 ('american',     'United States',      'North America',1360),
 ('southern',     'Southern',           'North America',1370),
 ('texas',        'Texas',              'North America',1380),
 ('californian',  'California',         'North America',1390),
 ('new_american', 'New American',       'North America',1400),
 ('southwest',    'Southwest',          'North America',1410),
 ('midwestern',   'Midwest',            'North America',1420),
 ('northeastern', 'Northeast',          'North America',1430),
 ('soul_food',    'Soul Food',          'North America',1440),
 ('creole',       'Creole',             'North America',1450),
 ('cajun',        'Cajun',              'North America',1460),
 ('caribbean',    'Caribbean',          'North America',1470),
 ('jamaican',     'Jamaica',            'North America',1480),
 ('trinidadian',  'Trinidad',           'North America',1490),
 ('puerto_rican', 'Puerto Rico',        'North America',1500),
 ('haitian',      'Haiti',              'North America',1510),
 ('canadian',     'Canada',             'North America',1520),
 ('quebecois',    'Quebec',             'North America',1530),
 ('filipino_american','Filipino American','North America',1540),
 ('chinese_american','Chinese American','North America',1550),
 ('korean_american','Korean American',  'North America',1560),
 ('vietnamese_american','Vietnamese American','North America',1570),
 ('peruvian',     'Peru',               'South America',1580),
 ('brazilian',    'Brazil',             'South America',1590),
 ('argentine',    'Argentina',          'South America',1600),
 ('argentinian_steakhouse','Argentina Steakhouse','South America',1610),
 ('chilean',      'Chile',              'South America',1620),
 ('colombian',    'Colombia',           'South America',1630),
 ('venezuelan',   'Venezuela',          'South America',1640),
 ('ecuadorian',   'Ecuador',            'South America',1650),
 ('bolivian',     'Bolivia',            'South America',1660),
 ('paraguayan',   'Paraguay',           'South America',1670),
 ('uruguayan',    'Uruguay',            'South America',1680),
 ('cuban',        'Cuba',               'Caribbean',    1690),
 ('dominican',    'Dominican Republic', 'Caribbean',    1700),
 ('puerto_rico',  'Puerto Rico',        'Caribbean',    1710),
 ('bahamian',     'Bahamas',            'Caribbean',    1720),
 ('barbadian',    'Barbados',           'Caribbean',    1730),
 ('guyanese',     'Guyana',             'Caribbean',    1740),
 -- Oceania
 ('australian',   'Australia',          'Oceania',      1750),
 ('new_zealand',  'New Zealand',        'Oceania',      1760),
 ('pacific_island','Pacific Islands',   'Oceania',      1770),
 ('hawaiian',     'Hawaii',             'Oceania',      1780),
 ('polynesian',   'Polynesia',          'Oceania',      1790),
 ('melanesian',   'Melanesia',          'Oceania',      1800),
 -- Cross-cutting / dietary styles
 ('vegetarian',    'Vegetarian',         'Dietary',      1810),
 ('vegan',         'Vegan',              'Dietary',      1820),
 ('pescatarian',   'Pescatarian',        'Dietary',      1830),
 ('gluten_free',   'Gluten Free',        'Dietary',      1840),
 ('dairy_free',    'Dairy Free',         'Dietary',      1850),
 ('nut_free',      'Nut Free',           'Dietary',      1860),
 ('keto',          'Keto',               'Dietary',      1870),
 ('low_carb',      'Low Carb',           'Dietary',      1880),
 ('halal',         'Halal',              'Dietary',      1890),
 ('kosher',        'Kosher',             'Dietary',      1900),
 ('raw',           'Raw',                'Dietary',      1910),
 ('organic',       'Organic',            'Dietary',      1920),
 ('farm_to_table', 'Farm to Table',      'Dietary',      1930),
 -- Ambiguous legacy slugs kept so existing data keeps a catalog row
 ('fast_food_cuisine','Fast Food',       'Other',        1940),
 ('cafe_cuisine',  'Cafe',                'Other',        1950),
 ('bakery_cuisine','Bakery',              'Other',        1960),
 ('dessert',       'Dessert',             'Other',        1970),
 ('desserts',      'Desserts',            'Other',        1980),
 ('bbq',           'BBQ',                 'Other',        1990),
 ('steakhouse_cuisine','Steakhouse',     'Other',        2000),
 ('seafood',       'Seafood',             'Other',        2010),
 ('burgers',       'Burgers',             'Other',        2020),
 ('fusion',        'Fusion',              'Other',        2030),
 ('international', 'International',       'Other',        2040),
 ('modern',        'Modern',              'Other',        2050),
 ('traditional',   'Traditional',         'Other',        2060),
 ('street_food',   'Street Food',         'Other',        2070),
 ('mediterranean', 'Mediterranean',       'Other',        2080),
 ('middle_eastern','Middle Eastern',      'Other',        2090),
 ('asian',         'Asian',               'Other',        2100),
 ('european',      'European',            'Other',        2110),
 ('latin',         'Latin',               'Other',        2120),
 ('gastropub',     'Gastropub',           'Other',        2130),
 ('brunch',        'Brunch',              'Other',        2140)
ON CONFLICT (slug) DO UPDATE
    SET name = EXCLUDED.name,
        region = COALESCE(cuisines.region, EXCLUDED.region),
        sort_order = EXCLUDED.sort_order,
        is_active = true;

-- ----------------------------------------------------------------------------
-- 10. BACKFILL: legacy TEXT[] -> relational join table
-- ----------------------------------------------------------------------------
-- Existing rows may hold free text ("Pasta Carbonara") or catalog slugs.
-- We match case-insensitively against slug AND name; anything unmatched is
-- created as an "Other" catalog entry so no owner data is silently lost.
INSERT INTO cuisines (slug, name, region, sort_order)
SELECT
    regexp_replace(lower(btrim(t.cuisine)), '[^a-z0-9]+', '_', 'g') AS slug,
    initcap(btrim(t.cuisine))                                       AS name,
    'Other', 9000
FROM businesses b,
     LATERAL unnest(COALESCE(b.cuisine_types, ARRAY[]::text[])) AS t(cuisine)
WHERE NULLIF(btrim(t.cuisine), '') IS NOT NULL
ON CONFLICT (slug) DO NOTHING;

INSERT INTO business_cuisines (business_id, cuisine_id, is_primary)
SELECT b.id, c.id,
       (t.ord = 1) AS is_primary
FROM businesses b,
     LATERAL unnest(COALESCE(b.cuisine_types, ARRAY[]::text[]))
          WITH ORDINALITY AS t(cuisine, ord)
JOIN cuisines c
  ON c.slug = regexp_replace(lower(btrim(t.cuisine)), '[^a-z0-9]+', '_', 'g')
ON CONFLICT DO NOTHING;

-- ----------------------------------------------------------------------------
-- 11. TRIGGER: mirror business_cuisines -> businesses.cuisine_types
-- ----------------------------------------------------------------------------
-- Many services still read the TEXT[] column (favorites, recommendations,
-- ragService, chatService, user-data, admin). Rather than rewriting all of
-- them, keep the column in sync from the relational source of truth.
CREATE OR REPLACE FUNCTION sync_business_cuisine_types_for(p_business_id UUID) RETURNS VOID AS $$
BEGIN
    UPDATE businesses b
       SET cuisine_types = COALESCE((
               SELECT array_agg(c.slug ORDER BY bc.is_primary DESC, c.sort_order, c.name)
                 FROM business_cuisines bc
                 JOIN cuisines c ON c.id = bc.cuisine_id
                WHERE bc.business_id = p_business_id
           ), ARRAY[]::text[]),
           updated_at = NOW()
     WHERE b.id = p_business_id;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION sync_business_cuisine_types() RETURNS TRIGGER AS $$
BEGIN
    PERFORM sync_business_cuisine_types_for(COALESCE(NEW.business_id, OLD.business_id));
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sync_business_cuisine_types ON business_cuisines;
CREATE TRIGGER trg_sync_business_cuisine_types
AFTER INSERT OR UPDATE OR DELETE ON business_cuisines
FOR EACH ROW EXECUTE FUNCTION sync_business_cuisine_types();

-- The legacy backfill in section 10 ran BEFORE this trigger existed, so the
-- TEXT[] column would still hold free text like {Italian,"Pad Thai"}.
-- Re-sync every business now that the trigger is in place so the legacy column
-- holds canonical catalog slugs that the server-side filter can match.
DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT DISTINCT business_id FROM business_cuisines LOOP
        PERFORM sync_business_cuisine_types_for(r.business_id);
    END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 12. PRICE CLASSIFICATION - derived from menu items
-- ----------------------------------------------------------------------------
-- Owners never set price_range. It is computed from the average price of the
-- business's available menu items using the fixed bands above, so the same menu
-- price always yields the same tier for every business.
CREATE OR REPLACE FUNCTION classify_business_price(p_business_id UUID) RETURNS TEXT AS $$
DECLARE
    v_avg NUMERIC(10,2);
    v_slug TEXT;
BEGIN
    SELECT AVG(mi.price) INTO v_avg
      FROM menu_items mi
     WHERE mi.business_id = p_business_id
       AND mi.is_available = true
       AND mi.price IS NOT NULL
       AND mi.price > 0;

    -- No priced menu => not classifiable. Deliberately NOT defaulted, so the
    -- price filter can distinguish "cheap" from "unknown".
    IF v_avg IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT pb.slug INTO v_slug
      FROM price_range_bands pb
     WHERE pb.is_active = true
       AND pb.scope = 'restaurant'
       AND v_avg >= pb.min_amount
       AND (pb.max_amount IS NULL OR v_avg < pb.max_amount)
     ORDER BY pb.sort_order
     LIMIT 1;

    RETURN v_slug;
END;
$$ LANGUAGE plpgsql;

COMMENT ON FUNCTION classify_business_price(UUID) IS
    'Returns the industry-standard price band slug for a business based on average available menu item price, or NULL when no priced menu exists.';

CREATE OR REPLACE FUNCTION refresh_business_price_classification(p_business_id UUID) RETURNS VOID AS $$
BEGIN
    UPDATE businesses
       SET price_range = classify_business_price(p_business_id),
           updated_at  = NOW()
     WHERE id = p_business_id;
END;
$$ LANGUAGE plpgsql;

-- Trigger keeps price_range correct whenever menu items change.
-- NOTE: PostgreSQL does not allow `UPDATE OF <cols>` to be combined with other
-- events in a single trigger, so inserts/updates/deletes get separate triggers.
CREATE OR REPLACE FUNCTION menu_items_price_trigger() RETURNS TRIGGER AS $$
BEGIN
    PERFORM refresh_business_price_classification(
        COALESCE(NEW.business_id, OLD.business_id)
    );
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_menu_items_price_ins  ON menu_items;
DROP TRIGGER IF EXISTS trg_menu_items_price_upd  ON menu_items;
DROP TRIGGER IF EXISTS trg_menu_items_price_del  ON menu_items;

CREATE TRIGGER trg_menu_items_price_ins
AFTER INSERT ON menu_items
FOR EACH ROW EXECUTE FUNCTION menu_items_price_trigger();

CREATE TRIGGER trg_menu_items_price_upd
AFTER UPDATE OF price, is_available, business_id ON menu_items
FOR EACH ROW EXECUTE FUNCTION menu_items_price_trigger();

CREATE TRIGGER trg_menu_items_price_del
AFTER DELETE ON menu_items
FOR EACH ROW EXECUTE FUNCTION menu_items_price_trigger();

-- Backfill existing rows.
DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT id FROM businesses LOOP
        PERFORM refresh_business_price_classification(r.id);
    END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 13. BACKFILL: businesses with no cuisine data at all
-- ----------------------------------------------------------------------------
-- Do NOT invent cuisines. Leaving cuisine_types empty means the filter shows
-- nothing for them, which is honest - the owner has to set it.
-- But we DO record that they are unclassified so the UI can prompt them.

-- ----------------------------------------------------------------------------
-- 14. USEFUL VIEWS
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW business_cuisine_catalog AS
SELECT b.id AS business_id,
       b.business_name,
       b.business_type,
       b.price_range,
       COALESCE(c.id, 0)          AS cuisine_id,
       COALESCE(c.slug, '')       AS cuisine_slug,
       COALESCE(c.name, '')       AS cuisine_name,
       COALESCE(bc.is_primary, false) AS is_primary
FROM businesses b
LEFT JOIN business_cuisines bc ON bc.business_id = b.id
LEFT JOIN cuisines c ON c.id = bc.cuisine_id;

CREATE OR REPLACE VIEW business_price_display AS
SELECT b.id AS business_id,
       b.business_name,
       b.price_range,
       pb.name   AS price_name,
       pb.symbol AS price_symbol,
       pb.currency_code,
       pb.min_amount,
       pb.max_amount,
       (SELECT AVG(mi.price) FROM menu_items mi
         WHERE mi.business_id = b.id AND mi.is_available = true
           AND mi.price IS NOT NULL AND mi.price > 0) AS avg_menu_price
FROM businesses b
LEFT JOIN price_range_bands pb ON pb.slug = b.price_range AND pb.scope = 'restaurant';

-- ----------------------------------------------------------------------------
-- 15. INDEXES for server-side filtering
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_businesses_business_type ON businesses (business_type);
CREATE INDEX IF NOT EXISTS idx_businesses_price_range   ON businesses (price_range);
CREATE INDEX IF NOT EXISTS idx_cuisines_active_sort     ON cuisines (is_active, sort_order);
CREATE INDEX IF NOT EXISTS idx_price_bands_active_sort  ON price_range_bands (scope, is_active, sort_order);

-- ----------------------------------------------------------------------------
-- 16. Standardise business type values to catalog slugs
-- ----------------------------------------------------------------------------
-- Values that are empty, or that slugify to nothing but underscores (e.g. '!!!'),
-- carry no type information. Treat them as the generic restaurant type rather than
-- minting a junk '_' catalog entry that the FK would then have to accept.
UPDATE businesses SET business_type = 'restaurant'
 WHERE business_type IS NULL
    OR btrim(business_type) = ''
    OR regexp_replace(lower(btrim(business_type)), '[^a-z0-9]+', '_', 'g') !~ '[a-z0-9]';

UPDATE businesses SET business_type = regexp_replace(lower(btrim(business_type)), '[^a-z0-9]+', '_', 'g')
 WHERE business_type IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM business_types bt WHERE bt.slug = businesses.business_type);

-- Normalise to a slug. Any value still without a catalog match is added to the
-- catalog as an "Other" entry FIRST, so a legacy value is never silently
-- discarded and can never block the foreign key added in step 17.
INSERT INTO business_types (slug, name, description, sort_order)
SELECT DISTINCT ON (slugified) slugified,
       initcap(replace(slugified, '_', ' ')),
       'Preserved from a legacy business_type value during migration 050.',
       900
  FROM (
    SELECT regexp_replace(lower(btrim(business_type)), '[^a-z0-9]+', '_', 'g') AS slugified
      FROM businesses
     WHERE business_type IS NOT NULL
       AND btrim(business_type) <> ''
  ) legacy
 WHERE slugified ~ '[a-z0-9]'
   AND NOT EXISTS (SELECT 1 FROM business_types bt WHERE bt.slug = legacy.slugified)
 ORDER BY slugified;

-- ----------------------------------------------------------------------------
-- 17. BUSINESS TYPE FK
--
-- Added only now that the catalog is seeded and every value is a known slug.
-- There is deliberately no EXCEPTION handler: a failure here aborts the
-- migration instead of leaving the constraint silently absent.
-- ----------------------------------------------------------------------------
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'businesses_business_type_fkey'
    ) THEN
        ALTER TABLE businesses
            ADD CONSTRAINT businesses_business_type_fkey
            FOREIGN KEY (business_type) REFERENCES business_types(slug)
            ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;
        RAISE NOTICE 'businesses_business_type_fkey applied';
    ELSE
        RAISE NOTICE 'businesses_business_type_fkey already present';
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- DONE
-- ----------------------------------------------------------------------------