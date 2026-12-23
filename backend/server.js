const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const cookieParser = require('cookie-parser');
const path = require('path');
const fs = require('fs');
const { detectCurrency } = require('./middleware/currencyMiddleware');

// Load environment variables only in development
// Production (Vercel) provides env vars directly
// Docker also provides env vars, so we don't override when running in Docker
const isProduction = process.env.NODE_ENV === 'production';
const isDocker = process.env.DB_HOST === 'postgres';  // Docker uses 'postgres' as hostname
if (!isProduction && !isDocker) {
  const envLocalPath = path.join(__dirname, '.env.local');
  const envPath = path.join(__dirname, '.env');

  // Try .env.local first, then .env (don't override existing env vars)
  if (fs.existsSync(envLocalPath)) {
    require('dotenv').config({ path: envLocalPath });
    console.log('💻 Loaded .env.local for development');
  } else if (fs.existsSync(envPath)) {
    require('dotenv').config({ path: envPath });
    console.log('💻 Loaded .env for development');
  }
} else if (isDocker) {
  console.log('🐳 Running in Docker mode - using container environment variables');
}

// SECURITY: refuse to start with a missing, short or well-known JWT secret. A guessable
// secret lets anyone forge an admin token. Example/placeholder values from the repo's
// compose files and templates are rejected outright.
(function assertSecrets() {
  const secret = process.env.JWT_SECRET || '';
  const known = /change[-_ ]?in[-_ ]?production|your[-_ ]?super[-_ ]?secret|^secret$|^changeme$|^test$/i;
  if (secret.length < 32 || known.test(secret)) {
    const msg = 'JWT_SECRET must be set to a random value of at least 32 characters (e.g. `openssl rand -hex 48`).';
    if (isProduction || process.env.ENFORCE_SECRETS === 'true') {
      console.error(`FATAL: ${msg}`);
      process.exit(1);
    }
    console.warn(`⚠️  ${msg} Continuing only because NODE_ENV is not production.`);
  }
})();

const app = express();
const server = require('http').createServer(app);
const PORT = process.env.PORT || 3001;

// Trust proxy - needed for proper IP detection behind nginx/load balancer
// nginx reaches the API over the Docker bridge (172.17.0.1), not loopback. If that hop
// is not trusted, every request appears to come from nginx's IP and the per-IP rate
// limits would throttle all users together. Private/link-local ranges are trusted;
// a direct connection from a public IP still cannot spoof X-Forwarded-For.
app.set('trust proxy', process.env.TRUSTED_PROXIES || 'loopback, linklocal, uniquelocal');
app.disable('x-powered-by');

// Initialize WebSocket (will be started when server starts)
const { initializeWebSocket } = require('./websocket/socketHandler');

// Security middleware. The API only serves JSON and user media, so the CSP is locked down.
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'none'"],
      imgSrc: ["'self'", 'data:'],
      mediaSrc: ["'self'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"]
    }
  },
  // Uploaded images/videos are embedded by the frontend, which may be on another origin.
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  hsts: isProduction ? { maxAge: 31536000, includeSubDomains: true, preload: false } : false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
}));

// CORS configuration for production (Vercel) and development
const allowedOrigins = new Set([
  'https://itiyum.com',
  'https://www.itiyum.com',
  'https://itiyum.vercel.app',
  'https://itiyum-michaelkateregga-3777s-projects.vercel.app',
  ...(!isProduction ? ['http://localhost:4200'] : []),
  ...(process.env.FRONTEND_URL || '').split(',').map(url => url.trim().replace(/\/+$/, '')).filter(Boolean)
]);

app.use(cors({
  origin(origin, callback) {
    callback(null, !origin || allowedOrigins.has(origin));
  },
  credentials: true
}));

