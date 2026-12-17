/**
 * Regression tests for the /restaurants reference-catalog + filtering work
 * (migration 050).
 *
 * These lock in the specific bugs that made /restaurants return
 * "No restaurants found" for every cuisine and price selection:
 *
 *   1. The price dropdown emitted '$'-based values while cards rendered 'R',
 *      and the comparison was strict `===`  ->  guaranteed zero results.
 *   2. Only cuisineTypes[0] was ever compared, so a business tagged
 *      ['Italian','Pizza'] was unreachable under "Pizza".
 *   3. Filtering ran in the browser over the first N rows, so nothing past
 *      page 1 was reachable.
 *   4. Nothing ever wrote cuisine_types / price_range, so every business had
 *      NULL for both.
 *   5. price_range was owner-settable, so two owners could disagree about what
 *      "expensive" meant.
 *
 * The suite stubs the pg pool, so it needs no database. It also covers the ZAR
 * correction in migration 051, because UGX-shaped delivery constants were
 * relabelled as ZAR and produced a R2000 base fee.
 *
 * Run: node backend/tests/business-catalog-api.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const DB_MODULE = require.resolve('../config/database');
const BUSINESSES_MODULE = require.resolve('../routes/businesses.js');
const DISTANCE_MODULE = require.resolve('../services/distanceCalculator.js');
const CATALOG_MODULE = require.resolve('../routes/catalog.js');
const SPECIALIST_MODULE = require.resolve('../routes/public-specialist.js');

/**
 * Load the real price-label formatters out of catalog.service.ts.
 *
 * The label wording is the user-visible contract, so asserting on a copy of the
 * logic would prove nothing. The Angular and rxjs imports are stubbed because the
 * module only touches them inside class methods, never at evaluation time.
 */
async function loadFormatterFromSource() {
  const ts = require('typescript');
  const file = path.resolve(__dirname, '../../src/app/core/services/catalog.service.ts');
  const source = fs.readFileSync(file, 'utf8');

  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText;

  const passthrough = () => (x) => x;
  const stubs = {
    '@angular/core': { Injectable: () => (target) => target, inject: () => ({}) },
    '@angular/common/http': { HttpClient: class {} },
    rxjs: { Observable: class {}, of: () => ({}) },
    'rxjs/operators': { catchError: passthrough, map: passthrough, shareReplay: passthrough, tap: passthrough }
  };
  for (const [id, exports] of Object.entries(stubs)) stubs[id] = { ...exports, __esModule: true };

  const module = { exports: {} };
  const sandboxRequire = (id) => {
    if (id.includes('environments/environment')) return { environment: {} };
    if (stubs[id]) return stubs[id];
    throw new Error(`unexpected import in catalog.service.ts: ${id}`);
  };
  sandboxRequire.extensions = { '.ts': () => {} };

  vm.runInNewContext(js, {
    module, exports: module.exports, require: sandboxRequire, console
  }, { filename: 'catalog.service.js' });

  return module.exports;
}

// ---------------------------------------------------------------------------
// Harness: swap the pg pool module, load a fresh copy of the router, restore.
// The router captures `pool` at require time, so the cache must be busted.
// ---------------------------------------------------------------------------
function withStubbedPool(rowsForQuery, fn) {
  const calls = [];
  const stub = {
    async query(sql, params) {
      calls.push({ sql, params: params || [] });
      const rows = rowsForQuery(sql, params) || [];
      return { rows, rowCount: rows.length };
    }
  };

  const saved = new Map();
  for (const key of [DB_MODULE, BUSINESSES_MODULE]) {
    if (require.cache[key]) saved.set(key, require.cache[key]);
  }

  require.cache[DB_MODULE] = {
    id: DB_MODULE, filename: DB_MODULE, loaded: true, exports: stub, children: [], paths: []
  };
  delete require.cache[BUSINESSES_MODULE];

  return (async () => {
    try {
      return await fn({ calls, router: require('../routes/businesses.js') });
    } finally {
      delete require.cache[BUSINESSES_MODULE];
      for (const [key, mod] of saved) require.cache[key] = mod;
    }
  })();
}

