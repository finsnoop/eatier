const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const dashboardErrors = require('../middleware/dashboard-errors');

function response() {
  const res = {
    statusCode: 200,
    set(name, value) { this[name] = value; },
    status(value) { this.statusCode = value; return this; },
    json(body) { this.body = body; }
  };
  dashboardErrors({}, res, () => {});
  return res;
}

test('keeps success payloads intact and redacts internal failures', () => {
  const res = response();
  const rows = [{ id: 'record' }];
  res.json(rows);
  assert.equal(res.body, rows);
  res.status(500).json({ error: 'SQL failure', details: 'private', stack: 'trace' });
  assert.deepEqual(res.body, { code: 'SERVICE_UNAVAILABLE', error: 'The service is temporarily unavailable.' });
  assert.match(res['Cache-Control'], /no-store/);
  res.status(400).json({ error: 'Invalid selection', details: 'Choose a placement' });
  assert.equal(res.body.details, 'Choose a placement');
  res.status(404).json({ code: 'BUSINESS_PROFILE_MISSING', error: 'Business not found' });
  assert.equal(res.body.code, 'BUSINESS_PROFILE_MISSING');
  res.status(404).json({ error: 'Review not found' });
  assert.equal(res.body.code, 'NOT_FOUND');
});

// Exercise the actual route callbacks without a database or HTTP server.
function routes(file, query) {
  const handlers = new Map();
  const auth = { authenticateToken() {}, requireBusinessOwner() {} };
  const router = {};
  for (const verb of ['get', 'post', 'delete', 'patch', 'put', 'use']) {
    router[verb] = (url, ...args) => handlers.set(verb + ' ' + url, args);
  }
  const imports = {
    express: { Router: () => router },
    '../config/database': { query },
    '../middleware/auth': auth,
    '../utils/businessCuisines': {},
    // Plan features: real pure helper, inert stubs for side effects
    '../utils/activeBusiness': require('../utils/activeBusiness'),
    '../middleware/featureGuard': { requireFeature: () => (req, res, next) => next() },
    '../services/webhookDispatcher': { dispatch() {} },
    '../services/loyaltyService': { recordVisit() {} },
    '../services/emailService': { sendMail: async () => ({ ok: true }) },
    '../utils/notificationHelper': { createNotification: async () => {} }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../routes/' + file), 'utf8'), {
    require: name => imports[name], module: {}, console
  });
  return { handlers, auth };
}

const user = { id: 'owner', tenant_id: 'tenant', role: 'business_owner' };
test('bad dates, ratings and pagination fail before a query', async () => {
  for (const [route, query] of [
    ['reviews', { rating: '6' }], ['reviews', { page: '0' }],
    ['bookings', { date_from: '2026-02-30' }], ['bookings', { limit: '1001' }],
    ['bookings', { date_from: '2026-04-02', date_to: '2026-04-01' }]
  ]) {
    const res = response();
    const file = route === 'reviews' ? 'business-owner' : 'business-owner-extended';
    const { handlers } = routes(file, () => assert.fail('unexpected query'));
    await handlers.get('get /' + route).at(-1)({ user, query }, res);
    assert.equal(res.statusCode, 400);
  }
});

test('booking count and rows use identical tenant, date and status filters', async () => {
  const calls = [];
  const { handlers } = routes('business-owner-extended', async (sql, args) => {
    calls.push([sql, Array.from(args)]);
    return { rows: [[{ id: 'venue' }], [{ id: 'one' }], [{ count: '1' }]][calls.length - 1] };
  });
  const res = response();
  const query = { date_from: '2026-02-01', date_to: '2026-02-28', status: 'pending', limit: '1' };
  await handlers.get('get /bookings').at(-1)({ user, query }, res);
  assert.deepEqual(calls[0][1], ['owner', 'tenant']);
  assert.deepEqual(calls[1][1].slice(0, -2), calls[2][1]);
  assert.deepEqual(calls[2][1], ['venue', 'tenant', 'pending', query.date_from, query.date_to]);
  assert.ok(calls[1][0].includes(calls[2][0].slice(calls[2][0].indexOf('WHERE'))));
  assert.equal(res.body.pagination.hasMore, false);
  const keys = Array.from(handlers.keys());
  assert.ok(keys.indexOf('get /bookings/calendar') < keys.indexOf('get /bookings/:id'));
});

test('activity log reads and writes use authentication', () => {
  const { handlers, auth } = routes('notifications');
  for (const verb of ['get', 'post']) {
    assert.equal(handlers.get(verb + ' /activity-log')[0], auth.authenticateToken);
  }
});

test('missing restaurant has a stable code and does not trigger a fallback lookup', async () => {
  for (const [file, route] of [
    ['business-owner', '/menu'], ['business-owner', '/reviews'],
    ['business-owner-extended', '/bookings']
  ]) {
    const calls = [];
    const { handlers } = routes(file, async (sql, args) => {
      calls.push(Array.from(args));
      return { rows: [] };
    });
    const res = response();
    await handlers.get('get ' + route).at(-1)({ user, query: {} }, res);
    assert.deepEqual(calls, [['owner', 'tenant']]);
    assert.equal(res.statusCode, 404);
    assert.equal(res.body.code, 'BUSINESS_PROFILE_MISSING');
    assert.equal(res.body.error, 'Business not found');
  }
});
