# Security headers for the Angular app. Included in every location that sets its own
# add_header, because nginx drops server-level add_header directives in such blocks.
add_header X-Frame-Options "SAMEORIGIN" always;
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "camera=(), microphone=(), payment=(), usb=(), geolocation=(self)" always;
add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
add_header Cross-Origin-Opener-Policy "same-origin-allow-popups" always;
# Enforced: directives that cannot break the app but close common injection paths.
add_header Content-Security-Policy "object-src 'none'; base-uri 'self'; frame-ancestors 'self'; upgrade-insecure-requests" always;
# Full policy in report-only mode: watch the browser console in staging, add any missing
# origins, then move it into the enforced header above.
add_header Content-Security-Policy-Report-Only "default-src 'self'; script-src 'self' https://maps.googleapis.com https://maps.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self' wss: https://maps.googleapis.com https://ipapi.co https://api.country.is; frame-src 'self' https://www.google.com https://*.zapper.com; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self' https://*.zapper.com" always;
