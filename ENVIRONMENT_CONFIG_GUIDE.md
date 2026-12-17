# Environment Configuration Guide

## Overview

This document explains the environment configuration files in the Itiyum project and which ones are actually used.

## Active Configuration Files

### 1. Backend Configuration (USED BY DOCKER)
**File:** `/home/eatier/Apps/eatier/backend/.env`

**Status:** ✅ ACTIVE - This is the file Docker uses

**Purpose:** Contains all environment variables for the backend service

**Key Variables:**
```bash
# Database
DB_HOST=postgres
DB_PORT=5432
DB_NAME=itiyum_platform
DB_USER=itiyum_user
DB_PASSWORD=itiyum_secure_password_2024

# Zapper Payment Gateway (TEST CREDENTIALS)
ZAPPER_MERCHANT_ID=32468
ZAPPER_MERCHANT_API_KEY=a5eb2ef2dc2c4d08a0bc59a373ef7d10
ZAPPER_SITE_ID=81621
ZAPPER_SITE_API_KEY=a5eb2ef2dc2c4d08a0bc59a373ef7d10

# Application URLs
FRONTEND_URL=https://itiyum.com
API_URL=https://itiyum.com/api
API_BASE_URL=https://itiyum.com/api

# Webhook URLs
ZAPPER_CALLBACK_URL=https://itiyum.com/payment/callback
ZAPPER_WEBHOOK_URL=https://itiyum.com/api/payments/zapper/webhook
```

**How it's loaded:**
- Docker Compose reads this file via `env_file: - ./backend/.env`
- Backend service uses these variables at runtime
- Changes require backend restart: `docker compose restart backend`

### 2. Root Configuration (REFERENCE ONLY)
**File:** `/home/eatier/Apps/eatier/.env`

**Status:** ⚠️ NOT USED BY DOCKER - Reference file only

**Purpose:** 
- Contains similar configuration to backend/.env
- May be used by scripts or manual testing
- NOT loaded by Docker containers

**Note:** This file is kept for reference but is not active in the Docker environment.

## Template Files (NOT ACTIVE)

These are **templates/examples** for different environments. They are NOT active configurations.

### 3. Development Template
**File:** `/home/eatier/Apps/eatier/.env.development.template`

**Purpose:** Template for development environment setup

**Usage:** Copy to `.env` and customize for development

### 4. Production Template
**File:** `/home/eatier/Apps/eatier/.env.production.template`

**Purpose:** Template for production environment setup

**Usage:** Copy to `.env.production` and customize for production

### 5. Staging Template
**File:** `/home/eatier/Apps/eatier/.env.staging.template`

**Purpose:** Template for staging environment setup

**Usage:** Copy to `.env.staging` and customize for staging

### 6. Production Configuration
**File:** `/home/eatier/Apps/eatier/.env.production`

**Status:** ⚠️ May be used in production deployments

**Purpose:** Production-specific environment variables

## File Hierarchy

```
/home/eatier/Apps/eatier/
├── .env                              # Reference (not used by Docker)
├── .env.development.template         # Template
├── .env.production.template          # Template
├── .env.staging.template             # Template
├── .env.production                   # Production config
└── backend/
    └── .env                          # ✅ ACTIVE - Used by Docker
```

## How Docker Loads Configuration

From `docker-compose.yml`:

```yaml
backend:
  build:
    context: ./backend
    dockerfile: Dockerfile
  container_name: itiyum-backend
  env_file:
    - ./backend/.env    # ← This is the file Docker uses
  environment:
    DB_HOST: postgres
    DB_PORT: 5432
    # ... other overrides
```

**Key Points:**
1. Docker reads `./backend/.env` via `env_file`
2. Docker can override specific variables via `environment` section
3. The root `.env` is NOT automatically loaded

## Updating Configuration

### To Update Backend Configuration:

1. **Edit the correct file:**
   ```bash
   nano /home/eatier/Apps/eatier/backend/.env
   ```

2. **Restart the backend:**
   ```bash
   docker compose restart backend
   ```

3. **Verify the change:**
   ```bash
   docker compose exec backend env | grep YOUR_VARIABLE
   ```

### Example: Update Zapper Credentials

```bash
# 1. Edit backend/.env
nano /home/eatier/Apps/eatier/backend/.env

# 2. Update credentials
ZAPPER_MERCHANT_ID=your_merchant_id
ZAPPER_SITE_ID=your_site_id
ZAPPER_SITE_API_KEY=your_api_key

# 3. Restart backend
docker compose restart backend

# 4. Verify
docker compose exec backend env | grep ZAPPER
```

## Security Notes

### Files to NEVER Commit:
- ✅ `backend/.env` - Contains secrets
- ✅ `.env` - Contains secrets
- ✅ `.env.production` - Contains production secrets

### Files Safe to Commit:
- ✅ `.env.*.template` - Templates without secrets
- ✅ `.env.example` - Example without secrets

### Git Ignore:
Ensure `.gitignore` includes:
```
.env
.env.production
.env.staging
backend/.env
```

## Troubleshooting

### Configuration Not Loading?

1. **Check which file Docker is using:**
   ```bash
   docker compose config | grep env_file
   ```

2. **Verify the file exists:**
   ```bash
   ls -la backend/.env
   ```

3. **Check file permissions:**
   ```bash
   chmod 600 backend/.env
   ```

4. **Restart the service:**
   ```bash
   docker compose restart backend
   ```

5. **View loaded environment:**
   ```bash
   docker compose exec backend env
   ```

### Variables Not Updating?

1. **Check for duplicates:**
   ```bash
   grep VARIABLE_NAME backend/.env
   ```

2. **Remove duplicates** - Keep only one instance

3. **Restart the service:**
   ```bash
   docker compose restart backend
   ```

## Summary

| File | Status | Used By | Purpose |
|------|--------|---------|---------|
| `backend/.env` | ✅ ACTIVE | Docker/Backend | Main configuration |
| `.env` | ⚠️ Reference | Manual/Scripts | Reference config |
| `.env.*.template` | 📋 Template | None | Examples for setup |
| `.env.production` | ⚠️ Production | Production | Production config |

**Key Takeaway:** Always edit `/home/eatier/Apps/eatier/backend/.env` for backend configuration changes.