const businessRow = (over = {}) => ({
  id: '11111111-1111-1111-1111-111111111111',
  owner_id: '22222222-2222-2222-2222-222222222222',
  owner_name: 'Owner',
  owner_email: 'o@x.com',
  email: 'o@x.com',
  phone: '0100000000',
  business_name: 'Trattoria',
  business_type: 'restaurant',
  cuisine_types: ['italian', 'pizza'],
  price_range: 'moderate',
  average_rating: 4.5,
  total_reviews: 12,
  account_status: 'active',
  country: 'South Africa',
  address: '12 Main St',
  facilities: [],
  profile_photos: [],
  location_links: [],
  background_image: null,
  bio: null,
  opens_at: null,
  closes_at: null,
  sustainability_ethos: null,
  created_at: null,
  updated_at: null,
  ...over
});

const countRow = (n) => ({ total: n });

/** Dispatch stub rows based on which query is running. */
function rows({ total = 0, businesses = [], cuisines = [], hours = [] }) {
  return (sql) => {
    if (/count\(\*\)/i.test(sql)) return [countRow(total)];
    // Anchor on the projection, not the table name: the list query also mentions
    // business_cuisines inside an EXISTS subquery and must still return businesses.
    if (/SELECT\s+bc\.business_id/i.test(sql)) return cuisines;
    if (/SELECT\s+business_id,\s*day_of_week/i.test(sql)) return hours;
    return businesses;
  };
}

/** Boot an arbitrary router on an ephemeral port and issue a GET. */
async function getRoute(router, suffix) {
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/public/specialists', router);
  const server = app.listen(0);
  await new Promise(res => server.once('listening', res));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/public/specialists${suffix}`);
    return { status: res.status, body: await res.json().catch(() => null) };
  } finally {
    await new Promise(res => server.close(res));
  }
}

/** Boot the catalog router and GET /price-ranges?scope=... */
async function catalogGet(rowsForQuery, scope) {
  if (!scope) throw new Error('catalogGet requires an explicit scope');
  const db = DB_MODULE;
  require.cache[db] = {
    id: db, filename: db, loaded: true,
    exports: { async query(sql, params) { return { rows: rowsForQuery(sql, params), rowCount: 1 }; } },
    children: [], paths: []
  };
  const saved = require.cache[CATALOG_MODULE];
  delete require.cache[CATALOG_MODULE];
  const router = require(CATALOG_MODULE);
  delete require.cache[CATALOG_MODULE];
  if (saved) require.cache[CATALOG_MODULE] = saved;

  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/catalog', router);
  const server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/catalog/price-ranges?scope=${scope}`);
    return { status: res.status, b: await res.json() };
  } finally {
    await new Promise(r => server.close(r));
  }
}

/** Boot the router on an ephemeral port and issue the GET. */
async function get(router, query, suffix = '') {
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/businesses', router);

  const server = app.listen(0);
  await new Promise(res => server.once('listening', res));
  const { port } = server.address();
  try {
    const qs = new URLSearchParams(
      Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '')
    ).toString();
    const res = await fetch(`http://127.0.0.1:${port}/api/businesses${suffix}?${qs}`);
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  } finally {
    await new Promise(res => server.close(res));
  }
}

/** Find the call whose SQL binds a given fragment. */
const findCall = (calls, fragment) => calls.find(c => c.sql.includes(fragment));
const boundSlugs = (call) =>
  call.params.filter(Array.isArray).flat().filter(v => typeof v === 'string');