// Rate limiting
// Signed-in requests count against the person, not the network: an office, a mobile carrier
// or a proxy can put many people behind one IP address, and they must not share one budget.
// Visitors who are not signed in are counted per IP address.
const rateLimitJwt = require('jsonwebtoken');
function rateLimitKey(req) {
  const auth = req.headers.authorization;
  const cookie = /(?:^|;\s*)access_token=([^;]+)/.exec(req.headers.cookie || '');
  const token = (typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : null)
    || (cookie ? decodeURIComponent(cookie[1]) : null);
  if (token && process.env.JWT_SECRET) {
    try {
      const d = rateLimitJwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
      if (d && d.userId && d.typ !== 'refresh') return `user:${d.userId}`;
    } catch (_) { /* expired or invalid: count by address */ }
  }
  return `ip:${req.ip}`;
}
const PRIVATE_IP = /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|127\.|::1$|::ffff:(10|127|192\.168|172\.(1[6-9]|2\d|3[01]))\.|f[cd]|fe80)/i;
let rateLimitLoggedAt = 0;
const limiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: parseInt(process.env.RATE_LIMIT_PER_MINUTE, 10) || 600,
  message: { error: 'Too many requests, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey,
  skip: (req) => req.path === '/health' || req.path === '/api/health' || req.path === '/api/ping',
  handler: (req, res, next, options) => {
    // At most one line a minute; never the full address. A "private" address here means the
    // proxy in front of the API is not passing visitors' real addresses (check X-Forwarded-For).
    if (Date.now() - rateLimitLoggedAt > 60000) {
      rateLimitLoggedAt = Date.now();
      const key = rateLimitKey(req);
      console.warn(`⚠️  Rate limit reached by a ${key.startsWith('user:') ? 'signed-in user' : 'visitor'}`
        + ` (address seen by the API: ${PRIVATE_IP.test(req.ip || '') ? 'PRIVATE (proxy address)' : 'public'}) on ${req.method} ${req.path}`);
    }
    res.status(options.statusCode).json(options.message);
  }
});

// Brute-force protection for credential endpoints. Login is limited per IP and,
// separately, per target email so one account cannot be attacked from many IPs.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.AUTH_RATE_LIMIT, 10) || 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait 15 minutes and try again.' }
});
const loginPerAccountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `login:${String(req.body?.email || '').trim().toLowerCase()}`,
  skip: (req) => !req.body?.email,
  message: { error: 'Too many sign-in attempts for this account. Please wait 15 minutes or reset your password.' }
});
// Public, billable ad tracking: cap event volume per IP (deduplication lives in the service)
const adTrackingLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests' }
});
const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' }
});
app.use([
  '/api/business-owner', '/api/notifications', '/api/business-ads',
  '/api/business', '/api/orders', '/api/wallet', '/api/specialist'
], require('./middleware/dashboard-errors'));
app.use(limiter);

// Body parsing middleware. Media goes through /api/uploads (multipart), so JSON bodies
// are small; 1mb (down from 50mb) closes a cheap memory DoS. The admin blog editor may
// embed images in article HTML, so it keeps a larger limit.
app.use('/api/admin/blog', express.json({ limit: '12mb' }));
app.use(express.json({
  limit: process.env.JSON_BODY_LIMIT || '1mb',
  // Gateway webhooks are signed over the exact bytes received.
  verify: (req, res, buf) => { if ((req.originalUrl || '').startsWith('/api/payments/webhooks/')) req.rawBody = buf; }
}));

// Reject inline base64 media in JSON: it bypasses the upload endpoint's file-type
// checks and bloats database rows that are then served to every visitor.
function findInlineMedia(value, depth = 0) {
  if (depth > 6 || value === null || value === undefined) return false;
  if (typeof value === 'string') return value.length > 4096 && /^data:[\w.+-]+\/[\w.+-]+;base64,/.test(value);
  if (Array.isArray(value)) return value.some(v => findInlineMedia(v, depth + 1));
  if (typeof value === 'object') return Object.values(value).some(v => findInlineMedia(v, depth + 1));
  return false;
}
app.use((req, res, next) => {
  if (!['POST', 'PUT', 'PATCH'].includes(req.method) || req.path.startsWith('/api/admin/blog')) return next();
  if (findInlineMedia(req.body)) {
    return res.status(400).json({
      error: 'Images must be uploaded first (POST /api/uploads/:category/single) and sent as a URL.',
      code: 'INLINE_MEDIA_REJECTED'
    });
  }
  next();
});
app.use(express.urlencoded({ extended: true, limit: '100kb', parameterLimit: 200 }));

