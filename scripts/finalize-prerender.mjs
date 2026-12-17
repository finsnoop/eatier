import { constants, lstatSync, copyFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Post-build finalize for the prerendered (SSG) build.
 *
 * Angular emits the client-side shell as `index.csr.html` and writes the
 * prerendered HTML for the routes listed in `prerender-routes.txt` into their
 * own directories. Static hosts (nginx) fall back to `/index.html` for routes
 * that were not prerendered (e.g. `/restaurants/123`), so we make the CSR shell
 * available at that path. Prerendered routes are unaffected because nginx
 * resolves `$uri/` to their own `index.html` first.
 *
 * Listing routes are deliberately NOT prerendered (they render client-side and
 * make live API calls during SSR), but their detail routes are. That produces a
 * parent directory such as `restaurants/` that contains only the detail
 * subdirectories and no `index.html`. nginx's `try_files $uri $uri/ /index.html`
 * then matches that empty directory and returns 403 rather than falling through
 * to the SPA shell, so `/restaurants/`, `/blog/`, `/specialists/` and `/legal/`
 * were unreachable when opened directly (shared links, crawlers, refreshes).
 *
 * To close that off we copy the CSR shell into every output directory that does
 * not already have an `index.html`, so `$uri/` always resolves to something the
 * client-side router can take over.
 */
const browserDir = join(process.cwd(), 'dist', 'itiyum', 'browser');
const csrShell = join(browserDir, 'index.csr.html');
const fallback = join(browserDir, 'index.html');

// Directory trees that are not routed pages and must not receive a shell.
const NON_ROUTE_DIRS = new Set(['/assets']);

function isNonRoute(relative) {
  return [...NON_ROUTE_DIRS].some(dir => relative === dir || relative.startsWith(`${dir}/`));
}

if (!existsSync(browserDir)) {
  console.error(`[finalize-prerender] Build output not found at ${browserDir}`);
  process.exit(1);
}

if (!existsSync(csrShell)) {
  console.error('[finalize-prerender] index.csr.html not found; is prerendering enabled?');
  process.exit(1);
}

// Do not follow output links into files outside the build tree.
for (const target of ['dist', join('dist', 'itiyum'), browserDir, csrShell, fallback]) {
  const info = lstatSync(target, { throwIfNoEntry: false });
  if (info?.isSymbolicLink() || (info?.isFile() && info.nlink > 1)) {
    throw new Error('Unsafe link in prerender output');
  }
}
copyFileSync(csrShell, fallback);
console.log('[finalize-prerender] Wrote SPA fallback index.html from index.csr.html');

// Walk the output tree and give every routable directory a shell.
const shellsAdded = [];

/**
 * Give `dir` a CSR shell if it has no index.html of its own, then recurse.
 */
function ensureShell(dir, depth) {
  if (depth > 3) return;

  const relative = dir.slice(browserDir.length) || '/';

  if (isNonRoute(relative)) return;

  if (!existsSync(join(dir, 'index.html'))) {
    copyFileSync(csrShell, join(dir, 'index.html'), constants.COPYFILE_EXCL);
    shellsAdded.push(relative);
  }

  if (depth >= 3) return;

  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    ensureShell(join(dir, entry.name), depth + 1);
  }
}

for (const entry of readdirSync(browserDir, { withFileTypes: true })) {
  if (entry.isDirectory()) ensureShell(join(browserDir, entry.name), 1);
}

if (shellsAdded.length) {
  console.log(`[finalize-prerender] Added SPA shell to ${shellsAdded.length} route director${shellsAdded.length === 1 ? 'y' : 'ies'}: ${shellsAdded.join(', ')}`);
} else {
  console.log('[finalize-prerender] All route directories already have an index.html');
}