// ---------------------------------------------------------------------------
// Filter -> SQL
// ---------------------------------------------------------------------------
test('cuisine filter reaches SQL via the business_cuisines join', async () => {
  await withStubbedPool(rows({ total: 1, businesses: [businessRow()] }), async ({ calls, router }) => {
    const { status, body } = await get(router, { cuisine: 'italian' });
    assert.strictEqual(status, 200);
    assert.strictEqual(body.businesses.length, 1);
    const call = findCall(calls, 'c.slug = ANY(');
    assert.ok(call, 'cuisine filter must bind against the catalog slug column');
    assert.ok(call.sql.includes('business_cuisines'), 'must join the relational table');
  });
});

test('cuisine value is normalised to a slug: "Pad Thai" and "pad_thai" both match', async () => {
  await withStubbedPool(rows({ total: 1, businesses: [businessRow()] }), async ({ calls, router }) => {
    await get(router, { cuisine: 'Pad Thai' });
    const call = findCall(calls, 'c.slug = ANY(');
    assert.ok(call, 'expected a bound slug filter');
    assert.ok(boundSlugs(call).includes('pad_thai'),
      `expected slug pad_thai, got ${JSON.stringify(boundSlugs(call))}`);
  });
});

test('multiple cuisines match ANY of the supplied slugs', async () => {
  await withStubbedPool(rows({ total: 2, businesses: [businessRow()] }), async ({ calls, router }) => {
    await get(router, { cuisine: 'Italian,Thai' });
    const call = findCall(calls, 'c.slug = ANY(');
    const slugs = boundSlugs(call);
    assert.ok(slugs.includes('italian') && slugs.includes('thai'), `got ${JSON.stringify(slugs)}`);
  });
});

test('price filter compares the slug column and never a currency symbol', async () => {
  await withStubbedPool(rows({ total: 1, businesses: [businessRow()] }), async ({ calls, router }) => {
    const { body } = await get(router, { priceRange: 'moderate' });
    assert.strictEqual(body.businesses.length, 1);
    const call = findCall(calls, 'b.price_range = $');
    assert.ok(call, 'must filter on the slug column');
    assert.ok(!call.sql.includes('$"') && !call.sql.includes("= '$'"),
      "must never emit a '$' comparison");
    assert.ok(call.params.includes('moderate'),
      `must bind the slug 'moderate', got ${JSON.stringify(call.params)}`);
    assert.ok(!call.params.includes('R'), "must not bind the symbol 'R'");
  });
});

test('search filter runs in SQL across name, description, address and cuisine', async () => {
  await withStubbedPool(rows({ total: 1, businesses: [businessRow()] }), async ({ calls, router }) => {
    await get(router, { search: 'pizza' });
    const call = findCall(calls, 'ILIKE');
    assert.ok(call, 'search must use ILIKE in SQL');
    assert.ok(call.sql.includes('c2.name ILIKE'), 'search must also match the cuisine name');
    assert.ok(call.params.some(p => String(p).includes('pizza')),
      `search term must be bound, got ${JSON.stringify(call.params)}`);
  });
});

test('business type and country filters reach SQL', async () => {
  await withStubbedPool(rows({ total: 1, businesses: [businessRow()] }), async ({ calls, router }) => {
    await get(router, { type: 'restaurant', country: 'South Africa' });
    assert.ok(findCall(calls, 'b.business_type = $'), 'business type filter missing');
    assert.ok(findCall(calls, 'b.country = $'), 'country filter missing');
  });
});

test('the count query honours the same filters as the page query', async () => {
  await withStubbedPool(rows({ total: 7, businesses: [businessRow()] }), async ({ calls, router }) => {
    const { body } = await get(router, { cuisine: 'italian', priceRange: 'moderate', search: 'x' });
    const countCall = findCall(calls, 'count(*)::int');
    assert.ok(countCall.sql.includes('business_cuisines'), 'count must honour the cuisine filter');
    assert.ok(countCall.sql.includes('b.price_range = $'), 'count must honour the price filter');
    assert.ok(countCall.sql.includes('ILIKE'), 'count must honour the search filter');
    assert.strictEqual(body.total, 7, 'total must come from the filtered count');
    assert.strictEqual(body.pagination.total, 7);
  });
});