// Cookie parsing middleware
app.use(cookieParser());

// SCALABILITY: clamp pagination for every route. Many list endpoints took `limit`
// straight from the query string, so ?limit=10000000 dumped whole tables in one request.
// Repeated parameters (?page=1&page=2) arrive as arrays and broke SQL parameter types.
app.use((req, res, next) => {
  const q = req.query || {};
  for (const key of Object.keys(q)) {
    if (Array.isArray(q[key]) && !key.endsWith('[]')) q[key] = q[key][q[key].length - 1];
  }
  for (const key of ['limit', 'pageSize', 'page_size', 'per_page']) {
    if (q[key] === undefined) continue;
    const n = parseInt(q[key], 10);
    q[key] = String(Number.isFinite(n) && n > 0 ? Math.min(n, 1000) : 20);
  }
  for (const key of ['page']) {
    if (q[key] === undefined) continue;
    const n = parseInt(q[key], 10);
    q[key] = String(Number.isFinite(n) && n > 0 ? Math.min(n, 100000) : 1);
  }
  if (q.offset !== undefined) {
    const n = parseInt(q.offset, 10);
    q.offset = String(Number.isFinite(n) && n >= 0 ? Math.min(n, 10000000) : 0);
  }
  next();
});

// CSRF protection for cookie-authenticated writes. The session lives in an httpOnly
// cookie, so a state-changing request must come from one of our own origins. Browsers
// always send Origin on cross-site POST/PUT/PATCH/DELETE; requests authenticated by an
// explicit Bearer token (API clients) and signed provider webhooks are not affected.
const CSRF_EXEMPT = [/^\/api\/payments\/zapper\/webhook/, /^\/api\/auth\/[a-z]+\/callback/];
app.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (!req.cookies?.access_token && !req.cookies?.refresh_token) return next();
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && /^Bearer [\w-]+\.[\w-]+\.[\w-]*$/.test(auth)) return next();
  if (CSRF_EXEMPT.some(rx => rx.test(req.path))) return next();

  const source = req.headers.origin || (() => {
    try { return req.headers.referer ? new URL(req.headers.referer).origin : null; } catch (_) { return 'invalid'; }
  })();
  if (!source) return next(); // same-origin navigation from old browsers / non-browser clients
  const sameHost = (() => { try { return new URL(source).host === req.headers.host; } catch (_) { return false; } })();
  if (sameHost || allowedOrigins.has(source)) return next();
  return res.status(403).json({ error: 'Request blocked: cross-site request', code: 'CSRF_REJECTED' });
});

// Credential endpoints (body must be parsed first so the per-account key can read the email)
app.use(['/api/auth/login', '/api/auth/register', '/api/auth/forgot-password', '/api/auth/reset-password'], authLimiter);
app.use('/api/auth/login', loginPerAccountLimiter);
app.use('/api/auth/refresh', refreshLimiter);
app.use(['/api/business-ads/track', '/api/ads-public/impressions', '/api/ads-public/clicks', '/api/ads/click',
  '/api/insights/track', '/api/industry-news'], (req, res, next) => (req.method === 'POST' ? adTrackingLimiter(req, res, next) : next()));

// Currency detection middleware (must be after body parser)
app.use(detectCurrency);

// Logging middleware. Query strings are dropped from the log line: they can carry
// emails, OAuth codes and other personal data.
morgan.token('path-only', (req) => (req.originalUrl || req.url).split('?')[0]);
app.use(morgan(':remote-addr - :method :path-only :status :res[content-length] - :response-time ms ":user-agent"'));

