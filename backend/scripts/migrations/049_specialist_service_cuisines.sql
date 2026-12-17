-- Migration 049: Give specialist services a real cuisine taxonomy
--
-- Why
-- ---
-- GET /api/specialists?cuisine=italian filtered with:
--
--   unnest(u.specialty_dishes) ... WHERE dish ILIKE '%italian%'
--
-- Two problems:
--
--  1. users.specialty_dishes is JSONB (migration 031 converted it from TEXT[]), so
--     `unnest()` on it raises:
--         ERROR: function unnest(jsonb) does not exist
--     Selecting any cuisine 500'd the whole listing endpoint.
--
--  2. Even with that fixed, the semantics were wrong. specialty_dishes holds *dish
--     names* ('Pasta Carbonara', 'Risso Milanese'), not cuisines. Matching 'italian'
--     against dish names can never match. There is a GET /api/specialist/cuisine-types
--     endpoint feeding a Cuisine dropdown, but nothing ever persisted the selection,
--     so the filter had no column to read.
--
-- This adds the missing column so the filter has something real to match, backfills
-- it from existing data, and indexes it.

-- ---------------------------------------------------------------------------
-- 1. cuisines on specialist_services
-- ---------------------------------------------------------------------------
-- TEXT[] rather than JSONB: every filter here is containment/ILIKE, which is exactly
-- what GIN on text[] does well, and it keeps values plain strings in SQL output.
ALTER TABLE specialist_services
  ADD COLUMN IF NOT EXISTS cuisines TEXT[] DEFAULT '{}';

-- Specialists with no service rows still need somewhere to record a cuisine
-- preference, so mirror it onto the profile row too.
ALTER TABLE specialist_profiles
  ADD COLUMN IF NOT EXISTS cuisines TEXT[] DEFAULT '{}';

-- ---------------------------------------------------------------------------
-- 2. Backfill from what we already have
-- ---------------------------------------------------------------------------
-- There is no reliable cuisine data in the database today: specialist_dishes holds
-- dish names, and nothing has ever recorded a cuisine choice. So seed each specialist
-- profile from the text of their dish specialities as a best-effort starting point
-- that owners can then refine from the dashboard.
--
-- Every value is lower-cased to match the /cuisine-types vocabulary
-- (italian, french, japanese, ...), which is what the dropdown sends.
UPDATE specialist_profiles sp
SET cuisines = COALESCE(sub.dishes, '{}')
FROM (
  SELECT u.id AS user_id,
         ARRAY(
           SELECT DISTINCT lower(d)
           FROM jsonb_array_elements_text(COALESCE(u.specialty_dishes, '[]'::jsonb)) AS d
         ) AS dishes
  FROM users u
) sub
WHERE sub.user_id = sp.user_id
  AND COALESCE(array_length(sp.cuisines, 1), 0) = 0;

-- Propagate the specialist's cuisines onto each of their services so the public
-- listing can filter without an extra join through specialist_profiles.
UPDATE specialist_services ss
SET cuisines = sp.cuisines
FROM specialist_profiles sp
WHERE sp.user_id = ss.specialist_id
  AND COALESCE(array_length(ss.cuisines, 1), 0) = 0
  AND COALESCE(array_length(sp.cuisines, 1), 0) > 0;

-- ---------------------------------------------------------------------------
-- 3. Indexes for the filter
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_specialist_services_cuisines
  ON specialist_services USING GIN (cuisines);

CREATE INDEX IF NOT EXISTS idx_specialist_profiles_cuisines
  ON specialist_profiles USING GIN (cuisines);

-- service_type is the Specialty filter's column and currently has no index either.
CREATE INDEX IF NOT EXISTS idx_specialist_services_service_type
  ON specialist_services (service_type);

-- specialist_services.base_price backs the Price Range filter.
CREATE INDEX IF NOT EXISTS idx_specialist_services_base_price
  ON specialist_services (base_price);