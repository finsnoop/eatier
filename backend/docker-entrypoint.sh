#!/bin/bash
set -e

# ===================================
# ITIYUM BACKEND DOCKER ENTRYPOINT
# Handles database initialization and admin user creation
# ===================================

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

echo -e "${BLUE}========================================${NC}"
echo -e "${BLUE}   ITIYUM BACKEND STARTING...${NC}"
echo -e "${BLUE}========================================${NC}"

# Wait for PostgreSQL to be ready
echo -e "${YELLOW}Waiting for PostgreSQL...${NC}"
MAX_RETRIES=30
RETRY_COUNT=0

while ! nc -z $DB_HOST $DB_PORT; do
  RETRY_COUNT=$((RETRY_COUNT + 1))
  if [ $RETRY_COUNT -ge $MAX_RETRIES ]; then
    echo -e "${RED}PostgreSQL not available after $MAX_RETRIES attempts. Exiting.${NC}"
    exit 1
  fi
  echo -e "${YELLOW}Waiting for PostgreSQL... (attempt $RETRY_COUNT/$MAX_RETRIES)${NC}"
  sleep 2
done

echo -e "${GREEN}✓ PostgreSQL is available${NC}"

# Check if database is initialized (check for users table)
echo -e "${BLUE}Checking database initialization...${NC}"

# Build/upgrade the database and ensure an initial admin exists.
# SECURITY: this used to reset admin@itiyum.com to a password hardcoded in this file on
# every start. The bootstrap never resets an existing admin password (except to replace
# that publicly known default). Set ADMIN_INITIAL_PASSWORD for the first deploy.
node scripts/bootstrap-database.js

if [ $? -ne 0 ]; then
  echo -e "${RED}Database initialization failed. Exiting.${NC}"
  exit 1
fi

echo -e "${GREEN}✓ Database initialization complete${NC}"
echo -e "${BLUE}========================================${NC}"
echo -e "${BLUE}   Starting Node.js server...${NC}"
echo -e "${BLUE}========================================${NC}"

# Start the application
exec node server.js

