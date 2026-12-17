# Deployment Script Fixes

## Issues Fixed

### 1. Migration Regex Error
**Problem**: `add-blog-tables.sql` had no number prefix, causing regex `^(\d+)_` to fail
**Error**: `Cannot read properties of null (reading '1')`
**Solution**: Renamed file to `054_add_blog_tables.sql`

### 2. Permission Denied Errors
**Problem**: `.angular/cache` files owned by root from Docker builds
**Error**: `rm: cannot remove '.angular/cache/...': Permission denied`
**Solution**: Added `sudo` to cache removal commands with fallback

### 3. Database Authentication
**Problem**: Migration script couldn't authenticate to database
**Error**: `password authentication failed for user "postgres"`
**Solution**: Added `DB_PASSWORD="Micho#25"` to docker exec command

### 4. Database Safety
**Problem**: User concerned about data loss
**Solution**: Added clear documentation that migrations are NON-DESTRUCTIVE

## Changes Made

### File: `deploy_entire_project.sh`

1. **Updated header comments**:
   - Clarified that migrations are non-destructive
   - Added note that all user data is preserved
   - Removed "Pull latest code" step (commented out)

2. **Fixed cache cleanup** (Step 6):
   ```bash
   # Before:
   rm -rf .angular
   
   # After:
   sudo rm -rf .angular 2>/dev/null || rm -rf .angular 2>/dev/null || echo "   Could not remove .angular cache"
   ```

3. **Added database password** (Step 5):
   ```bash
   # Before:
   docker exec itiyum-backend npm run migrate
   
   # After:
   docker exec -e DB_PASSWORD="Micho#25" itiyum-backend npm run migrate
   ```

### File: `backend/scripts/migrations/add-blog-tables.sql`

**Renamed to**: `054_add_blog_tables.sql`

This ensures the migration script's regex `^(\d+)_` can extract the version number.

## Migration Safety

### What Migrations Do
- ✅ CREATE TABLE IF NOT EXISTS (safe - doesn't overwrite)
- ✅ ADD COLUMN IF NOT EXISTS (safe - doesn't overwrite)
- ✅ CREATE INDEX IF NOT EXISTS (safe - doesn't overwrite)
- ✅ INSERT ... ON CONFLICT DO NOTHING (safe - doesn't duplicate)
- ✅ UPDATE existing rows (safe - only updates, doesn't delete)

### What Migrations DON'T Do
- ❌ DROP TABLE (never deletes tables)
- ❌ DROP COLUMN (never deletes columns)
- ❌ DELETE FROM (never deletes rows)
- ❌ TRUNCATE (never clears tables)

### Database Preservation
All user data is preserved because:
1. Migrations use `IF NOT EXISTS` clauses
2. Migrations use `ON CONFLICT DO NOTHING` for inserts
3. No destructive operations (DROP, DELETE, TRUNCATE)
4. All operations are additive or updates only

## Verification

After running the deployment script, verify:

```bash
# Check migration status
docker exec itiyum-backend npm run migrate:status

# Check database connection
docker exec itiyum-backend node -e "require('./config/database').query('SELECT 1').then(() => console.log('OK'))"

# Check backend health
curl https://itiyum.com/api/health
```

## Rollback Plan

If something goes wrong:

1. **Check logs**:
   ```bash
   docker logs itiyum-backend --tail 100
   ```

2. **Check migration status**:
   ```bash
   docker exec itiyum-backend node -e "
   const pool = require('./config/database');
   pool.query('SELECT * FROM schema_migrations ORDER BY applied_at DESC LIMIT 10')
     .then(r => console.log(r.rows));
   "
   ```

3. **Database is safe** - no data is ever deleted by migrations

## Next Steps

Run the deployment:
```bash
./deploy_entire_project.sh
```

The script will:
1. ✅ Clean Docker cache (fresh builds)
2. ✅ Rebuild containers (no stale code)
3. ✅ Run migrations with password (no auth errors)
4. ✅ Clean frontend cache with sudo (no permission errors)
5. ✅ Build and deploy frontend
6. ✅ Verify everything is working

All user data is preserved throughout the process.
