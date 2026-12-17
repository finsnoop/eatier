/**
 * Business hours API mapping tests.
 *
 * The owner-facing Hours tab writes to the business_hours table, but /api/businesses used
 * to return only businesses.opens_at / closes_at - columns no owner screen ever writes.
 * The public Open/Closed badge was therefore reading a permanently-NULL pair of columns and
 * ignored whatever the owner had actually saved. These tests lock down the fix.
 *
 * Self-contained: stubs the pg pool, so no database or running server is required.
 *
 * Usage: node tests/business-hours-api.test.js
 */

const assert = require('assert');
const express = require('express');
const pool = require('../config/database');

const businessesRouter = require('../routes/businesses');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    // An async assertion that returns a rejected promise would otherwise look like a
    // pass, because `try` cannot see it.
    const result = fn();
    if (result && typeof result.then === 'function') {
      result.then(
        () => { passed++; console.log(`  PASS  ${name}`); },
        err => { failed++; console.error(`  FAIL  ${name}`); console.error(`        ${err.message}`); }
      );
      return;
    }
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.message}`);
  }
}

/** Serve one request against the real router with a canned pool. */
function request(routePath, rowsForQuery) {
  const originalQuery = pool.query;
  const calls = [];

  pool.query = async (text, params) => {
    calls.push({ text: String(text), params });
    for (const matcher of rowsForQuery) {
      if (matcher.match(text)) return { rows: matcher.rows };
    }
    return { rows: [] };
  };

  const app = express();
  app.use(express.json());
  app.use('/api/businesses', businessesRouter);

  const server = app.listen(0);

  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const url = `http://127.0.0.1:${port}${routePath}`;
    require('http')
      .get(url, res => {
        let body = '';
        res.on('data', c => (body += c));
        res.on('end', () => {
          server.close();
          pool.query = originalQuery;
          resolve({ status: res.statusCode, body: JSON.parse(body), calls });
        });
      })
      .on('error', err => {
        server.close();
        pool.query = originalQuery;
        reject(err);
      });
  });
}

const isBusinessListQuery = text => text.includes('FROM public.businesses');
const isHoursQuery = text => text.includes('FROM business_hours');

/** One business row as it comes back from the b.* select. */
function businessRow(overrides = {}) {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    owner_id: '22222222-2222-2222-2222-222222222222',
    owner_name: 'Test Owner',
    owner_email: 'owner@example.com',
    business_name: 'Test Kitchen',
    business_type: 'restaurant',
    cuisine_types: ['Italian'],
    email: 'owner@example.com',
    phone: '+256700000000',
    country: 'Uganda',
    address: '1 Test Road',
    sustainability_ethos: null,
    opens_at: null,
    closes_at: null,
    facilities: [],
    location_links: [],
    bio: null,
    profile_photos: [],
    background_image: null,
    account_status: 'active',
    price_range: 'moderate',
    average_rating: '4.5',
    total_reviews: 12,
    created_at: new Date('2024-01-01'),
    updated_at: new Date('2024-01-02'),
    ...overrides
  };
}

