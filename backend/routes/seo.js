const express = require('express');
const pool = require('../config/database');

const router = express.Router();

/**
 * SEO routes.
 *
 * Hosts a dynamically generated sitemap built from real database records
 * (businesses, published blog posts and active specialists) plus the public
 * static pages. No hard-coded placeholder data.
 */

function isLoopback(hostname) {
  if (!hostname) return true;
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0' || h.endsWith('.localhost');
}

/**
 * Canonical base URL for absolute URLs (sitemap, share links).
 *
 * Prefers FRONTEND_URL / SITE_URL, but a loopback value is never a valid
 * canonical origin: a misconfigured container would otherwise publish
 * `http://localhost:4200/...` into the sitemap, which is a dead URL for every
 * crawler. When that happens we derive the origin from the incoming request
 * instead (nginx forwards Host and X-Forwarded-Proto), so the sitemap is correct
 * regardless of container env.
 */
function siteBaseUrl(req) {
  const raw = (process.env.FRONTEND_URL || process.env.SITE_URL || '').trim().replace(/\/+$/, '');

  if (raw) {
    try {
      if (!isLoopback(new URL(raw).hostname)) return raw;
    } catch {
      // Unparseable value: fall through to the request-derived origin.
    }
  }

  if (req) {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    if (host && !isLoopback(host.split(':')[0])) return `${proto}://${host}`;
  }

  return 'https://itiyum.com';
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toIsoDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function urlEntry(base, path, { lastmod, changefreq, priority } = {}) {
  const loc = `${base}${path}`;
  let entry = `  <url>\n    <loc>${escapeXml(encodeURI(loc))}</loc>\n`;
  const iso = toIsoDate(lastmod);
  if (iso) entry += `    <lastmod>${iso}</lastmod>\n`;
  if (changefreq) entry += `    <changefreq>${changefreq}</changefreq>\n`;
  if (priority) entry += `    <priority>${priority}</priority>\n`;
  entry += `  </url>\n`;
  return entry;
}

// Public static pages: path, changefreq, priority
const STATIC_PAGES = [
  ['/', 'daily', '1.0'],
  ['/restaurants', 'daily', '0.9'],
  ['/specialists', 'daily', '0.9'],
  ['/blog', 'daily', '0.9'],
  ['/about', 'monthly', '0.7'],
  ['/grow', 'monthly', '0.8'],
  ['/pricing', 'monthly', '0.8'],
  ['/community', 'weekly', '0.6'],
  ['/contact', 'yearly', '0.5'],
  ['/careers', 'monthly', '0.5'],
  ['/help', 'monthly', '0.4'],
  ['/faqs', 'monthly', '0.4'],
  ['/accessibility', 'yearly', '0.3'],
  ['/legal/terms', 'yearly', '0.3'],
  ['/legal/privacy', 'yearly', '0.3'],
  ['/legal/cookies', 'yearly', '0.3']
];

/**
 * GET /api/seo/sitemap.xml
 * Full sitemap index of every crawlable URL.
 */
router.get('/sitemap.xml', async (req, res) => {
  try {
    const base = siteBaseUrl(req);

    const [businessesResult, postsResult, specialistsResult] = await Promise.all([
      pool.query(`
        SELECT id, updated_at, created_at
        FROM public.businesses
        WHERE account_status IS DISTINCT FROM 'deleted'
        ORDER BY updated_at DESC NULLS LAST, created_at DESC
      `),
      pool.query(`
        SELECT slug, updated_at, published_at, created_at
        FROM public.blog_posts
        WHERE status = 'published'
        ORDER BY published_at DESC NULLS LAST, created_at DESC
      `),
      pool.query(`
        SELECT u.id, u.updated_at, u.created_at
        FROM public.users u
        JOIN user_roles ur ON u.id = ur.user_id
        JOIN roles r ON ur.role_id = r.id
        WHERE LOWER(r.name) = LOWER('Specialist')
          AND u.account_status = 'active'
        ORDER BY u.updated_at DESC NULLS LAST, u.created_at DESC
      `)
    ]);

    const staticEntries = STATIC_PAGES.map(([path, changefreq, priority]) =>
      urlEntry(base, path, { changefreq, priority })
    ).join('');

    const businessEntries = businessesResult.rows.map(b =>
      urlEntry(base, `/restaurants/${b.id}`, {
        lastmod: b.updated_at || b.created_at,
        changefreq: 'weekly',
        priority: '0.7'
      })
    ).join('');

    const postEntries = postsResult.rows.map(p =>
      urlEntry(base, `/blog/${encodeURIComponent(p.slug)}`, {
        lastmod: p.updated_at || p.published_at || p.created_at,
        changefreq: 'monthly',
        priority: '0.6'
      })
    ).join('');

    const specialistEntries = specialistsResult.rows.map(s =>
      urlEntry(base, `/specialists/${s.id}`, {
        lastmod: s.updated_at || s.created_at,
        changefreq: 'weekly',
        priority: '0.6'
      })
    ).join('');

    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      staticEntries +
      businessEntries +
      postEntries +
      specialistEntries +
      '</urlset>\n';

    res.type('application/xml');
    res.set('Cache-Control', 'public, max-age=3600');
    res.send(xml);
  } catch (error) {
    console.error('Error generating sitemap:', error);
    res.status(500).type('text/plain').send('Failed to generate sitemap');
  }
});

module.exports = router;
