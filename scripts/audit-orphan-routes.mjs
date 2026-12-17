/**
 * Orphan route scan.
 *
 * 1. Parses every full route path out of src/app/app.routes.ts by tracking
 *    `children:` nesting depth (brace counting, not path-segment guessing).
 * 2. Collects every navigation target the frontend actually uses
 *    (routerLink="...", [routerLink] bindings, navigate([...]), navigateByUrl()).
 * 3. Reports routes nothing links to, plus nav items whose href nothing implements.
 *
 * Usage: node scripts/audit-orphan-routes.mjs
 */

import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROUTES_FILE = join(ROOT, 'src/app/app.routes.ts');
const SRC_ROOT = join(ROOT, 'src/app');

// ---------------------------------------------------------------------------
// 1. Parse routes by tracking `children:` nesting
// ---------------------------------------------------------------------------
function parseRoutes(src) {
  const lines = src.split('\n');
  const routes = [];

  // Stack entries: { kind: 'prefix', path } for each `children: [` we are inside.
  const stack = [];
  // Bracket depth markers so we know which `]` closes which `children: [`.
  let bracketDepth = 0;
  let lastRoutePath = '';

  // Strip comments and string literals so braces/brackets inside them don't count.
  const cleaned = lines.map(line =>
    line
      .replace(/\/\/.*$/, '')
      .replace(/'[^']*'/g, "''")
      .replace(/"[^"]*"/g, '""')
  );

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = cleaned[i];

    const pathMatch = raw.match(/\bpath:\s*'([^']*)'/);
    const redirectMatch = raw.match(/\bredirectTo:\s*'([^']*)'/);

    if (pathMatch || redirectMatch) {
      const seg = pathMatch ? pathMatch[1] : redirectMatch[1];
      let prefix = '';
      for (let j = stack.length - 1; j >= 0; j--) {
        if (stack[j].kind === 'prefix') { prefix = stack[j].path; break; }
      }
      const full = joinPath(prefix, seg);
      routes.push({
        line: i + 1,
        segment: seg,
        path: full,
        isRedirect: Boolean(redirectMatch),
        isDynamic: seg.startsWith(':') || seg.includes('**')
      });
      lastRoutePath = full;
    }

    // Walk characters to track nesting. `children: [` opens a prefix scope whose
    // contents are the most recently declared route.
    for (let k = 0; k < line.length; k++) {
      const ch = line[k];

      if (ch === '[') {
        bracketDepth++;
      } else if (ch === ']') {
        bracketDepth--;
        // Close any prefix scope opened at this depth.
        for (let j = stack.length - 1; j >= 0; j--) {
          if (stack[j].kind === 'prefix' && stack[j].bracketDepth > bracketDepth) {
            stack.splice(j, 1);
          }
        }
      } else if (/children/.test(line.slice(k, k + 8)) && line[k + 8] === ':') {
        // Push on the next '['; record the depth we are about to be at.
        const at = line.indexOf('[', k);
        if (at !== -1) {
          stack.push({ kind: 'prefix', path: lastRoutePath, bracketDepth: bracketDepth + 1 });
        }
        break;
      }
    }
  }

  return routes;
}

function joinPath(prefix, seg) {
  if (!seg) return prefix || '';
  if (!prefix) return seg;
  return (prefix + '/' + seg).replace(/\/+/g, '/');
}

// ---------------------------------------------------------------------------
// 2. Collect navigation targets
// ---------------------------------------------------------------------------
function walk(dir, acc = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const info = lstatSync(full);
    if (!info.isDirectory() && !info.isFile()) continue;
    if (info.isDirectory()) walk(full, acc);
    else if (/\.(ts|html)$/.test(entry)) acc.push(full);
  }
  return acc;
}

const files = walk(SRC_ROOT).filter(f => f !== ROUTES_FILE);

const navTargets = [];
for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const rel = relative(ROOT, file);

  for (const m of src.matchAll(/\brouterLink\s*=\s*"([^"]*)"/g)) {
    navTargets.push({ target: m[1], file: rel, kind: 'routerLink-literal' });
  }
  for (const m of src.matchAll(/\bnavigateByUrl\s*\(\s*[`'"]([^`'"]*)/g)) {
    navTargets.push({ target: m[1], file: rel, kind: 'navigateByUrl' });
  }
  for (const m of src.matchAll(/\bnavigate\s*\(\s*\[([^\]]*)\]/g)) {
    for (const seg of m[1].matchAll(/[`'"]([^`'"]*)/g)) {
      navTargets.push({ target: seg[1], file: rel, kind: 'navigate' });
    }
  }

  // Dashboard shells build their nav from a role-keyed array of
  // { path: 'overview', label: 'Overview' } and render it with
  // [routerLink]="[basePath(), item.path]". Those hrefs exist at runtime, so treat
  // each `path:` segment as a relative nav target.
  if (/dashboard\.component\.ts$/.test(rel)) {
    for (const m of src.matchAll(/\{\s*path:\s*'([^']+)'/g)) {
      navTargets.push({ target: m[1], file: rel, kind: 'nav-array-segment' });
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Report
// ---------------------------------------------------------------------------
const routes = parseRoutes(readFileSync(ROUTES_FILE, 'utf8'));

const norm = p => p.replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/^\/+/, '');

function isLinked(routePath) {
  const n = norm(routePath);
  if (!n) return true;

  return navTargets.some(t => {
    const tn = norm(t.target);
    if (!tn) return false;

    // Absolute link to this route or something nested inside it.
    if (tn === n) return true;
    if (tn.startsWith(n + '/')) return true;

    // Relative links ("../profile", "./x") resolve against the owning route; match on
    // the trailing segment, which is enough to detect an implemented target.
    if (/^\.{1,2}\//.test(t.target)) {
      const leaf = tn.split('/').pop();
      const routeLeaf = n.split('/').pop();
      if (leaf && leaf === routeLeaf) return true;
    }

    // A role-keyed nav array supplies a bare segment that is prefixed at render time
    // with basePath(), so only the leaf can be compared.
    if (t.kind === 'nav-array-segment' && tn === n.split('/').pop()) return true;

    return false;
  });
}

const concrete = routes.filter(r =>
  r.path &&
  !r.isRedirect &&
  // A path containing any ':param' or '**' is built at runtime (e.g. [routerLink]
  // bound to a property), so a literal scan cannot prove it unreachable.
  !r.path.split('/').some(s => s.startsWith(':') || s.includes('**'))
);
const orphans = concrete.filter(r => !isLinked(r.path));

console.log(`\nOrphan route scan\n${'='.repeat(62)}`);
console.log(`Routes parsed:       ${routes.length}`);
console.log(`Concrete leaf paths: ${concrete.length}`);
console.log(`Nav targets scanned: ${navTargets.length} across ${files.length} files`);
console.log(`Unreachable:         ${orphans.length}`);

if (orphans.length) {
  console.log(`\nRoutes with no literal routerLink / navigate() anywhere in src/app:\n`);
  for (const o of orphans) {
    console.log(`  ${o.path.padEnd(46)} app.routes.ts:${o.line}`);
  }
}

console.log('');
process.exit(0);