#!/bin/bash

# Post-Deployment Verification Script
# Run this after ./deploy_entire_project.sh to verify all changes

echo "=========================================="
echo "   📋 POST-DEPLOYMENT VERIFICATION"
echo "=========================================="
echo ""

# Color codes
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

PASS=0
FAIL=0

# Function to check and report
check() {
    local name=$1
    local result=$2
    
    if [ $result -eq 0 ]; then
        echo -e "${GREEN}✅${NC} $name"
        ((PASS++))
    else
        echo -e "${RED}❌${NC} $name"
        ((FAIL++))
    fi
}

# 1. Check Migration 057 Status
echo "🔍 Checking Migration 057..."
MIGRATION_STATUS=$(docker exec itiyum-backend node scripts/db-migrate.js status 2>/dev/null | grep -A 5 '"version": "057"')
if echo "$MIGRATION_STATUS" | grep -q '"success": true'; then
    check "Migration 057 applied successfully" 0
else
    check "Migration 057 applied successfully" 1
fi

# 2. Verify Cuisine Names in Database
echo ""
echo "🔍 Checking Cuisine Names in Database..."
CUISINE_CHECK=$(docker exec itiyum-postgres psql -U itiyum_user -d itiyum_platform -t -A -c \
  "SELECT name FROM cuisines WHERE slug = 'zambian';" 2>/dev/null | xargs)

if [ "$CUISINE_CHECK" = "Zambia" ]; then
    check "Zambia cuisine name correct" 0
else
    check "Zambia cuisine name correct (got: '$CUISINE_CHECK')" 1
fi

CUISINE_CHECK=$(docker exec itiyum-postgres psql -U itiyum_user -d itiyum_platform -t -A -c \
  "SELECT name FROM cuisines WHERE slug = 'botswanan';" 2>/dev/null | xargs)

if [ "$CUISINE_CHECK" = "Botswana" ]; then
    check "Botswana cuisine name correct" 0
else
    check "Botswana cuisine name correct (got: '$CUISINE_CHECK')" 1
fi

CUISINE_CHECK=$(docker exec itiyum-postgres psql -U itiyum_user -d itiyum_platform -t -A -c \
  "SELECT name FROM cuisines WHERE slug = 'south_african';" 2>/dev/null | xargs)

if [ "$CUISINE_CHECK" = "South Africa" ]; then
    check "South Africa cuisine name correct" 0
else
    check "South Africa cuisine name correct (got: '$CUISINE_CHECK')" 1
fi

# 3. Check Backend API Response
echo ""
echo "🔍 Checking Backend API..."
BACKEND_HEALTH=$(docker exec itiyum-backend wget -q --spider http://localhost:3001/health 2>&1)
if [ $? -eq 0 ]; then
    check "Backend is running" 0
else
    check "Backend is running" 1
fi

# 4. Check Frontend Build
echo ""
echo "🔍 Checking Frontend..."
# Check if frontend container exists and is running
if docker ps | grep -q itiyum-frontend; then
    check "Frontend container is running" 0
else
    # Check if frontend was built (might be deployed to CapRover instead)
    if [ -d "/home/eatier/Apps/eatier/dist/itiyum/browser" ] || [ -d "/home/eatier/Apps/eatier/dist/itiyum" ]; then
        check "Frontend build exists locally" 0
    else
        check "Frontend container or build exists" 1
    fi
fi

# 5. Check Test Files
echo ""
echo "🔍 Checking Test Files..."
if docker exec itiyum-backend test -f /app/tests/zapper-integration.test.js 2>/dev/null; then
    check "Zapper test files deployed" 0
else
    check "Zapper test files deployed" 1
fi

# Summary
echo ""
echo "=========================================="
echo "   📊 VERIFICATION SUMMARY"
echo "=========================================="
echo -e "${GREEN}Passed: $PASS${NC}"
echo -e "${RED}Failed: $FAIL${NC}"
echo "Total:  $((PASS + FAIL))"
echo "=========================================="
echo ""

if [ $FAIL -eq 0 ]; then
    echo -e "${GREEN}✅ All checks passed! Deployment successful.${NC}"
    exit 0
else
    echo -e "${RED}⚠️  Some checks failed. Review the output above.${NC}"
    echo ""
    echo "Troubleshooting:"
    echo "1. Check backend logs: docker logs itiyum-backend"
    echo "2. Check migration status: docker exec itiyum-backend node scripts/db-migrate.js status"
    echo "3. Verify database: docker exec -it itiyum-postgres psql -U itiyum_user -d itiyum_platform"
    exit 1
fi
