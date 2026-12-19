// Unit tests for security utilities (no database or network needed except one DNS case).
// Run: node --test tests/security-utils.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(48);

const { encryptJson, decryptJson, isEncrypted } = require('../utils/secretBox');
const { validateAdContent } = require('../utils/adContent');
const { assertPublicHttpsUrl, isPublicAddress } = require('../utils/safeUrl');
const { priceItemsFromMenu, PricingError } = require('../utils/orderPricing');
const { extractToken } = require('../middleware/auth');

test('secretBox: round trip, legacy plaintext, tamper detection', () => {
  const enc = encryptJson({ access_token: 'abc', refresh_token: 'r' });
  assert.ok(isEncrypted(enc));
  assert.ok(!JSON.stringify(enc).includes('abc'));
  assert.equal(decryptJson(enc).access_token, 'abc');
  assert.equal(decryptJson({ access_token: 'legacy' }).access_token, 'legacy');
  const tampered = { ...enc, data: Buffer.from('nope').toString('base64') };
  assert.throws(() => decryptJson(tampered));
});

test('adContent: rejects javascript: links and inline media', () => {
  assert.equal(validateAdContent({ ctaUrl: 'https://example.com' }), null);
  assert.match(validateAdContent({ ctaUrl: 'javascript:alert(1)' }), /http/);
  assert.match(validateAdContent({ mediaUrls: ['data:image/png;base64,AAAA'] }), /uploaded media/);
  assert.equal(validateAdContent({ mediaUrls: ['/api/uploads/ads/x.png', 'https://cdn.example/a.jpg'] }), null);
  assert.match(validateAdContent({ title: 'x'.repeat(500) }), /at most/);
});

test('safeUrl: private, loopback, metadata and non-https targets are blocked', async () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.17.0.1', '192.168.1.1', '169.254.169.254', '::1', '::ffff:127.0.0.1']) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  assert.equal(isPublicAddress('8.8.8.8'), true);
  for (const u of ['http://example.com', 'https://127.0.0.1/', 'https://localhost/', 'https://postgres/', 'https://user:pw@example.com/', 'https://example.com:22/']) {
    await assert.rejects(assertPublicHttpsUrl(u), u);
  }
});

test('orderPricing: prices come from the menu, never the client', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const db = { query: async () => ({ rows: [{ id, title: 'Steak', description: null, price: '250.00' }] }) };
  const { lines, subtotal } = await priceItemsFromMenu(db, 'b', [{ menuItemId: id, quantity: 2, unitPrice: 0.01 }]);
  assert.equal(lines[0].unitPrice, 250);
  assert.equal(subtotal, 500);
  await assert.rejects(priceItemsFromMenu(db, 'b', [{ menuItemId: id, quantity: -1 }]), PricingError);
  await assert.rejects(priceItemsFromMenu(db, 'b', [{ menuItemId: id, quantity: 1.5 }]), PricingError);
  await assert.rejects(priceItemsFromMenu(db, 'b', [{ menuItemId: 'not-a-uuid', quantity: 1 }]), PricingError);
  const empty = { query: async () => ({ rows: [] }) };
  await assert.rejects(priceItemsFromMenu(empty, 'b', [{ menuItemId: id, quantity: 1 }]), /no longer available/);
});

test('auth: placeholder bearer headers fall back to the cookie', () => {
  const jwt = 'aaa.bbb.ccc';
  assert.equal(extractToken({ headers: { authorization: 'Bearer null' }, cookies: { access_token: jwt } }), jwt);
  assert.equal(extractToken({ headers: { authorization: 'Bearer undefined' }, cookies: {} }), null);
  assert.equal(extractToken({ headers: { authorization: `Bearer ${jwt}` }, cookies: {} }), jwt);
});
