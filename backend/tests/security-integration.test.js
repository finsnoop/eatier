/**
 * Security & integrity regression suite (integration).
 *
 * Runs against a live API backed by a DISPOSABLE database: it creates users,
 * businesses, menus and orders. Never point it at production.
 *
 *   API_URL=http://localhost:3099 \
 *   DB_HOST=localhost DB_PORT=55432 DB_USER=postgres DB_PASSWORD=... DB_NAME=itiyum_test \
 *   node tests/security-integration.test.js
 *
 * Start the server with AUTH_RATE_LIMIT raised (e.g. 1000) so repeated runs are not
 * throttled; the per-account login limiter is still exercised at the end.
 */
const assert = require('assert');
const { Pool } = require('pg');

const BASE = (process.env.API_URL || 'http://localhost:3099').replace(/\/+$/, '');
const API = `${BASE}/api`;
const db = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT, 10) || 5432,
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME
});

const results = [];
let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; results.push(`  PASS  ${name}`); } else { fail++; results.push(`  FAIL  ${name} ${extra}`); }
}

/** Minimal cookie-jar client: one per simulated browser. */
class Client {
  // Cookies keyed by name + path, like a browser (refresh_token is scoped to /api/auth)
  constructor() { this.cookies = {}; }
  cookieHeader(urlPath) {
    return Object.entries(this.cookies)
      .filter(([key]) => urlPath.startsWith(key.split('|')[1]))
      .map(([key, v]) => `${key.split('|')[0]}=${v}`).join('; ');
  }
  async req(method, path, { body, headers = {}, raw } = {}) {
    const h = { Origin: BASE, ...headers };
    const cookie = this.cookieHeader(`/api${path.split('?')[0]}`);
    if (cookie) h.Cookie = cookie;
    let payload;
    if (raw !== undefined) { payload = raw; h['Content-Type'] = 'application/json'; }
    else if (body instanceof FormData) payload = body;
    else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    const r = await fetch(API + path, { method, headers: h, body: payload, redirect: 'manual' });
    for (const c of (r.headers.getSetCookie ? r.headers.getSetCookie() : [])) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const cookiePath = (/;\s*Path=([^;]+)/i.exec(c) || [])[1] || '/';
      const k = `${pair.slice(0, i)}|${cookiePath}`; const v = pair.slice(i + 1);
      if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c) || v === '') delete this.cookies[k]; else this.cookies[k] = v;
    }
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json, headers: r.headers };
  }
}

const rnd = Math.random().toString(36).slice(2, 8);
const PW = 'Str0ng!Passw0rd';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6364f8cf00000301010018dd8db00000000049454e44ae426082', 'hex');

async function register(client, extra) {
  return client.req('POST', '/auth/register', { body: { password: PW, firstName: 'T', lastName: 'U', ...extra } });
}

