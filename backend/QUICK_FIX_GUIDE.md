# Quick Fix: Production Stability Issues

## What Was Fixed

Your system was going stale because:
1. ❌ No migration tracking - schema changes weren't applied automatically
2. ❌ Stale database connections - no health checks or auto-recovery
3. ❌ Stale materialized views - data wasn't refreshing
4. ❌ No health monitoring - couldn't detect problems

## What's Now Automatic

✅ **Migrations run on startup** - Schema changes apply automatically
✅ **Connection health monitoring** - Detects and logs connection issues every 5 minutes
✅ **Materialized view refresh** - Keeps data fresh every 15 minutes
✅ **Health check endpoints** - `/health` and `/api/migrations/status`

## Immediate Actions

### 1. Check Current Status

```bash
cd backend

# Check database health
npm run migrate:health

# Check migration status
npm run migrate:status
```

### 2. Run Pending Migrations

```bash
npm run migrate
```

### 3. Verify Health

```bash
curl http://localhost:3001/health
```

### 4. Restart Server

```bash
npm start
```

The server will now:
- Run any pending migrations automatically
- Schedule materialized view refresh (every 15 min)
- Schedule connection monitoring (every 5 min)

## Monitoring

### Check Logs

Look for these messages:
```
🔄 Running database migrations...
✅ Applied 052_production_stability.sql
📊 Materialized view refresh scheduled (every 15 minutes)
🔍 Connection health monitoring scheduled (every 5 minutes)
```

### Health Endpoints

```bash
# System health
curl http://localhost:3001/health

# Migration status
curl http://localhost:3001/api/migrations/status
```

## If Problems Occur

### Migrations Failed

```bash
# Check what failed
npm run migrate:status

# Run migrations manually
npm run migrate
```

### Connection Issues

```bash
# Check connection health
npm run monitor:connections

# Restart server
npm start
```

### Stale Data

```bash
# Refresh materialized views manually
npm run refresh:views
```

## New Commands

```bash
npm run migrate              # Run pending migrations
npm run migrate:status       # Check migration status
npm run migrate:health       # Check database health
npm run refresh:views        # Refresh materialized views
npm run monitor:connections  # Check connection health
```

## What Changed

### New Files
- `backend/scripts/db-migrate.js` - Migration tracking system
- `backend/scripts/refresh-materialized-views.js` - View refresh
- `backend/scripts/connection-monitor.js` - Connection monitoring
- `backend/PRODUCTION_STABILITY.md` - Full documentation

### Modified Files
- `backend/server.js` - Auto-migration on startup, scheduled tasks
- `backend/config/database.js` - Connection health checks
- `backend/package.json` - New npm scripts

### Database Changes
- New `schema_migrations` table (created automatically)
- Tracks all applied migrations with timestamps

## Expected Behavior

**Before:**
- System works initially
- After days, components go stale
- Manual intervention required

**After:**
- Migrations run automatically on startup
- Connections validated before use
- Materialized views refresh every 15 minutes
- Health issues logged and visible
- System self-heals from common failures

## Next Steps

1. ✅ Deploy these changes to production
2. ✅ Monitor logs for first 24 hours
3. ✅ Check `/health` endpoint periodically
4. ✅ Review migration status weekly

## Support

Full documentation: `backend/PRODUCTION_STABILITY.md`

If issues persist:
1. Check logs for errors
2. Run `npm run migrate:health`
3. Run `npm run migrate`
4. Restart server
