import { writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Generates the prerender route list from the backend sitemap so every real
 * restaurant, blog post and specialist page is server-rendered to static HTML.
 *
 * The backend URL is resolved from SSR_API_BASE_URL / API_BASE_URL (falling back
 * to the local backend). If it is unreachable the build still succeeds and only
 * the stable static pages are prerendered.
 *
 * Env:
 *   SSR_API_BASE_URL / API_BASE_URL  Base API URL (default http://localhost:3001/api)
 *   PRERENDER_MAX_ROUTES             Safety cap on generated routes (default 2000)
 */

const STATIC_ROUTES = [
  '/about',
  '/grow',
  '/help',
  '/faqs',
  '/contact',
  '/careers',
  '/accessibility',
  '/legal/terms',
  '/legal/privacy',
  '/legal/cookies',
  '/system-status'
];

// Data-driven listing pages keep being client-rendered (their content changes
// constantly and they run browser-only carousels). Prerendering them is not viable:
// they issue live API calls during SSR, so a backend that is unreachable or slow at
// build time makes the prerender hang and fail the build.
//
// Their DETAIL pages are still prerendered so social crawlers get per-item previews.
// That leaves the parent directory in the build output (e.g. dist/.../restaurants/)
// holding only the detail subdirectories and no index.html of its own, which makes
// nginx's "try_files $uri $uri/ /index.html" match that empty directory and answer
// 403 instead of the SPA shell. finalize-prerender.mjs therefore drops the CSR shell
// into any output directory that has no index.html, so the parent routes resolve.
const EXCLUDED_ROUTES = new Set([
  '/community',
  '/restaurants',
  '/specialists',
  '/blog'
]);

const apiBase = (process.env.SSR_API_BASE_URL || process.env.API_BASE_URL || 'http://localhost:3001/api')
  .trim()
  .replace(/\/+$/, '');
const maxRoutes = parseInt(process.env.PRERENDER_MAX_ROUTES || '2000', 10);

function extractRoutes(xml) {
  const routes = new Set();
  const locs = xml.matchAll(/<loc>([^<]+)<\/loc>/g);
  for (const [, loc] of locs) {
    try {
      const { pathname } = new URL(loc);
      // Reject encoded separators, control characters and nested escapes.
      if (/%(?:2f|5c)/i.test(pathname)) continue;
      let path = decodeURIComponent(pathname);
      if (!/^\/[\p{L}\p{N}._~/-]+$/u.test(path) || path.includes('//')) continue;
      if (path.length > 1) path = path.replace(/\/+$/, '');
      if (!path || path === '/') continue;
      routes.add(path);
    } catch {
      // Ignore malformed URLs
    }
  }
  return routes;
}

(async () => {
  const routes = new Set(STATIC_ROUTES);
  let source = 'static fallback';

  try {
    const response = await fetch(`${apiBase}/seo/sitemap.xml`, {
      signal: AbortSignal.timeout(8000),
      redirect: 'error'
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 5 * 1024 * 1024) throw new Error('Sitemap too large');
      chunks.push(chunk);
    }
    const xml = Buffer.concat(chunks).toString('utf8');
    for (const route of extractRoutes(xml)) {
      if (!EXCLUDED_ROUTES.has(route)) routes.add(route);
    }
    source = `${apiBase}/seo/sitemap.xml`;
  } catch (error) {
    console.warn(`[prerender-routes] Sitemap unavailable at ${apiBase} (${error.message}); using static routes only.`);
  }

  let list = Array.from(routes);
  if (Number.isFinite(maxRoutes) && maxRoutes > 0 && list.length > maxRoutes) {
    console.warn(`[prerender-routes] ${list.length} routes exceed PRERENDER_MAX_ROUTES=${maxRoutes}; keeping the first ${maxRoutes}.`);
    list = list.slice(0, maxRoutes);
  }

  const output = join(process.cwd(), 'prerender-routes.txt');
  const temp = `${output}.${process.pid}.tmp`;
  writeFileSync(temp, `${list.join('\n')}\n`, { flag: 'wx' });
  renameSync(temp, output);
  console.log(`[prerender-routes] Wrote ${list.length} routes (source: ${source}).`);
})();