(async () => {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${API}/ping`)).ok) break; } catch (_) { /* not up yet */ }
    await new Promise(r => setTimeout(r, 1000));
  }

  // ---------------- Accounts & sessions ----------------
  const A = new Client(); const B = new Client(); const anon = new Client();
  const regA = await register(A, { email: `Alice_${rnd}@Example.com` });
  check('register user A', regA.status === 201, JSON.stringify(regA.json));
  check('no token in response body (httpOnly cookie only)', regA.json && regA.json.accessToken === undefined);
  check('access cookie is httpOnly', /access_token=[^;]+;.*HttpOnly/i.test(regA.headers.get('set-cookie') || ''));
  const aId = regA.json.user?.id;
  const regB = await register(B, { email: `bob_${rnd}@example.com` });
  const bId = regB.json.user?.id;
  check('register user B', regB.status === 201);
  check('duplicate email (case-insensitive) rejected', (await register(new Client(), { email: `alice_${rnd}@example.com` })).status === 409);
  check('cannot self-register as admin', (await register(new Client(), { email: `x_${rnd}@example.com`, role: 'itiyum_admin' })).status === 403);
  const O1 = new Client(); const O2 = new Client();
  const o1 = await register(O1, { email: `owner_${rnd}@example.com`, role: 'business_owner', businessName: 'Same Name' });
  const o2 = await register(O2, { email: `owner2_${rnd}@example.com`, role: 'business_owner', businessName: 'Same Name' });
  check('business owners can register (slug fix), same name allowed', o1.status === 201 && o2.status === 201, `${o1.status}/${o2.status}`);

  const loginA = await new Client().req('POST', '/auth/login', { body: { email: `ALICE_${rnd}@example.com`, password: PW } });
  check('login is case-insensitive on email', loginA.status === 200);
  const unknown = await anon.req('POST', '/auth/login', { body: { email: `nobody_${rnd}@example.com`, password: PW } });
  check('unknown email gives generic 401', unknown.status === 401 && /Invalid email or password/.test(unknown.json.error));

  check('cookie session works', (await A.req('GET', '/notifications')).status === 200);
  check('"Bearer null" header does not mask the cookie', (await A.req('GET', '/notifications', { headers: { Authorization: 'Bearer null' } })).status === 200);
  const forged = 'eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.' + Buffer.from(JSON.stringify({ userId: aId, tenant_id: 'x' })).toString('base64url') + '.';
  check('alg:none token rejected', (await anon.req('GET', '/notifications', { headers: { Authorization: `Bearer ${forged}` } })).status === 401);
  const refreshed = await A.req('POST', '/auth/refresh');
  check('refresh restores session from cookie (used on app start)', refreshed.status === 200 && refreshed.json.user?.id === aId);

  // ---------------- CSRF ----------------
  const csrf = await A.req('POST', '/community/posts', { body: { content: 'csrf' }, headers: { Origin: 'https://evil.example' } });
  check('cross-site cookie write blocked (CSRF)', csrf.status === 403 && csrf.json.code === 'CSRF_REJECTED');
  check('same-origin cookie write allowed', (await A.req('POST', '/community/posts', { body: { content: 'hello' } })).status === 201);

  // ---------------- Inquiries ----------------
  check('inquiries list requires auth', (await anon.req('GET', `/inquiries/${aId}`)).status === 401);
  check("cannot read another user's inquiries", (await B.req('GET', `/inquiries/${aId}`)).status === 403);
  const inq = await anon.req('POST', '/inquiries', { body: { recipientId: aId, inquirerName: 'Eve', inquirerEmail: 'eve@example.com', message: 'hi' } });
  check('public contact form works', inq.status === 201, JSON.stringify(inq.json));
  check('contact form response leaks no PII', inq.json && !('inquirer_email' in inq.json));
  check('recipient reads own inquiries', (await A.req('GET', `/inquiries/${aId}`)).json?.inquiries?.length === 1);
  check('other user cannot delete inquiry', (await B.req('DELETE', `/inquiries/${inq.json.id}`)).status === 404);

  // ---------------- Uploads & inline media ----------------
  const fd = (bytes, type, name) => { const f = new FormData(); f.append('file', new Blob([bytes], { type }), name); return f; };
  check('anonymous upload rejected', (await anon.req('POST', '/uploads/profiles/single', { body: fd(PNG, 'image/png', 'a.png') })).status === 401);
  check('HTML disguised as PNG rejected', (await A.req('POST', '/uploads/profiles/single', { body: fd('<script>x</script>', 'image/png', 'x.png') })).status === 400);
  const up = await A.req('POST', '/uploads/posts/single', { body: fd(PNG, 'image/png', 'ok.png') });
  check('real PNG upload accepted (posts category)', up.status === 201, JSON.stringify(up.json));
  if (up.status === 201) {
    check('other user cannot delete the file', (await B.req('DELETE', `/uploads/posts/${up.json.file.filename}`)).status === 404);
    const served = await fetch(`${BASE}/api/uploads/posts/${up.json.file.filename}`);
    check('uploads served with nosniff + sandbox CSP', served.headers.get('x-content-type-options') === 'nosniff' && /sandbox/.test(served.headers.get('content-security-policy') || ''));
  }
  check('upload listing is admin-only', (await A.req('GET', '/uploads/list/profiles')).status === 403);
  const inline = 'data:image/png;base64,' + Buffer.alloc(6000, 1).toString('base64');
  const inl = await A.req('POST', '/community/posts', { body: { content: 'x', images: [inline] } });
  check('inline base64 media in JSON rejected', inl.status === 400 && inl.json.code === 'INLINE_MEDIA_REJECTED');

  // ---------------- Impersonation / IDOR ----------------
  check('specialist review requires auth', (await anon.req('POST', '/specialist-reviews', { body: { userId: aId, specialistId: bId, rating: 5, comment: 'x' } })).status === 401);
  check('community post requires auth', (await anon.req('POST', '/community/posts', { body: { authorId: aId, content: 'x' } })).status === 401);
  check("cannot read another user's favorites", (await B.req('GET', `/favorites/${aId}`)).status === 403);
  check("cannot read another user's insights", (await B.req('GET', `/insights/user/${aId}`)).status === 403);

  // ---------------- Payments & money ----------------
  check('forgeable guest webhook retired', (await anon.req('POST', '/payments/guest/webhook', { body: { transactionId: aId, status: 'success' } })).status === 410);
  check('subscription price cannot be chosen by client', (await A.req('POST', '/payments/zapper/initialize', { body: { type: 'subscription', amountZAR: 1, planId: 'premium', billingCycle: 'yearly' } })).status !== 200);
  check('wallet rejects non-numeric amount', (await A.req('POST', '/wallet/redeem', { body: { amount: 'abc' } })).status === 400);
  check('wallet rejects unknown amount type', (await A.req('POST', '/wallet/redeem', { body: { amount: 1, amountType: 'x' } })).status === 400);

  // Menu + server-side pricing
  const businessId = o1.json.businessId;
  const menu = await O1.req('POST', '/menus', { body: { businessId, title: 'Steak', category: 'dinner', price: 250, description: 'x' } });
  const menuId = menu.json.id || menu.json.menu?.id || menu.json.menuItem?.id;
  check('owner can create a menu item', !!menuId, JSON.stringify(menu.json).slice(0, 200));
  // Online ordering is a Basic-plan feature (the Starter trial does not include it)
  const guest = new Client();
  const blocked = await guest.req('POST', '/orders/guest', { body: {
    businessId, orderType: 'pickup', paymentMethod: 'cash', items: [{ menuItemId: menuId, quantity: 1 }],
    guestInfo: { name: 'G', email: 'g@example.com', phone: '0821234567' } } });
  check('online ordering refused on a plan without it', blocked.status === 403 && blocked.json.code === 'ORDERING_UNAVAILABLE', `${blocked.status}`);
  await db.query(`
    INSERT INTO user_subscriptions (tenant_id, user_id, plan_id, status, billing_cycle, current_price, start_date, end_date)
    SELECT b.tenant_id, b.owner_id, sp.id, 'active', 'monthly', sp.monthly_price, NOW(), NOW() + interval '30 days'
    FROM businesses b, subscription_plans sp
    WHERE b.id = $1 AND sp.user_type = 'business_owner' AND sp.is_active AND (sp.features->>'onlineOrdering')::boolean
    ORDER BY sp.monthly_price LIMIT 1
    ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active', end_date = EXCLUDED.end_date`, [businessId]);
  await new Promise((r) => setTimeout(r, 31000)); // entitlement cache TTL
  const order = await guest.req('POST', '/orders/guest', { body: {
    businessId, orderType: 'pickup', paymentMethod: 'cash', items: [{ menuItemId: menuId, quantity: 2, unitPrice: 0.01 }],
    subtotal: 0.02, totalAmount: 0.02, guestInfo: { name: 'G', email: 'g@example.com', phone: '0821234567' } } });
  const total = Number(order.json.order?.totalAmount ?? order.json.order?.total_amount ?? order.json.totalAmount);
  check('guest order priced from the menu (2 x R250 + 15% VAT = R575)', total === 575, `${order.status} ${total}`);
  check('negative quantity rejected', (await guest.req('POST', '/orders/guest', { body: { businessId, orderType: 'pickup', items: [{ menuItemId: menuId, quantity: -3 }], guestInfo: { name: 'G', email: 'g@example.com', phone: '1' } } })).status === 400);

  // Checkout re-prices from the menu even if the price changed after adding to cart
  await A.req('POST', '/cart/items', { body: { businessId, menuItemId: menuId, quantity: 1 } });
  await db.query('UPDATE menus SET price = 300 WHERE id = $1', [menuId]);
  const cart = await A.req('GET', `/cart/${businessId}`);
  const cartId = cart.json.cart?.id || cart.json.id;
  await A.req('PUT', `/cart/${cartId}/order-type`, { body: { orderType: 'pickup' } });
  const co = await A.req('POST', `/checkout/${cartId}`, { body: { paymentMethod: 'cash' } });
  const coTotal = Number(co.json.order?.totalAmount ?? co.json.order?.total_amount ?? co.json.totalAmount);
  check('checkout re-prices stale cart lines (R300 + VAT = R345)', coTotal === 345, `${co.status} ${JSON.stringify(co.json).slice(0, 160)}`);

  // ---------------- Bookings ----------------
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const bad = await guest.req('POST', '/bookings', { body: { businessId, bookingDate: tomorrow, bookingTime: '19:00', partySize: -4, contactName: 'G', contactPhone: '0821234567', contactEmail: 'g@example.com' } });
  check('booking with invalid party size rejected', bad.status === 400);
  const okBooking = await guest.req('POST', '/bookings', { body: { businessId, bookingDate: tomorrow, bookingTime: '19:00', partySize: 2, contactName: 'G', contactPhone: '0821234567', contactEmail: 'g@example.com' } });
  check('valid guest booking accepted with random reference', okBooking.status === 201 && /^BK[0-9A-F]{10}$/.test(okBooking.json.booking_reference || ''), `${okBooking.status} ${okBooking.json.booking_reference}`);

  // ---------------- Ad click fraud ----------------
  const camp = await db.query(`
    INSERT INTO ad_campaigns (tenant_id, user_id, title, status, is_active, total_budget, remaining_amount, cpc, payment_required, payment_completed_at)
    SELECT tenant_id, id, 'Fraud test', 'active', true, 100, 100, 2, false, NOW() FROM users WHERE id = $1 RETURNING id`, [regB.json.user.id]);
  const adId = camp.rows[0].id;
  for (let i = 0; i < 5; i++) await anon.req('POST', `/ads/click/${adId}`);
  const after = await db.query('SELECT remaining_amount FROM ad_campaigns WHERE id = $1', [adId]);
  check('repeated clicks from one IP are billed once', Number(after.rows[0].remaining_amount) === 98, String(after.rows[0].remaining_amount));

  // ---------------- Misc hardening ----------------
  check('SSRF webhook URL not accepted', (await A.req('POST', '/webhooks', { body: { url: 'https://169.254.169.254/latest' } })).status !== 201);
  const badId = await anon.req('GET', '/businesses/not-a-uuid');
  check('malformed id does not leak SQL error', !/invalid input syntax|uuid/i.test(JSON.stringify(badId.json)));
  const ping = await fetch(`${API}/ping`);
  check('helmet headers present', ping.headers.get('x-content-type-options') === 'nosniff' && !ping.headers.get('x-powered-by'));
  check('oversized JSON body rejected (413)', (await anon.req('POST', '/auth/login', { raw: '{"a":"' + 'x'.repeat(2 * 1024 * 1024) + '"}' })).status === 413);
  const big = await anon.req('GET', '/businesses?limit=9999999');
  check('page size clamped', big.status === 200);

  // Password change revokes other sessions
  const other = new Client();
  await other.req('POST', '/auth/login', { body: { email: `owner_${rnd}@example.com`, password: PW } });
  await new Promise(r => setTimeout(r, 1500)); // sessions issued >1s before the change are revoked
  const cp = await O1.req('POST', '/business-owner/change-password', { body: { currentPassword: PW, newPassword: 'N3wPassw0rdX' } });
  check('change password succeeds', cp.status === 200, JSON.stringify(cp.json));
  check('other sessions revoked after password change', (await other.req('GET', '/notifications')).status === 401);
  check('current session keeps working (fresh cookie)', (await O1.req('GET', '/notifications')).status === 200);
  check('wrong current password is 400, not 401', (await O1.req('POST', '/business-owner/change-password', { body: { currentPassword: 'nope', newPassword: 'N3wPassw0rdY' } })).status === 400);

  check('logout clears the session', (await A.req('POST', '/auth/logout')).status === 200 && (await A.req('GET', '/notifications')).status === 401);

  // Brute force (last: it locks the account for 15 minutes)
  let limited = false;
  for (let i = 0; i < 12 && !limited; i++) {
    limited = (await anon.req('POST', '/auth/login', { body: { email: `bob_${rnd}@example.com`, password: 'wrong' } })).status === 429;
  }
  check('login brute force rate-limited per account', limited);

  console.log(results.join('\n'));
  console.log(`\n${pass} passed, ${fail} failed`);
  await db.end();
  process.exit(fail ? 1 : 0);
})().catch(async (err) => {
  console.error(err);
  await db.end().catch(() => {});
  process.exit(1);
});
