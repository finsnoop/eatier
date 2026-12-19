#!/usr/bin/env bash
set -euo pipefail
set +x
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Read only non-secret deployment settings; never read a stored password.
if [[ -f .env ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
        line="${line%$'\r'}"
        key="${line%%=*}"
        case "$key" in CAPROVER_NAME|CAPROVER_APP|CAPROVER_URL|BACKEND_HOST|BACKEND_PORT) ;; *) continue ;; esac
        value="${line#*=}"
        value="${value%\"}"; value="${value#\"}"
        value="${value%\'}"; value="${value#\'}"
        if [[ -z "${!key:-}" ]]; then export "$key=$value"; fi
    done < .env
fi
CAPROVER_NAME="${CAPROVER_NAME:-aidoc-server}"
CAPROVER_APP="${CAPROVER_APP:-itiyum}"
CAPROVER_URL="${CAPROVER_URL:-https://captain.apps.datasqan.com}"
BACKEND_HOST="${BACKEND_HOST:-172.17.0.1}"
BACKEND_PORT="${BACKEND_PORT:-3001}"
command -v caprover >/dev/null
unset CAPROVER_PASSWORD
if [[ "${ITIYUM_SKIP_FRONTEND_BUILD:-false}" != true ]]; then
    rm -rf dist/itiyum
    npm run build
fi
test -f dist/itiyum/browser/index.html
cd dist/itiyum/browser
cat > Dockerfile <<'DOCKER'
FROM nginx:stable-alpine
COPY . /usr/share/nginx/html
COPY ./nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
DOCKER
cat > nginx.conf <<NGINX
server {
    listen 80;
    server_name localhost;
    client_max_body_size 50m;
    root /usr/share/nginx/html;
    index index.html index.htm;
    server_tokens off;
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header Permissions-Policy "camera=(), microphone=(), payment=(), usb=(), geolocation=(self)" always;
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header Content-Security-Policy "object-src 'none'; base-uri 'self'; frame-ancestors 'self'; upgrade-insecure-requests" always;
    add_header Content-Security-Policy-Report-Only "default-src 'self'; script-src 'self' https://maps.googleapis.com https://maps.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self' wss: https://maps.googleapis.com https://ipapi.co https://api.country.is; frame-src 'self' https://www.google.com https://*.zapper.com; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self' https://*.zapper.com" always;
    location / { try_files \$uri \$uri/ /index.html; }
    location = /sitemap.xml {
        proxy_pass http://${BACKEND_HOST}:${BACKEND_PORT}/api/seo/sitemap.xml;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 60s;
        proxy_connect_timeout 30s;
    }
    # WebSockets (the app connects to /api/socket.io/); must precede the /api/ block
    location ^~ /api/socket.io/ {
        proxy_pass http://${BACKEND_HOST}:${BACKEND_PORT};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 3600;
    }
    location ^~ /api/ {
        proxy_pass http://${BACKEND_HOST}:${BACKEND_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 300;
        proxy_connect_timeout 300;
    }
    location ^~ /uploads/ {
        proxy_pass http://${BACKEND_HOST}:${BACKEND_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 300;
        proxy_connect_timeout 300;
    }
    location /socket.io/ {
        proxy_pass http://${BACKEND_HOST}:${BACKEND_PORT};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
    }
    location ~* \.(?:ico|css|js|gif|jpe?g|png|woff2?|eot|ttf|svg|webp)\$ {
        expires 6M;
        access_log off;
        add_header Cache-Control "public";
        add_header X-Content-Type-Options "nosniff" always;
        add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    }
    gzip on;
    gzip_vary on;
    gzip_min_length 1024;
    gzip_types text/plain text/css application/json application/javascript text/xml application/xml;
}
NGINX
# Explicit CapRover build descriptor.
printf '%s\n' '{"schemaVersion":2,"dockerfilePath":"./Dockerfile"}' > captain-definition
TARBALL="$HOME/itiyum-frontend.tar.gz"
tar -czf "$TARBALL" ./*
echo "Deploying $CAPROVER_APP to $CAPROVER_URL"
# Isolate CLI credential storage to avoid collision with existing aidoc-server.
TEMP_HOME="$(mktemp -d)"
trap 'unset CAPROVER_PASSWORD; rm -rf -- "$TEMP_HOME"' EXIT
read -r -s -p 'Enter CapRover password: ' CAPROVER_PASSWORD </dev/tty
printf '\n'
[[ -n "$CAPROVER_PASSWORD" ]] || { echo 'Password cannot be empty' >&2; exit 1; }
HOME="$TEMP_HOME" caprover deploy --caproverUrl "$CAPROVER_URL" --caproverApp "$CAPROVER_APP" --caproverPassword "$CAPROVER_PASSWORD" --tarFile "$TARBALL"
unset CAPROVER_PASSWORD
echo '✅ Frontend deployment complete'