// Simple ping endpoint (no database required) - useful for debugging
app.get('/api/ping', (req, res) => {
  res.json({
    status: 'OK',
    message: 'Server is running',
    timestamp: new Date().toISOString()
  });
});

// Initialize Passport for OAuth
const passport = require('./config/passport');
app.use(passport.initialize());

// Import middleware
const checkMaintenanceMode = require('./middleware/maintenanceMode');

// Apply maintenance mode check (blocks non-admin users when maintenance mode is on)
app.use(checkMaintenanceMode);

// Import routes
const authRoutes = require('./routes/auth');
const oauthRoutes = require('./routes/oauth');
const userRoutes = require('./routes/users');
const userDataRoutes = require('./routes/user-data');
const businessRoutes = require('./routes/businesses');
const menuRoutes = require('./routes/menus');
const communityRoutes = require('./routes/community');
const insightsRoutes = require('./routes/insights');
const adsRoutes = require('./routes/ads');
const bookingsRoutes = require('./routes/bookings');
const bookingAvailabilityRoutes = require('./routes/booking-availability');
const inquiriesRoutes = require('./routes/inquiries');
const adminRoutes = require('./routes/admin');
const chatRoutes = require('./routes/chat');
const businessOwnerRoutes = require('./routes/business-owner');
const businessOwnerExtendedRoutes = require('./routes/business-owner-extended');
const integrationsRoutes = require('./routes/integrations');
const notificationsRoutes = require('./routes/notifications');
const searchRoutes = require('./routes/search');
const analyticsRoutes = require('./routes/analytics');
const businessAdsRoutes = require('./routes/business-ads');
const adsPublicRoutes = require('./routes/ads-public');
const publicStatsRoutes = require('./routes/public-stats');
const reviewsRoutes = require('./routes/reviews');
const specialistRoutes = require('./routes/specialist');
const specialistPortfolioRoutes = require('./routes/specialist-portfolio');
const publicSpecialistRoutes = require('./routes/public-specialist');
const catalogRoutes = require('./routes/catalog');
const uploadRoutes = require('./routes/uploads');
const favoritesRoutes = require('./routes/favorites');
const userPreferencesRoutes = require('./routes/user-preferences');
const ordersRoutes = require('./routes/orders');
const memberPromotionsRoutes = require('./routes/member-promotions');
const bookingIncentivesRoutes = require('./routes/booking-incentives');
const userWalletRoutes = require('./routes/user-wallet');
const socialRoutes = require('./routes/social');
const messagingRoutes = require('./routes/messaging');
const presenceRoutes = require('./routes/presence');
const pokesRoutes = require('./routes/pokes');
const recommendationsRoutes = require('./routes/recommendations');
const userSpecialistBookingsRoutes = require('./routes/user-specialist-bookings');
const blogRoutes = require('./routes/blog');
const adminBlogRoutes = require('./routes/admin-blog');
const industryNewsRoutes = require('./routes/industry-news');
const specialistReviewsRoutes = require('./routes/specialist-reviews');
// Paystack gateway router is intentionally NOT mounted: Itiyum's payment
// partner is Zapper. routes/payments.js and services/paystackService.js are
// retained (unmounted) so Paystack can be re-integrated later if required.
// const paymentsRoutes = require('./routes/payments');
const zapperRoutes = require('./routes/zapper');
const bankTransferRoutes = require('./routes/bank-transfer');
const guestPaymentsRoutes = require('./routes/guest-payments');
const apiAccessRoutes = require('./routes/api-access');
const webhooksRoutes = require('./routes/webhooks');
const subscriptionsRoutes = require('./routes/subscriptions');
const premiumListingsRoutes = require('./routes/premium-listings');
const cartRoutes = require('./routes/cart');
const checkoutRoutes = require('./routes/checkout');
const businessAnalyticsRoutes = require('./routes/business-analytics');
const systemStatusRoutes = require('./routes/system-status');
const avatarRoutes = require('./routes/avatar');
const monitoringRoutes = require('./routes/monitoring');
const seoRoutes = require('./routes/seo');