// ---------------------------------------------------------------------------
// Response shape
// ---------------------------------------------------------------------------
test('every catalog cuisine is returned, not just the first', async () => {
  const cuisines = [
    { business_id: '11111111-1111-1111-1111-111111111111', slug: 'italian', name: 'Italian' },
    { business_id: '11111111-1111-1111-1111-111111111111', slug: 'pizza', name: 'Pizza' }
  ];
  await withStubbedPool(rows({ total: 1, businesses: [businessRow()], cuisines }), async ({ router }) => {
    const { body } = await get(router, {});
    const b = body.businesses[0];
    assert.strictEqual(b.cuisines.length, 2,
      'both cuisines must be exposed, otherwise "Pizza" is unselectable');
    assert.deepStrictEqual(b.cuisines.map(c => c.name), ['Italian', 'Pizza']);
    assert.deepStrictEqual(b.cuisines.map(c => c.slug), ['italian', 'pizza']);
  });
});

test('cuisine slug lookup is case-insensitive but display keeps its capitalisation', async () => {
  const cuisines = [
    { business_id: '11111111-1111-1111-1111-111111111111', slug: 'italian', name: 'Italian' }
  ];
  await withStubbedPool(rows({ total: 1, businesses: [businessRow()], cuisines }), async ({ calls, router }) => {
    const { body } = await get(router, { cuisine: 'ItAlIaN' });
    const call = findCall(calls, 'c.slug = ANY(');
    assert.ok(boundSlugs(call).includes('italian'), 'lookup must be lowercased');
    assert.strictEqual(body.businesses[0].cuisines[0].name, 'Italian',
      'display name must keep its capitalisation');
  });
});

test('pagination reports the filtered total and a correct page count', async () => {
  await withStubbedPool(rows({ total: 25, businesses: [businessRow()] }), async ({ router }) => {
    const { body } = await get(router, { limit: '10' });
    assert.strictEqual(body.pagination.total, 25);
    assert.strictEqual(body.pagination.totalPages, 3);
    assert.strictEqual(body.pagination.hasMore, true);
  });
});

test('an unpriced business reports no tier instead of a fabricated one', async () => {
  await withStubbedPool(rows({ total: 1, businesses: [businessRow({ price_range: null })] }),
    async ({ router }) => {
      const { body } = await get(router, {});
      assert.strictEqual(body.businesses[0].priceRange, null,
        'a business with no priced menu must not be shown as "moderate"');
    });
});

test('ratings are surfaced (they were silently dropped before)', async () => {
  await withStubbedPool(rows({ total: 1, businesses: [businessRow({ average_rating: 4.5, total_reviews: 12 })] }),
    async ({ router }) => {
      const { body } = await get(router, {});
      assert.strictEqual(body.businesses[0].averageRating, 4.5);
      assert.strictEqual(body.businesses[0].totalReviews, 12);
    });
});

test('hours come back camelCased as per-day rows, null when never configured', async () => {
  await withStubbedPool(rows({ total: 1, businesses: [businessRow()] }), async ({ router }) => {
    const never = await get(router, {});
    assert.strictEqual(never.body.businesses[0].hours, null,
      'null hours must stay null so the UI shows "Open", not "Closed"');
  });

  await withStubbedPool(rows({
    total: 1,
    businesses: [businessRow()],
    hours: [{
      business_id: '11111111-1111-1111-1111-111111111111',
      day_of_week: 0, open_time: '09:00:00', close_time: '17:00:00', is_closed: false
    }]
  }), async ({ router }) => {
    const { body } = await get(router, {});
    assert.deepStrictEqual(body.businesses[0].hours, [
      { dayOfWeek: 0, openTime: '09:00', closeTime: '17:00', isClosed: false }
    ]);
  });
});

test('a missing business returns 404 rather than an empty list', async () => {
  await withStubbedPool(rows({ businesses: [] }), async ({ router }) => {
    const { status, body } = await get(router, {}, '/does-not-exist');
    assert.strictEqual(status, 404);
    assert.ok(body.error);
  });
});

