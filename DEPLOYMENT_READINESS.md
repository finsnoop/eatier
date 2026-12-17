# Deployment Readiness Summary

**Date:** 2026-10-09  
**Deploy Script:** `./deploy_entire_project.sh`

## Changes Ready for Deployment

### 1. Database Migrations

#### ✅ Migration 057: Standardize Cuisine Names (NEW)
**File:** `backend/scripts/migrations/057_standardize_cuisine_names.sql`
**Status:** Created and tested locally  
**What it does:**
- Updates all cuisine names from nationality adjectives to country names
- Examples: "Zambian" → "Zambia", "Botswanan" → "Botswana", "Italian" → "Italy"
- Updates 100+ cuisine entries in the `cuisines` table

**Deployment:** Will be automatically applied by the deploy script

#### ✅ Migration 050: Reference Catalogs (MODIFIED)
**File:** `backend/scripts/migrations/050_reference_catalogs_and_price_classification.sql`
**Status:** Modified seed data to use country names  
**What it does:**
- Ensures fresh installations get country names from the start
- Already applied to production, so migration 057 handles existing data

**Deployment:** No action needed (already applied, changes are for reference)

### 2. Backend API Changes

#### ✅ Specialist Routes: Cuisine Type Labels
**File:** `backend/routes/specialist.js`
**Lines:** 590-610
**Status:** Modified  
**What it does:**
- Updates `/api/specialists/cuisine-types` endpoint
- Changes dropdown labels to use country names
- Adds more African country options (Nigeria, Kenya, Ethiopia, Ghana, Zambia, Zimbabwe, Botswana, Mozambique, Tanzania)

**Deployment:** Will be included in Docker build automatically

### 3. Zapper Payment Integration Tests

#### ✅ Integration Test Suite
**Files:**
- `backend/tests/zapper-integration.test.js`
- `backend/tests/zapper-redirect-diagnostic.js`
- `backend/tests/zapper-callback-urls.test.js`
- `backend/tests/zapper-e2e-flow.test.js`
- `ZAPPER_DIAGNOSTIC_REPORT.md`

**Status:** Created  
**What it does:**
- Comprehensive test suite for Zapper payment gateway
- Tests session creation, redirect URLs, webhook signatures
- Diagnostic tools for troubleshooting redirect issues

**Deployment:** Will be included in Docker build automatically

## Deployment Process

When you run `./deploy_entire_project.sh`, the following will happen:

### Step 1: Docker Rebuild
```bash
docker compose build --no-cache --pull
```
- Rebuilds backend and frontend images
- Includes all code changes (specialist.js, test files)

### Step 2: Container Restart
```bash
docker compose up -d --force-recreate
```
- Restarts all containers with new images
- Backend will have updated specialist routes

### Step 3: Database Migrations
```bash
docker exec itiyum-backend node scripts/db-migrate.js run
```
- Runs all pending migrations
- **Migration 057 will be applied automatically**
- Updates all cuisine names in the database

### Step 4: Frontend Build
```bash
ng build --configuration production
```
- Builds Angular frontend
- Deploys to CapRover

## Verification After Deployment

After deployment completes, verify the changes:

### 1. Check Migration Status
```bash
docker exec itiyum-backend node scripts/db-migrate.js status
```
Look for:
```json
{
  "version": "057",
  "name": "057_standardize_cuisine_names.sql",
  "success": true
}
```

### 2. Verify Cuisine Names in Database
```bash
docker exec -it itiyum-postgres psql -U itiyum_user -d itiyum_platform -c \
  "SELECT slug, name FROM cuisines WHERE slug IN ('zambian', 'botswanan', 'south_african') ORDER BY sort_order;"
```

Expected output:
```
    slug     |    name     
-------------+-------------
 south_african | South Africa
 zambian       | Zambia
 botswanan     | Botswana
```

### 3. Test Specialist Cuisine Types API
```bash
curl -H "Authorization: Bearer YOUR_TOKEN" \
  http://localhost:3001/api/specialists/cuisine-types
```

Should return country names:
```json
{
  "cuisineTypes": [
    { "value": "south_african", "label": "South Africa" },
    { "value": "zambian", "label": "Zambia" },
    { "value": "botswanan", "label": "Botswana" }
  ]
}
```

### 4. Run Zapper Tests
```bash
docker exec itiyum-backend node tests/zapper-integration.test.js
```

## Files Changed Summary

### Modified Files
1. `backend/scripts/migrations/050_reference_catalogs_and_price_classification.sql`
2. `backend/routes/specialist.js`

### New Files
1. `backend/scripts/migrations/057_standardize_cuisine_names.sql`
2. `backend/tests/zapper-integration.test.js`
3. `backend/tests/zapper-redirect-diagnostic.js`
4. `backend/tests/zapper-callback-urls.test.js`
5. `backend/tests/zapper-e2e-flow.test.js`
6. `ZAPPER_DIAGNOSTIC_REPORT.md`

## Git Commands to Stage Changes

Before deployment, stage all changes:

```bash
cd /home/eatier/Apps/eatier

# Stage migration files
git add backend/scripts/migrations/057_standardize_cuisine_names.sql
git add backend/scripts/migrations/050_reference_catalogs_and_price_classification.sql

# Stage backend changes
git add backend/routes/specialist.js

# Stage test files
git add backend/tests/zapper-*.js
git add ZAPPER_DIAGNOSTIC_REPORT.md

# Commit
git commit -m "feat: standardize cuisine names to use country names instead of nationalities

- Add migration 057 to update existing cuisine names
- Update migration 050 seed data for fresh installations
- Update specialist routes to display country names
- Add comprehensive Zapper payment integration tests
- Add diagnostic tools for payment redirect issues

Fixes: Cuisine names now use country names (Zambia, Botswana, etc.)
instead of nationality adjectives (Zambian, Botswanan, etc.)"

# Push
git push origin development-v3
```

## Rollback Plan

If issues occur after deployment:

### 1. Rollback Migration 057
```bash
docker exec -it itiyum-postgres psql -U itiyum_user -d itiyum_platform -c \
  "UPDATE cuisines SET name = initcap(replace(slug, '_', ' ')) WHERE region = 'Africa';"
```

### 2. Revert Code Changes
```bash
git revert HEAD
./deploy_entire_project.sh
```

## Notes

- All changes are backward compatible
- Migration 057 is idempotent (safe to run multiple times)
- No data loss will occur
- All existing cuisine references remain valid (slugs unchanged)
- Only display names are updated

## Success Criteria

Deployment is successful when:
- ✅ Migration 057 shows as applied
- ✅ Cuisine names display as country names in UI
- ✅ Specialist cuisine dropdown shows country names
- ✅ Zapper tests pass (if credentials configured)
- ✅ No errors in backend logs

---

**Ready to deploy:** Yes  
**Migration required:** Yes (automatic)  
**Downtime required:** No  
**Rollback possible:** Yes
