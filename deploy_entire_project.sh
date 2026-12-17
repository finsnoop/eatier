#!/usr/bin/env bash

# ============================================
# ITIYUM COMPLETE DEPLOYMENT SCRIPT
# ============================================
# This script does EVERYTHING needed to deploy:
# 1. Rebuild and restart Docker containers (FRESH - no cache)
# 2. Run ALL database migrations (NON-DESTRUCTIVE - preserves all data)
# 3. Build Angular frontend for production
# 4. Deploy frontend to CapRover
#
# IMPORTANT: This script NEVER wipes or drops the database.
# All user data is preserved. Migrations only ADD/UPDATE tables.
# ============================================

set -e  # Exit on any error

echo ""
echo "=========================================="
echo "   🚀 ITIYUM COMPLETE DEPLOYMENT"
echo "=========================================="
echo "📍 Server: $(hostname)"
echo "📅 $(date)"
echo ""

# Auto-detect project directory based on where script is located
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Step 1: Pull latest code
# NOTE: Commented out - we are deploying local changes, not pulling from remote.
# echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
# echo "📥 STEP 1: Pulling latest code"
# echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
# cd "$SCRIPT_DIR"
# git pull origin development-v3

# Step 2: Rebuild and restart Docker containers (FRESH - no cache, force recreate)
echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "🐳 STEP 2: Rebuilding Docker containers (fresh, no cache)"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
docker compose down --remove-orphans 2>/dev/null || true

# Remove previously-built local images so nothing is reused from cache
docker rmi eatier-backend:latest eatier-frontend:latest 2>/dev/null || true

# Prune all unused Docker images, containers, and build cache
echo "🧹 Cleaning Docker cache and unused resources..."
docker system prune -f 2>/dev/null || true
docker builder prune -f 2>/dev/null || true

# Rebuild WITHOUT build cache, then recreate containers so all changes appear immediately
echo "🔨 Building Docker images with --no-cache..."
docker compose build --no-cache --pull
docker compose up -d --force-recreate

# Step 3: Wait for PostgreSQL to be ready
echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "⏳ STEP 3: Waiting for PostgreSQL..."
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
sleep 10

# Check if PostgreSQL is ready
for i in {1..30}; do
    if docker exec itiyum-postgres pg_isready -U itiyum_user > /dev/null 2>&1; then
        echo "✅ PostgreSQL is ready!"
        break
    fi
    if [ $i -eq 30 ]; then
        echo "⚠️  PostgreSQL is still starting. Continuing anyway..."
    fi
    echo "   Waiting... ($i/30)"
    sleep 2
done

# Step 4: Connect backend to CapRover network
echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "🔗 STEP 4: Connecting backend to CapRover network"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
docker network connect captain-overlay-network itiyum-backend 2>/dev/null || echo "   Already connected to captain network"

# Wait for backend to be ready
echo "⏳ Waiting for backend to be ready..."
for i in {1..30}; do
    if docker exec itiyum-backend wget -q --spider http://localhost:3001/health 2>/dev/null; then
        echo "✅ Backend is ready!"
        break
    fi
    if [ $i -eq 30 ]; then
        echo "⚠️  Backend is still starting. Continuing anyway..."
    fi
    echo "   Waiting... ($i/30)"
    sleep 2
done

# Step 5: Run ALL migrations comprehensively INSIDE the Docker container
echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "🗄️  STEP 5: Running ALL database migrations"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

# Verify backend container is running
if ! docker ps | grep -q itiyum-backend; then
    echo "❌ Backend container is not running!"
    exit 1
fi

# Run migrations inside the Docker container (uses container's database credentials)
echo "🔄 Running migrations inside Docker container..."
docker exec itiyum-backend npm run migrate

# Verify migrations completed successfully
if [ $? -eq 0 ]; then
    echo "✅ Migrations completed successfully"
else
    echo "❌ Migrations failed!"
    exit 1
fi

# Step 6: Build frontend for production (FRESH - clears all caches first)
echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "🏗️  STEP 6: Building frontend for production (clean build)"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
cd "$SCRIPT_DIR"

# Remove all build artifacts and caches (use sudo for Docker-created files)
echo "🧹 Cleaning frontend caches..."
rm -rf dist
sudo rm -rf .angular 2>/dev/null || rm -rf .angular 2>/dev/null || echo "   Could not remove .angular cache (may not exist)"
sudo rm -rf node_modules/.cache 2>/dev/null || rm -rf node_modules/.cache 2>/dev/null || true
sudo rm -rf .nx 2>/dev/null || rm -rf .nx 2>/dev/null || true

# Reinstall node_modules to ensure fresh dependencies (optional but recommended)
# Uncomment the next line if you want to reinstall dependencies every time
# rm -rf node_modules && npm install

# Build with no cache
echo "🔨 Building Angular frontend..."
npm run build

# Step 7: Deploy frontend to CapRover
echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "🚀 STEP 7: Deploying to CapRover"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
./scripts/deploy_to_caprover_v2.sh

echo ""
echo "=========================================="
echo "   ✅ DEPLOYMENT COMPLETE!"
echo "=========================================="
echo "🌐 Frontend: https://itiyum.com"
echo "🔧 Backend:  https://itiyum.com/api"
echo ""
echo "📊 Check status:"
echo "   docker compose ps"
echo "   docker logs itiyum-backend --tail 50"
echo ""

# Final verification
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "🔍 Final Verification"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

# Check backend health
if docker exec itiyum-backend wget -q --spider http://localhost:3001/health 2>/dev/null; then
    echo "✅ Backend health check: OK"
else
    echo "⚠️  Backend health check: FAILED"
fi

# Check database connection
if docker exec itiyum-backend node -e "require('./config/database').query('SELECT 1').then(() => process.exit(0)).catch(() => process.exit(1))" 2>/dev/null; then
    echo "✅ Database connection: OK"
else
    echo "⚠️  Database connection: FAILED"
fi

# Check migration status
echo "📊 Recent migrations:"
docker exec itiyum-backend node -e "
const pool = require('./config/database');
pool.query(\`
  SELECT version, name, applied_at, success 
  FROM schema_migrations 
  ORDER BY applied_at DESC 
  LIMIT 5
\`).then(result => {
  result.rows.forEach(row => {
    const status = row.success ? '✅' : '❌';
    console.log(\`  \${status} \${row.version}: \${row.name} (\${new Date(row.applied_at).toLocaleString()})\`);
  });
  process.exit(0);
}).catch(err => {
  console.error('Error:', err.message);
  process.exit(1);
});
" 2>&1 | grep -v "^🌐\|^🔧\|^💻\|^✅ Connected" || echo "   (Could not retrieve migration status)"

echo ""
echo "🎉 Deployment finished!"
echo ""