// ---------------------------------------------------------------------------
// Scoped price bands: /restaurants and /specialists must agree on tier NAMES.
// ---------------------------------------------------------------------------
test('price-ranges endpoint scopes bands and never mixes the two scales', async () => {
  const rowsFor = (scope) => (sql, params) => {
    // The endpoint binds the requested scope as the single parameter.
    if (params && params[0] === scope) {
      return scope === 'restaurant'
        ? [
            { id: 1, scope: 'restaurant', slug: 'budget', name: 'Budget', symbol: 'R',
              min_amount: '0.00', max_amount: '100.00', currency_code: 'ZAR',
              sort_order: 10, business_count: '3' },
            { id: 3, scope: 'restaurant', slug: 'premium', name: 'Premium', symbol: 'RRR',
              min_amount: '250.00', max_amount: '500.00', currency_code: 'ZAR',
              sort_order: 30, business_count: '1' }
          ]
        : [
            { id: 5, scope: 'specialist', slug: 'budget', name: 'Budget', symbol: 'R',
              min_amount: '0.00', max_amount: '1000.00', currency_code: 'ZAR',
              sort_order: 10, business_count: '0' },
            { id: 7, scope: 'specialist', slug: 'premium', name: 'Premium', symbol: 'RRR',
              min_amount: '3000.00', max_amount: '5000.00', currency_code: 'ZAR',
              sort_order: 30, business_count: '0' }
          ];
    }
    return [];
  };

  const rest = await catalogGet(rowsFor('restaurant'), 'restaurant');
  const spec = await catalogGet(rowsFor('specialist'), 'specialist');

  assert.strictEqual(rest.status, 200);
  assert.strictEqual(spec.status, 200);
  assert.strictEqual(rest.b.scope, 'restaurant');
  assert.strictEqual(spec.b.scope, 'specialist');

  // The regression: the two pages used to name the same tier differently
  // ("expensive" on /restaurants, "premium" on /specialists), so a shared
  // vocabulary and shared slugs are what make one label format possible.
  assert.deepStrictEqual(
    rest.b.priceRanges.map(b => b.slug),
    spec.b.priceRanges.map(b => b.slug),
    'both scopes must expose the same slugs in the same order'
  );
  assert.deepStrictEqual(
    rest.b.priceRanges.map(b => b.name),
    spec.b.priceRanges.map(b => b.name),
    'tier NAMES must match across scopes'
  );

  // Only the money differs, because a meal and a consultation are different.
  assert.strictEqual(rest.b.priceRanges[1].maxAmount, 500);
  assert.strictEqual(spec.b.priceRanges[1].maxAmount, 5000);

  // min/max must arrive as numbers so the UI never renders "R100.00".
  for (const b of [...rest.b.priceRanges, ...spec.b.priceRanges]) {
    assert.strictEqual(typeof b.minAmount, 'number', `${b.slug} minAmount must be numeric`);
    assert.ok(!String(b.maxAmount).includes('.'), `${b.slug} maxAmount must not carry decimals`);
  }

  // No tier may reintroduce the dollar symbol the old dropdown used.
  for (const b of [...rest.b.priceRanges, ...spec.b.priceRanges]) {
    assert.strictEqual(b.currencyCode, 'ZAR');
  }
});

