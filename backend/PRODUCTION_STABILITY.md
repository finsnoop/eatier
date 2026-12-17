# Production Stability Guide

This document explains the production stability features implemented to prevent stale database states and connection issues.

## Problem Solved

Previously, the system would work initially but then go stale after days, requiring manual intervention (rerunning migrations, restarting services). This was caused by:

1. **No migration tracking** - Migrations ran once but weren't tracked, so schema changes weren't automatically applied
2. **Stale database connections** - Connection pool didn't validate connections before use
3. **Stale materialized views** - Materialized views weren't refreshed automatically
4. **No health checks** - No way to detect when the system was in a degraded state
5. **No automatic recovery** - When connections failed, there was no automatic retry

## Solution

### 1. Migration Tracking System

**File:** `backend/scripts/db-migrate.js`

Tracks all applied migrations in `schema_migrations` table:
- Records version, name, checksum, applied_at, success/failure
- Skips already-applied migrations
- Validates database connection before running
- Provides health check endpoint

**Usage:**
```bash
# Run all pending migrations
npm run migrate

# Check migration status
npm run migrate:status

# Check database health
npm run migrate:health
```

**Automatic:** Runs automatically on server startup.

### 2. Connection Health Monitoring

**File:** `backend/scripts/connection-monitor.js`

Monitors database connection health every 5 minutes:
- Detects slow connections (>1s)
- Detects high connection count (>50)
- Logs warnings for degraded performance

**Usage:**
```bash
npm run monitor:connections
```

**Automatic:** Runs every 5 minutes in production.

### 3. Materialized View Refresh

**File:** `backend/scripts/refresh-materialized-views.js`

Refreshes all materialized views every 15 minutes:
- Prevents stale data in admin statistics
- Keeps aggregated data fresh

**Usage:**
```bash
npm run refresh:views
```

**Automatic:** Runs every 15 minutes in production.

### 4. Health Check Endpoints

**Endpoints:**
- `GET /health` - Overall system health (database connection)
- `GET /api/migrations/status` - Migration tracking status

**Usage:**
```bash
curl http://localhost:3001/health
curl http://localhost:3001/api/migrations/status
```

### 5. Connection Pool Validation

**File:** `backend/config/database.js`

Added connection validation methods:
- `pool.healthCheck()` - Check if connection is healthy
- `pool.validateConnection()` - Validate and reconnect if needed

## Monitoring

### Check System Health

```bash
# Quick health check
curl http://localhost:3001/health

# Detailed migration status
npm run migrate:status
```

### Check Logs

Look for these log messages:
- `🔄 Running database migrations...` - Migrations running on startup
- `✅ Applied <filename>` - Migration applied successfully
- `⏭️  Skipping <filename> - already applied` - Migration already applied
- `📊 Materialized view refresh scheduled (every 15 minutes)` - View refresh scheduled
- `🔍 Connection health monitoring scheduled (every 5 minutes)` - Monitoring scheduled

### Troubleshooting

**Migrations not running:**
```bash
# Check migration status
npm run migrate:status

# Manually run migrations
npm run migrate
```

**Database connection issues:**
```bash
# Check connection health
npm run migrate:health

# Check active connections
npm run monitor:connections
```

**Materialized views stale:**
```bash
# Manually refresh views
npm run refresh:views
```

## Deployment Checklist

When deploying to production:

1. ✅ Ensure `schema_migrations` table exists (created automatically on first run)
2. ✅ Run `npm run migrate` to apply any pending migrations
3. ✅ Check `/health` endpoint returns healthy
4. ✅ Monitor logs for migration/application messages
5. ✅ Verify materialized views are refreshing (check logs every 15 minutes)

## Architecture

```
Server Startup
  ↓
Run Migrations (db-migrate.js)
  ↓
Start Server
  ↓
Schedule Tasks:
  - Materialized View Refresh (every 15 min)
  - Connection Health Monitor (every 5 min)
  ↓
Serve Requests
  ↓
Health Check Endpoint (/health)
```

## Benefits

1. **No more stale states** - Migrations run automatically on startup
2. **Automatic recovery** - Connection validation detects and recovers from failures
3. **Fresh data** - Materialized views refresh automatically
4. **Visibility** - Health endpoints and logging make issues visible
5. **Reliability** - System self-heals from common failure modes

## Rollback

If issues occur:

1. Check migration status: `npm run migrate:status`
2. Check logs for errors
3. Manually run migrations: `npm run migrate`
4. Restart server: `npm start`

## Future Improvements

Consider adding:
- Prometheus metrics for monitoring
- Alerting on health check failures
- Automatic retry logic for failed migrations
- Connection pool size auto-tuning