// Static file serving for uploads
// Served at both /uploads and /api/uploads so deployments that proxy /api to the
// backend can also serve avatar/story media (which prevents "broken" images).
// NOTE: These must come AFTER the upload routes to avoid conflicts
// app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
// app.use('/api/uploads', express.static(path.join(__dirname, 'uploads')));

// Health check endpoint
app.get('/health', async (req, res) => {
  try {
    const pool = require('./config/database');
    const health = await pool.healthCheck();
    
    if (health.healthy) {
      res.json({
        status: 'healthy',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        database: 'connected'
      });
    } else {
      res.status(503).json({
        status: 'unhealthy',
        timestamp: new Date().toISOString(),
        error: 'Database unavailable'
      });
    }
  } catch (error) {
    res.status(503).json({
      status: 'unhealthy',
      timestamp: new Date().toISOString(),
      error: 'Database unavailable'
    });
  }
});

// Migration status endpoint
const { authenticateToken, requireAdmin } = require('./middleware/auth');
app.get('/api/migrations/status', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { execFileSync } = require('node:child_process');
    const migrationScript = path.join(__dirname, 'scripts', 'db-migrate.js');
    
    if (!fs.existsSync(migrationScript)) {
      return res.status(404).json({ error: 'Migration script not found' });
    }
    
    const output = execFileSync(process.execPath, [migrationScript, 'status'], {
      encoding: 'utf8',
      stdio: 'pipe'
    });
    
    res.json(JSON.parse(output));
  } catch (error) {
    res.status(500).json({
      error: 'Failed to get migration status'
    });
  }
});

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/auth', oauthRoutes); // OAuth routes (Google, Facebook, GitHub, LinkedIn)
app.use('/api/users', userDataRoutes); // User stats, activity, favorites
app.use('/api/users', userRoutes); // User profile management
app.use('/api/discovery', require('./routes/discovery'));
app.use('/api/businesses', businessRoutes);
app.use('/api/menus', menuRoutes);
app.use('/api/reviews', reviewsRoutes);
app.use('/api/community', communityRoutes);
app.use('/api/insights', insightsRoutes);
app.use('/api/ads', adsRoutes);
app.use('/api/bookings', bookingsRoutes);
app.use('/api/booking-availability', bookingAvailabilityRoutes);
app.use('/api/inquiries', inquiriesRoutes);
app.use('/api/admin/finance', require('./routes/admin-finance')); // Payments, settlement, ledger, reconciliation
app.use('/api/admin/billing', require('./routes/admin-billing')); // plans, subscriptions, payments, support oversight
app.use('/api/admin', require('./routes/admin-management')); // must precede adminRoutes (specific paths first)
app.use('/api/admin', adminRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/business-owner/payments', require('./routes/merchant-payments')); // Merchant payment accounts and onboarding
app.use('/api/business-owner/billing', require('./routes/merchant-billing')); // Merchant invoices from Itiyum
app.use('/api/business-owner/revenue', require('./routes/merchant-revenue')); // Promotions, leads, booking deposits
app.use('/api/business-owner/delivery', require('./routes/merchant-delivery')); // Own drivers, delivery charges, tracking
app.use('/api/business-owner', require('./routes/business-plan-features')); // locations, orders, loyalty, brand, marketing
app.use('/api/business-owner', businessOwnerRoutes);
app.use('/api/business-owner', businessOwnerExtendedRoutes);
app.use('/api/integrations', integrationsRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/search', searchRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/business-ads', businessAdsRoutes);
app.use('/api/ads-public', adsPublicRoutes); // Public ad serving endpoints
app.use('/api/public', publicStatsRoutes); // Public statistics endpoint
app.use('/api/specialist', specialistRoutes); // Specialist dashboard endpoints
app.use('/api/specialist/portfolio', specialistPortfolioRoutes); // Specialist portfolio management
app.use('/api/public/specialists', publicSpecialistRoutes); // Public specialist discovery
app.use('/api/catalog', catalogRoutes); // Reference catalogs (cuisines, business types, price bands, countries)
app.use('/api/uploads', uploadRoutes); // File upload endpoints
// Static file serving for uploads - must come AFTER upload routes.
// Hardened: no directory index, no dotfiles, never sniffed or executed as a document.
const uploadStaticOptions = {
  index: false,
  dotfiles: 'deny',
  redirect: false,
  setHeaders(res) {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; sandbox");
    res.set('Cache-Control', 'public, max-age=86400');
  }
};
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), uploadStaticOptions));
app.use('/api/uploads', express.static(path.join(__dirname, 'uploads'), uploadStaticOptions));
app.use('/api/favorites', favoritesRoutes); // User favorites endpoints
app.use('/api/user-preferences', userPreferencesRoutes); // User preferences for personalization
app.use('/api/orders', ordersRoutes); // Order history and management
app.use('/api/cart', cartRoutes); // Shopping cart management
app.use('/api/checkout', checkoutRoutes); // Checkout and order creation
app.use('/api/member-promotions', memberPromotionsRoutes); // Member-only promotions
app.use('/api/booking-incentives', bookingIncentivesRoutes); // Booking discounts/cashback
app.use('/api/wallet', userWalletRoutes); // User wallet/cashback
app.use('/api/social', socialRoutes); // Social features (follow, activity feed)
app.use('/api/posts', require('./routes/posts')); // User posts, likes, comments
app.use('/api/stories', require('./routes/stories')); // Stories with 24h expiry
app.use('/api/messaging', messagingRoutes); // User-to-user messaging (Erlang-style actor model)
app.use('/api/presence', presenceRoutes); // Real-time user presence tracking
app.use('/api/pokes', pokesRoutes); // Poke/nudge feature
app.use('/api/recommendations', recommendationsRoutes); // Personalized recommendations
app.use('/api/user/specialist-bookings', userSpecialistBookingsRoutes); // User specialist booking history & testimonials
app.use('/api/blog', blogRoutes); // Public blog endpoints
app.use('/api/admin/blog', adminBlogRoutes); // Admin blog management
app.use('/api/industry-news', industryNewsRoutes); // Real-time industry news feed
app.use('/api/specialist-reviews', specialistReviewsRoutes); // Specialist reviews endpoints
// Paystack endpoints are disabled — Zapper is the payment partner.
// app.use('/api/payments', paymentsRoutes);
app.use('/api/payments/zapper', zapperRoutes); // Zapper Hosted Payment Page
app.use('/api/payments/bank', bankTransferRoutes); // Manual EFT / bank transfer
app.use('/api/payments/guest', guestPaymentsRoutes); // Guest payment processing
app.use('/api/payments', require('./routes/payments-core')); // Gateway layer: webhooks, return, status, methods
app.use('/api/promotions', require('./routes/promotions-public')); // Sponsored placements, clicks, lead requests
app.use('/api/delivery', require('./routes/delivery-public')); // Driver links and diner tracking
app.use('/api/api-access', apiAccessRoutes); // Enterprise API access (x-api-key)
app.use('/api/webhooks', webhooksRoutes); // Enterprise custom integrations/webhooks
app.use('/api/subscriptions', subscriptionsRoutes); // Subscription plans and management
app.use('/api/premium-listings', premiumListingsRoutes); // Premium listing purchases
app.use('/api/business', businessAnalyticsRoutes); // Business analytics dashboard
app.use('/api/system-status', systemStatusRoutes); // Public system status and health
app.use('/api/users', avatarRoutes); // Avatar upload and management
app.use('/api/monitoring', monitoringRoutes); // System monitoring and API usage tracking
app.use('/api/seo', seoRoutes); // SEO: dynamic sitemap.xml
app.use('/api/feedback', require('./routes/feedback')); // Platform feedback (stored, admin-reviewable)
{
  const { loyaltyRouter, marketingRouter, supportRouter } = require('./routes/plan-public');
  app.use('/api/loyalty', loyaltyRouter); // Loyalty stamp cards (diners)
  app.use('/api/marketing', marketingRouter); // Newsletter opt-in / unsubscribe
  app.use('/api/support', supportRouter); // Support tickets (priority on Professional+)
}
app.use('/api/v1', require('./routes/api-v1')); // Enterprise public API (x-api-key)
app.use('/api/devices', require('./routes/devices')); // Push tokens of the iOS / Android apps

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({
    error: 'Route not found',
    code: 'ROUTE_NOT_FOUND'
  });
});