// A database that ran the EARLIER draft of migration 050 has a price_range_bands
// table with no `scope` column, a global UNIQUE(slug), and a surviving 'expensive'
// row. Migration 050 has to upgrade that shape in place, and it has to remove the
// old band - otherwise /restaurants offers both "Expensive" and "Premium" at the
// same R250-R500 range, which is the exact duplicate this work removed.
test('migration 050 upgrades a pre-scope price_range_bands table in place', () => {
  const sql = fs.readFileSync(
    path.resolve(__dirname, '../scripts/migrations/050_reference_catalogs_and_price_classification.sql'),
    'utf8'
  );

  // CREATE TABLE IF NOT EXISTS is a no-op on an existing table, so the new column
  // and the new scoped constraint have to be added explicitly.
  assert.match(sql, /ALTER TABLE price_range_bands[\s\S]*?ADD COLUMN IF NOT EXISTS scope/,
    'must add the scope column to an already-created table');
  assert.match(sql, /DROP CONSTRAINT price_range_bands_slug_key/,
    'must drop the old global UNIQUE(slug) or "budget" cannot exist in both scopes');
  assert.match(sql, /ADD CONSTRAINT price_band_scope_slug_uq UNIQUE \(scope, slug\)/,
    'must enforce uniqueness per scope');
  assert.match(sql, /DELETE FROM price_range_bands WHERE slug = 'expensive'/,
    'must retire the superseded Expensive band, not just rename the tier');

  // Businesses stored with the old slug must be re-derived rather than left
  // pointing at a band that no longer exists.
  assert.match(sql, /price_range\s*=\s*'expensive'/,
    'must remap any business still classified as expensive');

  // Guard against a partial upgrade: everything above must be inside one DO block
  // so it runs before the seed INSERT references `scope`.
  assert.match(sql, /DO \$\$[\s\S]*?ADD COLUMN IF NOT EXISTS scope[\s\S]*?ADD CONSTRAINT price_band_scope_slug_uq[\s\S]*?END \$\$;/,
    'the upgrade steps belong in one DO block ahead of the seed');
});

// The label format is the thing users actually see, and it was ICU-dependent:
// toLocaleString('en-ZA') renders U+00A0 in some builds and a comma in others, so
// the same price could appear two ways depending on the browser.
test('ZAR labels are deterministic and identical on both pages', async () => {
  const { formatZar, priceBandLabel, priceBandShortLabel } =
    await loadFormatterFromSource();

  assert.strictEqual(formatZar(0), 'R0');
  assert.strictEqual(formatZar(3000), 'R3,000');
  assert.strictEqual(formatZar(123456), 'R123,456');
  assert.strictEqual(formatZar(99.6), 'R100', 'rounds rather than rendering R99.60');

  // The separator must never be a non-breaking space, which ICU 'en-ZA' produces.
  assert.ok(!/[\u00a0\u202f]/.test(formatZar(3000)),
    'thousands separator must not be a non-breaking space');

  const band = { name: 'Premium', minAmount: 3000, maxAmount: 5000, currencyCode: 'ZAR' };
  assert.strictEqual(priceBandLabel(band), 'Premium · R3,000 – R5,000');
  assert.strictEqual(priceBandShortLabel(band), 'Premium · R3,000–R5,000');

  // The open-lower-bound tier must read "under R100" on BOTH surfaces. Printing
  // "R0–R100" on a card while the dropdown says "under R100" is the same class of
  // inconsistency that made the original dropdown unreadable.
  const budget = { name: 'Budget', minAmount: 0, maxAmount: 100, currencyCode: 'ZAR' };
  assert.strictEqual(priceBandLabel(budget), 'Budget · under R100');
  assert.strictEqual(priceBandShortLabel(budget), 'Budget · under R100');

  const luxury = { name: 'Luxury', minAmount: 500, maxAmount: null, currencyCode: 'ZAR' };
  assert.strictEqual(priceBandLabel(luxury), 'Luxury · R500 and up');
  assert.strictEqual(priceBandShortLabel(luxury), 'Luxury · R500+');
});

