#!/usr/bin/env bash
set -euo pipefail
set +x
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
echo '🚀 ITIYUM COMPLETE DEPLOYMENT'
sudo -v
unset CAPROVER_PASSWORD
# Build before replacing running containers; preserve named volumes.
docker compose build --no-cache --pull
docker compose up -d --force-recreate --remove-orphans
wait_ready() {
    local label="$1"; shift
    for ((i=1;i<=30;i++)); do
        if "$@" >/dev/null 2>&1; then echo "✅ $label ready"; return 0; fi
        sleep 2
    done
    echo "❌ $label not ready" >&2; return 1
}
wait_ready PostgreSQL docker exec itiyum-postgres pg_isready -U itiyum_user
if ! docker inspect itiyum-backend --format '{{json .NetworkSettings.Networks}}' | grep -q '"captain-overlay-network"'; then
    docker network connect captain-overlay-network itiyum-backend
fi
wait_ready Backend docker exec itiyum-backend wget -q --spider http://localhost:3001/health
docker exec itiyum-backend npm run migrate
rm -rf dist
sudo rm -rf .angular node_modules/.cache .nx
# Install exactly the locked dependencies so new packages are present for the build
npm ci --no-audit --no-fund
npm run build
ITIYUM_SKIP_FRONTEND_BUILD=true bash scripts/deploy_to_caprover_v2.sh
docker compose ps
docker exec itiyum-backend wget -q --spider http://localhost:3001/health
docker exec itiyum-backend node -e "require('./config/database').query('SELECT 1').then(() => process.exit(0)).catch(() => process.exit(1))"
curl -fsS --max-time 30 https://itiyum.com/ >/dev/null
curl -fsS --max-time 30 https://itiyum.com/api/public/stats >/dev/null
echo '✅ DEPLOYMENT COMPLETE: https://itiyum.com'