async function main() {
  console.log('\nbusiness-hours-api.test.js\n');

  // -------------------------------------------------------------------------
  // 1. Hours are returned, trimmed to HH:MM, in camelCase
  // -------------------------------------------------------------------------
  {
    const { status, body, calls } = await request('/api/businesses?page=1&limit=10', [
      {
        match: isBusinessListQuery,
        rows: [businessRow()]
      },
      {
        match: isHoursQuery,
        rows: [
          // pg returns TIME columns as 'HH:MM:SS'
          { business_id: '11111111-1111-1111-1111-111111111111', day_of_week: 0, open_time: '09:00:00', close_time: '17:00:00', is_closed: false },
          { business_id: '11111111-1111-1111-1111-111111111111', day_of_week: 6, open_time: null, close_time: null, is_closed: true }
        ]
      }
    ]);

    check('list endpoint returns 200', () => {
      assert.strictEqual(status, 200);
    });

    check('hours are returned on each business', () => {
      const biz = body.businesses[0];
      assert.ok(Array.isArray(biz.hours), 'hours should be an array');
      assert.strictEqual(biz.hours.length, 2);
    });

    check('hours use camelCase keys', () => {
      const [first] = body.businesses[0].hours;
      assert.strictEqual(first.dayOfWeek, 0);
      assert.ok('isClosed' in first, 'isClosed should be present');
      assert.ok(!('day_of_week' in first), 'raw snake_case day_of_week must not leak');
      assert.ok(!('is_closed' in first), 'raw snake_case is_closed must not leak');
    });

    check('TIME values are trimmed to HH:MM for <input type="time">', () => {
      const sunday = body.businesses[0].hours.find(h => h.dayOfWeek === 0);
      assert.strictEqual(sunday.openTime, '09:00');
      assert.strictEqual(sunday.closeTime, '17:00');
    });

    check('closed days carry isClosed with null times', () => {
      const saturday = body.businesses[0].hours.find(h => h.dayOfWeek === 6);
      assert.strictEqual(saturday.isClosed, true);
      assert.strictEqual(saturday.openTime, null);
      assert.strictEqual(saturday.closeTime, null);
    });

    check('hours are fetched in a single extra query, not one per business', () => {
      const hoursCalls = calls.filter(c => isHoursQuery(c.text));
      assert.strictEqual(hoursCalls.length, 1, 'expected exactly one business_hours query');
    });

    check('the hours query batches by business id', () => {
      const hoursCall = calls.find(c => isHoursQuery(c.text));
      assert.ok(
        hoursCall.text.includes('ANY($1'),
        'should batch with = ANY($1) instead of a per-business round trip'
      );
    });

    // -----------------------------------------------------------------------
    // 2. Rating / review columns survive the mapper
    // -----------------------------------------------------------------------
    check('averageRating is passed through as a number', () => {
      assert.strictEqual(body.businesses[0].averageRating, 4.5);
    });

    check('totalReviews is passed through', () => {
      assert.strictEqual(body.businesses[0].totalReviews, 12);
    });
  }

  // -------------------------------------------------------------------------
  // 3. A business with no hours rows gets null, not an empty array
  // -------------------------------------------------------------------------
  {
    const { status, body, calls } = await request('/api/businesses?page=1&limit=10', [
      { match: isBusinessListQuery, rows: [businessRow({ average_rating: null, total_reviews: 0 })] },
      { match: isHoursQuery, rows: [] }
    ]);

    check('no-hours business returns 200', () => {
      assert.strictEqual(status, 200);
    });

    check('hours is null when the owner never set them', () => {
      assert.strictEqual(body.businesses[0].hours, null);
    });

    check('a null average_rating becomes 0, not the string "null"', () => {
      assert.strictEqual(body.businesses[0].averageRating, 0);
      assert.strictEqual(body.businesses[0].totalReviews, 0);
    });
  }

  // -------------------------------------------------------------------------
  // 4. An empty result set must not query business_hours at all
  // -------------------------------------------------------------------------
  {
    const { status, body, calls } = await request('/api/businesses?page=1&limit=10', [
      { match: isBusinessListQuery, rows: [] }
    ]);

    check('empty page returns 200 with no businesses', () => {
      assert.strictEqual(status, 200);
      assert.deepStrictEqual(body.businesses, []);
    });

    check('empty page skips the business_hours query', () => {
      const hoursCalls = calls.filter(c => isHoursQuery(c.text));
      assert.strictEqual(hoursCalls.length, 0, 'should not query hours for an empty page');
    });
  }

  // -------------------------------------------------------------------------
  // 5. /:id uses the same shape as the list
  // -------------------------------------------------------------------------
  {
    const { status, body } = await request('/api/businesses/11111111-1111-1111-1111-111111111111', [
      { match: text => text.includes('FROM businesses b'), rows: [businessRow()] },
      {
        match: isHoursQuery,
        rows: [
          { business_id: '11111111-1111-1111-1111-111111111111', day_of_week: 3, open_time: '11:30:00', close_time: '23:00:00', is_closed: false }
        ]
      }
    ]);

    check('detail endpoint returns 200', () => {
      assert.strictEqual(status, 200);
    });

    check('detail hours match the list shape (camelCase, HH:MM)', () => {
      const hours = body.business.hours;
      assert.ok(Array.isArray(hours));
      assert.strictEqual(hours[0].dayOfWeek, 3);
      assert.strictEqual(hours[0].openTime, '11:30');
      assert.strictEqual(hours[0].closeTime, '23:00');
      assert.strictEqual(hours[0].isClosed, false);
    });

    check('detail hours is null when there are none', async () => {
      const empty = await request('/api/businesses/11111111-1111-1111-1111-111111111111', [
        { match: text => text.includes('FROM businesses b'), rows: [businessRow()] },
        { match: isHoursQuery, rows: [] }
      ]);
      assert.strictEqual(empty.body.business.hours, null);
    });

    check('detail endpoint also returns rating data', () => {
      assert.strictEqual(body.business.averageRating, 4.5);
      assert.strictEqual(body.business.totalReviews, 12);
    });
  }

  // Let any async assertions settle before printing the tally.
  await new Promise(resolve => setImmediate(resolve));

  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(err => {
  console.error('\nTest harness crashed:', err);
  process.exit(1);
});