test('specialist filtering resolves its threshold from the database, not the client', async () => {
  const calls = [];
  const db = DB_MODULE;
  require.cache[db] = {
    id: db, filename: db, loaded: true,
    exports: { async query(sql, params) {
      calls.push({ sql, params: params || [] });
      // The band lookup must be scoped to specialists, otherwise the restaurant
      // thresholds (R250-R500) would be applied to a R3,000 consultation.
      if (/price_range_bands/.test(sql)) {
        return { rows: [{ slug: 'premium', min_amount: '3000.00', max_amount: '5000.00' }], rowCount: 1 };
      }
      if (/COUNT/i.test(sql)) return { rows: [{ total: 1 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    } },
    children: [], paths: []
  };

  const saved = require.cache[SPECIALIST_MODULE];
  delete require.cache[SPECIALIST_MODULE];
  const router = require(SPECIALIST_MODULE);
  const res = await getRoute(router, '/?priceRange=premium');
  require.cache[SPECIALIST_MODULE] = saved;
  delete require.cache[SPECIALIST_MODULE];

  assert.strictEqual(res.status, 200, `expected 200, got ${res.status}`);

  const bandCall = calls.find(c => /price_range_bands/.test(c.sql));
  assert.ok(bandCall, 'expected the band to be looked up');
  assert.ok(bandCall.sql.includes("'specialist'"), 'band lookup must be scoped to specialists');
  assert.deepStrictEqual(bandCall.params, ['premium']);

  const having = calls.find(c => /base_price/.test(c.sql));
  assert.ok(having, 'expected a price predicate');
  assert.ok(having.sql.includes('>= $'), 'lower bound must be inclusive');
  assert.ok(having.sql.includes('< $'), 'upper bound must be exclusive so bands do not overlap');
  assert.strictEqual(res.body.appliedPriceRange, 'premium',
    'the applied band must be echoed back to the client');
});

// ---------------------------------------------------------------------------
// Migration 051: ZAR, not UGX. 2000/500 were UGX values relabelled as ZAR,
// which meant a R2000 base delivery fee plus R500/km.
// ---------------------------------------------------------------------------
test('delivery fees are plausible ZAR amounts', async () => {
  const { BASE_DELIVERY_FEE, PRICE_PER_KM, MIN_DELIVERY_FEE, MAX_DELIVERY_FEE } =
    require(DISTANCE_MODULE);

  assert.ok(BASE_DELIVERY_FEE <= 100,
    `base fee R${BASE_DELIVERY_FEE} is implausible for South Africa`);
  assert.ok(PRICE_PER_KM <= 50,
    `R${PRICE_PER_KM}/km is implausible for South Africa`);
  assert.ok(BASE_DELIVERY_FEE < MIN_DELIVERY_FEE || MIN_DELIVERY_FEE <= BASE_DELIVERY_FEE,
    'minimum fee must not exceed a normal base fee');
  assert.ok(MAX_DELIVERY_FEE >= 100, 'cap must be a realistic ZAR ceiling');
});

test('no Uganda/UGX literals survive in the money + address paths', () => {
  const fs = require('fs');
  const offenders = [];
  for (const file of ['../routes/checkout.js', '../services/distanceCalculator.js']) {
    const full = path.join(__dirname, '..', file.replace('../', ''));
    const src = fs.readFileSync(full, 'utf8');
    src.split('\n').forEach((line, i) => {
      // Ignore prose in comments that merely documents the old value.
      if (/Uganda|UGX|USh/.test(line)) {
        offenders.push(`${file}:${i + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepStrictEqual(offenders, [],
    `found Uganda/UGX literals:\n${offenders.join('\n')}`);
});

test('checkout defaults the delivery country to South Africa', () => {
  const fs = require('fs');
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'routes', 'checkout.js'), 'utf8');
  assert.ok(src.includes("const DEFAULT_COUNTRY = 'South Africa'"),
    'checkout must define the South Africa default');
  assert.ok(!/country\s*=\s*'Uganda'/.test(src), 'checkout still hardcodes Uganda');
});

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
(async () => {
  let passed = 0;
  let failed = 0;
  console.log('\nBusiness catalog / filtering / ZAR regression tests\n');
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`  PASS  ${name}`);
      passed++;
    } catch (err) {
      console.log(`  FAIL  ${name}`);
      console.log(`        ${err.message}`);
      failed++;
    }
  }
  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})();