// Global error handler. Details are logged server-side only: the current docker-compose
// deployment runs with NODE_ENV=development, so this must not depend on NODE_ENV.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  console.error('Request failed', req.method, (req.originalUrl || '').split('?')[0], status, err.message);

  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON in request body' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body too large' });
  }
  // Postgres: invalid input syntax (e.g. a malformed UUID in the URL) is a client error
  if (err.code === '22P02') {
    return res.status(400).json({ error: 'Invalid identifier' });
  }

  res.status(status).json({
    error: status < 500 && err.expose ? err.message : 'Internal server error'
  });
});

// Never let an unhandled rejection take the process down silently.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason && reason.message ? reason.message : reason);
});

// Start server only if not in serverless environment (Vercel)
if (!process.env.VERCEL) {
  // Run migrations automatically on startup
  const runMigrationsOnStartup = async () => {
    try {
      console.log('🔄 Running database migrations...');
      const { execFileSync } = require('node:child_process');
      const migrationScript = path.join(__dirname, 'scripts', 'db-migrate.js');
      
      if (fs.existsSync(migrationScript)) {
        const output = execFileSync(process.execPath, [migrationScript, 'run'], {
          encoding: 'utf8',
          stdio: 'pipe'
        });
        console.log(output);
      } else {
        console.warn('⚠️  Migration script not found, skipping auto-migration');
      }
    } catch (error) {
      console.error('❌ Auto-migration failed:', error.message);
      console.error('   Server will continue, but database may be out of sync');
    }
  };

  // Initialize WebSocket
  const io = initializeWebSocket(server);

  server.listen(PORT, async () => {
    console.log(`🚀 Server running on port ${PORT}`);
    console.log(`📱 Frontend URL: ${process.env.FRONTEND_URL || 'http://localhost:4200'}`);
    console.log(`🔗 API Base URL: http://localhost:${PORT}/api`);
    console.log(`🔌 WebSocket server initialized`);

    // Run migrations after server starts
    await runMigrationsOnStartup();

    // Subscription lifecycle: apply scheduled downgrades at period end, expire lapsed
    // plans, send renewal reminders. Advisory-locked, so safe with several instances.
    const runSubscriptionLifecycle = async () => {
      try {
        const summary = await require('./services/subscriptionBilling').runLifecycle();
        if (summary && (summary.applied || summary.expired || summary.reminded)) {
          console.log('🧾 Subscription lifecycle:', JSON.stringify(summary));
        }
      } catch (error) {
        console.error('⚠️  Subscription lifecycle failed:', error.message);
      }
    };
    runSubscriptionLifecycle();
    setInterval(runSubscriptionLifecycle, 10 * 60 * 1000).unref();

    // Billing: reminders, credit control and the monthly invoice run (hourly; each step is
    // idempotent and invoices are issued once per period), plus payment reconciliation.
    const runFinance = async () => {
      const lock = await require('./config/database').connect();
      try {
        const { rows: [l] } = await lock.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', ['finance-jobs']);
        if (!l.ok) return;
        try {
          require('./services/payments/purposes');
          const billingSummary = await require('./services/finance/billing').runDaily(new Date());
          const recon = await require('./services/finance/reconciliation').reconcile();
          const ads = await require('./services/revenue/advertising').runDaily();
          await require('./services/revenue/leads').expire();
          if (ads.started || ads.ended || ads.renewed) console.log('📣 Promotions:', JSON.stringify(ads));
          if (billingSummary.invoicing?.invoices || billingSummary.restricted || recon.settled) {
            console.log('💳 Finance jobs:', JSON.stringify({ billing: billingSummary, reconciliation: recon }));
          }
        } finally {
          await lock.query('SELECT pg_advisory_unlock(hashtext($1))', ['finance-jobs']);
        }
      } catch (error) {
        console.error('⚠️  Finance jobs failed:', error.message);
      } finally {
        lock.release();
      }
    };
    setTimeout(runFinance, 60 * 1000).unref();
    setInterval(runFinance, 60 * 60 * 1000).unref();

    // Push notifications to the iOS / Android apps (no-op without FCM / APNs credentials).
    try { require('./services/pushService').start(); } catch (error) { console.error('⚠️  Push worker failed to start:', error.message); }

    // Schedule periodic materialized view refresh (every 15 minutes)
    const refreshMaterializedViews = async () => {
      try {
        const { execFileSync } = require('node:child_process');
        const refreshScript = path.join(__dirname, 'scripts', 'refresh-materialized-views.js');
        
        if (fs.existsSync(refreshScript)) {
          execFileSync(process.execPath, [refreshScript], {
            encoding: 'utf8',
            stdio: 'pipe'
          });
        }
      } catch (error) {
        console.error('⚠️  Materialized view refresh failed:', error.message);
      }
    };

    // Initial refresh
    await refreshMaterializedViews();

    // Schedule every 15 minutes
    setInterval(refreshMaterializedViews, 15 * 60 * 1000);
    console.log('📊 Materialized view refresh scheduled (every 15 minutes)');

    // Schedule connection health monitoring (every 5 minutes)
    const checkConnectionHealth = async () => {
      try {
        const { execFileSync } = require('node:child_process');
        const monitorScript = path.join(__dirname, 'scripts', 'connection-monitor.js');
        
        if (fs.existsSync(monitorScript)) {
          const output = execFileSync(process.execPath, [monitorScript], {
            encoding: 'utf8',
            stdio: 'pipe'
          });
          // Only log warnings/errors, not every success
          if (output.includes('⚠️') || output.includes('❌')) {
            console.log(output.trim());
          }
        }
      } catch (error) {
        // Silent fail for monitoring - don't spam logs
      }
    };

    setInterval(checkConnectionHealth, 5 * 60 * 1000);
    console.log('🔍 Connection health monitoring scheduled (every 5 minutes)');

    // Reconcile the ad-space registry against ad_placements. Reported loudly rather than
    // thrown, so a registry/database mismatch can never stop the server booting, but it
    // cannot pass unnoticed either: an unknown position means a placement is being sold
    // that nothing can serve, and that is lost revenue.
    try {
      const { validateAdSpacesAgainstDb } = require('./services/adSpaceRegistry');
      const pool = require('./config/database');
      const report = await validateAdSpacesAgainstDb(pool);
      if (report.skipped) {
        console.warn(`⚠️  Ad-space registry check skipped: ${report.skipped}`);
      } else if (report.ok) {
        console.log('✅ Ad-space registry matches ad_placements');
      } else {
        console.error('❌ AD-SPACE REGISTRY MISMATCH');
        if (report.unknownPositions.length) {
          console.error(`   Sold in DB but no ad space will serve them: ${report.unknownPositions.join(', ')}`);
        }
        if (report.missingRows.length) {
          console.error(`   In registry but no ad_placements row: ${report.missingRows.join(', ')}`);
        }
      }
    } catch (err) {
      console.warn(`⚠️  Ad-space registry check could not run: ${err.message}`);
    }
  });
}

// Export for Vercel serverless
module.exports = app;
