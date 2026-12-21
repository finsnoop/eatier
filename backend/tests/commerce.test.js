/**
 * End-to-end test of the commerce and payments platform against a DISPOSABLE database,
 * with local stand-ins for Paystack and Zapper that record what Itiyum sends them.
 *
 *   DB_HOST=localhost DB_PORT=55439 DB_USER=postgres DB_PASSWORD=... DB_NAME=p \
 *   ADMIN_PASSWORD=... node tests/commerce.test.js
 *
 * Starts its own API on API_PORT (default 3097).
 */
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const { spawn } = require('child_process');
const { Pool } = require('pg');

const API_PORT = parseInt(process.env.API_PORT, 10) || 3097;
const API = `http://localhost:${API_PORT}/api`;
const PW = 'Str0ng!Passw0rd';
const RUN = Date.now().toString(36);
const PAYSTACK_SECRET = 'sk_test_' + crypto.randomBytes(12).toString('hex');
const db = new Pool({ host: process.env.DB_HOST || 'localhost', port: parseInt(process.env.DB_PORT, 10) || 5432,
  user: process.env.DB_USER || 'postgres', password: process.env.DB_PASSWORD, database: process.env.DB_NAME });

let pass = 0; let fail = 0;
const results = [];
function check(name, cond, extra) {
  if (cond) { pass++; results.push(`  ok   ${name}`); } else { fail++; results.push(`  FAIL ${name} ${extra !== undefined ? JSON.stringify(extra).slice(0, 400) : ''}`); }
  console.log(results[results.length - 1]);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round2 = (n) => Math.round(n * 100) / 100;
async function one(q, p) { return (await db.query(q, p)).rows[0]; }

// ------------------------------------------------------------------ fake Paystack
const paystack = { initialized: {}, refunds: [], subaccounts: [], charges: [] };
function json(res, status, body) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); }
const paystackServer = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    if (req.headers.authorization !== `Bearer ${PAYSTACK_SECRET}`) return json(res, 401, { status: false, message: 'Invalid key' });
    const body = raw ? JSON.parse(raw) : {};
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/bank') {
      return json(res, 200, { status: true, data: [{ name: 'Test Bank', code: '632005', slug: 'test-bank', active: true }] });
    }
    if (req.method === 'POST' && url.pathname === '/bank/validate') {
      const ok = body.account_number !== '0000000000';
      return json(res, 200, { status: true, data: { verified: ok, verificationMessage: ok ? 'Account verified' : 'No match', accountHolderMatch: ok, accountOpen: true } });
    }
    if (req.method === 'POST' && url.pathname === '/subaccount') {
      paystack.subaccounts.push(body);
      return json(res, 201, { status: true, data: { subaccount_code: `ACCT_${crypto.randomBytes(5).toString('hex')}`, account_name: body.business_name } });
    }
    if (req.method === 'PUT' && url.pathname.startsWith('/subaccount/')) {
      return json(res, 200, { status: true, data: { subaccount_code: url.pathname.split('/').pop() } });
    }
    if (req.method === 'POST' && url.pathname === '/transaction/initialize') {
      paystack.initialized[body.reference] = body;
      return json(res, 200, { status: true, data: { authorization_url: `https://checkout.paystack.test/${body.reference}`, access_code: 'ac', reference: body.reference } });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/transaction/verify/')) {
      const ref = decodeURIComponent(url.pathname.split('/').pop());
      const init = paystack.initialized[ref];
      if (!init) return json(res, 404, { status: false, message: 'Transaction reference not found' });
      return json(res, 200, { status: true, data: { status: 'success', reference: ref, amount: init.amount, currency: 'ZAR', paid_at: new Date().toISOString(), fees: 150, channel: 'card',
        authorization: { authorization_code: 'AUTH_test', reusable: true, brand: 'visa', last4: '4081', exp_month: '12', exp_year: '2030' }, customer: { email: init.email } } });
    }
    if (req.method === 'POST' && url.pathname === '/transaction/charge_authorization') {
      paystack.charges.push(body);
      return json(res, 200, { status: true, data: { status: 'success', reference: body.reference, amount: body.amount, currency: 'ZAR', paid_at: new Date().toISOString(), fees: 100 } });
    }
    if (req.method === 'POST' && url.pathname === '/refund') {
      paystack.refunds.push(body);
      return json(res, 200, { status: true, data: { id: 900 + paystack.refunds.length, status: 'pending', amount: body.amount } });
    }
    json(res, 404, { status: false, message: 'not found' });
  });
});

// ------------------------------------------------------------------ fake Zapper (restaurant's own account)
const zapper = { sessions: {} };
const zapperServer = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'POST' && url.pathname === '/api/v3.1/sessions') {
      const body = JSON.parse(raw);
      const sessionId = `sess_${crypto.randomBytes(4).toString('hex')}`;
      zapper.sessions[sessionId] = { body, merchantId: req.headers.merchantid, apiKey: req.headers['x-api-key'] };
      return json(res, 200, { status: 'Success', sessionId, redirectUrl: `https://pay.zapper.test/${sessionId}` });
    }
    if (req.method === 'GET' && url.pathname === '/api/v3.1/payments') {
      return json(res, 200, { status: 'Success', payments: [{ paymentStatus: 'Pending' }] });
    }
    json(res, 404, { status: 'Error' });
  });
});

// ------------------------------------------------------------------ API client
class Client {
  constructor() { this.cookies = {}; }
  async req(method, p, body, headers = {}) {
    const h = { Accept: 'application/json', ...headers };
    const c = Object.entries(this.cookies).filter(([k]) => (`/api${p}`).startsWith(k.split('|')[1])).map(([k, v]) => `${k.split('|')[0]}=${v}`).join('; ');
    if (c) h.Cookie = c;
    if (body !== undefined && typeof body !== 'string') h['Content-Type'] = 'application/json';
    const r = await fetch(API + p, { method, headers: h, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)), redirect: 'manual' });
    for (const sc of r.headers.getSetCookie()) {
      const [pair] = sc.split(';'); const i = pair.indexOf('=');
      const cp = (/;\s*Path=([^;]+)/i.exec(sc) || [])[1] || '/';
      const k = `${pair.slice(0, i)}|${cp}`; const v = pair.slice(i + 1);
      if (/Expires=Thu, 01 Jan 1970/i.test(sc) || !v) delete this.cookies[k]; else this.cookies[k] = v;
    }
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { status: r.status, json: j, location: r.headers.get('location') };
  }
}
async function account(email, extra = {}) {
  const c = new Client();
  await c.req('POST', '/auth/register', { email, password: PW, firstName: 'Comm', lastName: 'Tester', phone: '+27825550123', ...extra });
  const r = await c.req('POST', '/auth/login', { email, password: PW });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(r.json)}`);
  c.user = r.json.user;
  return c;
}
async function adminClient() {
  const c = new Client();
  const r = await c.req('POST', '/auth/login', { email: process.env.ADMIN_EMAIL || 'admin@itiyum.com', password: process.env.ADMIN_PASSWORD });
  if (r.status !== 200) throw new Error('admin login failed');
  return c;
}
function signPaystack(body) {
  const raw = JSON.stringify(body);
  return { raw, sig: crypto.createHmac('sha512', PAYSTACK_SECRET).update(raw).digest('hex') };
}
async function cartFor(diner, businessId, menuItemId, orderType = 'pickup', qty = 2) {
  await diner.req('POST', '/cart/items', { businessId, menuItemId, quantity: qty });
  const cart = (await diner.req('GET', `/cart/${businessId}`)).json.cart;
  await diner.req('PUT', `/cart/${cart.id}/order-type`, { orderType });
  return cart.id;
}

async function main() {
  await new Promise((r) => paystackServer.listen(0, r));
  await new Promise((r) => zapperServer.listen(0, r));
  const env = {
    ...process.env, PORT: String(API_PORT),
    JWT_SECRET: process.env.JWT_SECRET || 'commerce-test-secret-0123456789abcdef0123456789',
    AUTH_RATE_LIMIT: '100000', RATE_LIMIT_PER_MINUTE: '100000', LEAD_RATE_LIMIT: '1000',
    PAYSTACK_SECRET_KEY: PAYSTACK_SECRET, PAYSTACK_BASE_URL: `http://localhost:${paystackServer.address().port}`,
    ZAPPER_GATEWAY_URL: `http://localhost:${zapperServer.address().port}`,
    API_BASE_URL: `http://localhost:${API_PORT}/api`, FRONTEND_URL: 'https://web.itiyum.test'
  };
  const api = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let apiLog = '';
  api.stdout.on('data', (d) => { apiLog += d; });
  api.stderr.on('data', (d) => { apiLog += d; });
  try {
    for (let i = 0; i < 60 && !/Server running|listening|🚀/i.test(apiLog); i++) await sleep(500);
    await sleep(1000);
    const admin = await adminClient();

    // ---------------------------------------------------------- plans
    let r = await new Client().req('GET', '/subscriptions/plans?userType=business_owner');
    const plans = (r.json.plans || r.json.data || r.json || []).filter?.((p) => (p.user_type || p.userType) === 'business_owner') || [];
    const names = plans.map((p) => p.name);
    check('five merchant tiers are offered', ['Free', 'Starter', 'Pro', 'Business', 'Enterprise'].every((n) => names.includes(n)), names);

    // Owner whose venue is older than the 14-day trial: the Free plan.
    const owner = await account(`owner_${RUN}@commerce.test`, { role: 'business_owner', businessName: `Commerce Bistro ${RUN}` });
    const biz = await one('SELECT id FROM businesses WHERE owner_id = $1', [owner.user.id]);
    await db.query(`UPDATE businesses SET created_at = NOW() - INTERVAL '40 days' WHERE id = $1`, [biz.id]);
    await sleep(31000); // entitlement cache
    r = await owner.req('GET', '/subscriptions/me');
    check('no paid plan means the Free plan', r.json.entitlements?.status === 'free' && r.json.entitlements?.plan_name === 'Free', r.json.entitlements);
    check('Free plan commission is 5%', r.json.entitlements?.commission_rate === 5, r.json.entitlements?.commission_rate);
    r = await new Client().req('GET', `/businesses/${biz.id}`);
    check('Free venues take online orders (no longer paused)', r.json.business?.capabilities?.onlineOrdering === true, r.json.business?.capabilities);
    check('Free venues do not offer delivery', r.json.business?.capabilities?.delivery === false, r.json.business?.capabilities);

    // Menu
    const menu = await owner.req('POST', '/menus', { businessId: biz.id, title: 'Bunny chow', category: 'lunch', description: 'Quarter mutton bunny', price: 100 });
    const menuId = menu.json.id || menu.json.menu?.id || (await one('SELECT id FROM menus WHERE business_id = $1', [biz.id])).id;

    // ---------------------------------------------------------- no account connected: cash only
    const diner = await account(`diner_${RUN}@commerce.test`);
    r = await new Client().req('GET', `/payments/methods/${biz.id}`);
    check('unconnected restaurant: cash only', JSON.stringify(r.json.methods?.map((m) => m.id)) === '["cash"]', r.json);
    let cartId = await cartFor(diner, biz.id, menuId);
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'credit_card' });
    check('card payment refused until the restaurant connects an account', r.status === 409 && r.json.code === 'PAYMENT_METHOD_UNAVAILABLE', r.json);
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'cash' });
    check('cash order placed', r.status === 200 && r.json.order?.id, r.json);
    const cashOrder = r.json.order.id;
    let o = await one('SELECT commission_rate, commission_base, commission_amount, commission_mode, commission_status, status FROM orders WHERE id = $1', [cashOrder]);
    check('cash order: 5% of food value, deferred', parseFloat(o.commission_rate) === 5 && parseFloat(o.commission_base) === 200 && parseFloat(o.commission_amount) === 10 && o.commission_mode === 'deferred' && o.commission_status === 'pending', o);
    check('cash order confirmed at once', o.status === 'confirmed', o.status);

    // Delivery needs Starter or higher
    cartId = await cartFor(diner, biz.id, menuId, 'delivery', 1);
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'cash', deliveryAddress: { addressLine1: '1 Long St', city: 'Cape Town' } });
    check('delivery refused on the Free plan', r.status === 403 && r.json.code === 'DELIVERY_UNAVAILABLE', r.json);
    await diner.req('PUT', `/cart/${cartId}/order-type`, { orderType: 'pickup' });

    // Owner completes the cash order → commission accrues to the merchant's account
    for (const s of ['preparing', 'ready', 'completed']) await owner.req('PATCH', `/business-owner/orders/${cashOrder}/status`, { status: s });
    o = await one('SELECT commission_status FROM orders WHERE id = $1', [cashOrder]);
    check('completed cash order: commission accrued', o.commission_status === 'accrued', o);
    r = await owner.req('GET', '/business-owner/payments');
    check('merchant sees R10 owed to Itiyum', r.json.balanceOwed === 10, r.json.balanceOwed);

    // ---------------------------------------------------------- onboarding + Paystack
    r = await owner.req('POST', '/business-owner/payments/paystack', { bankCode: '632005', accountNumber: '1234567890', accountName: 'Commerce Bistro', documentType: 'businessRegistrationNumber', documentNumber: '2020/123456/07' });
    check('Paystack connection needs the merchant terms first', r.status === 409 && r.json.code === 'TERMS_REQUIRED', r.json);
    r = await owner.req('PUT', '/business-owner/payments/verification', { legalName: 'Commerce Bistro (Pty) Ltd', entityType: 'company', registrationNumber: '2020/123456/07', acceptTerms: true });
    check('business details and terms saved', r.status === 200 && r.json.termsAccepted === true, r.json);
    r = await owner.req('GET', '/business-owner/payments/banks');
    check('South African banks listed', r.json.banks?.[0]?.code === '632005', r.json);
    r = await owner.req('POST', '/business-owner/payments/paystack', { bankCode: '632005', accountNumber: '1234567890', accountName: 'Commerce Bistro', documentType: 'businessRegistrationNumber', documentNumber: '2020/123456/07' });
    check('verified account connects at once', r.status === 201 && r.json.account?.status === 'active' && r.json.account?.accountLast4 === '7890', r.json);
    check('subaccount created with 0% (fee set per payment)', paystack.subaccounts.at(-1)?.percentage_charge === 0 && paystack.subaccounts.at(-1)?.settlement_bank === '632005', paystack.subaccounts.at(-1));
    const subCode = (await one(`SELECT subaccount_code FROM merchant_payment_accounts WHERE business_id = $1 AND provider = 'paystack'`, [biz.id])).subaccount_code;
    r = await new Client().req('GET', `/payments/methods/${biz.id}`);
    check('diners can now pay by card or cash', JSON.stringify(r.json.methods?.map((m) => m.id)) === '["paystack","cash"]', r.json);

    // ---------------------------------------------------------- split checkout
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'paystack', returnTo: 'app' });
    check('card checkout returns the Paystack page', r.status === 200 && /checkout\.paystack\.test/.test(r.json.paymentUrl || ''), r.json);
    const paidOrder = r.json.order.id;
    const ref = r.json.reference;
    const init = paystack.initialized[ref];
    o = await one('SELECT total_amount, commission_amount, commission_mode FROM orders WHERE id = $1', [paidOrder]);
    check('payment goes to the restaurant subaccount', init?.subaccount === subCode && init?.bearer === 'subaccount', init);
    check('Itiyum fee split at source = 5% of food value, in cents', init?.transaction_charge === 500 && parseFloat(o.commission_amount) === 5 && o.commission_mode === 'split', { init, o });
    check('amount charged = order total, in cents', init?.amount === Math.round(parseFloat(o.total_amount) * 100) && init?.currency === 'ZAR', init);

    // Webhooks
    const clearingBefore = parseFloat((await one(`SELECT COALESCE(SUM(le.debit - le.credit), 0) AS bal FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.account_id WHERE la.code = 'clearing:paystack'`)).bal);
    const event = { event: 'charge.success', data: { id: `555${RUN}`, reference: ref, status: 'success', amount: init.amount, currency: 'ZAR', paid_at: new Date().toISOString(), fees: 150, customer: { email: diner.user.email } } };
    const forged = signPaystack(event);
    r = await new Client().req('POST', '/payments/webhooks/paystack', forged.raw, { 'Content-Type': 'application/json', 'x-paystack-signature': 'bad' });
    check('unsigned webhook rejected', r.status === 401, r.status);
    r = await new Client().req('POST', '/payments/webhooks/paystack', forged.raw, { 'Content-Type': 'application/json', 'x-paystack-signature': forged.sig });
    check('signed webhook accepted', r.status === 200, r.json);
    o = await one('SELECT status, payment_status, commission_status FROM orders WHERE id = $1', [paidOrder]);
    check('order paid and confirmed', o.payment_status === 'paid' && o.status === 'confirmed', o);
    check('commission collected at source', o.commission_status === 'collected', o);
    r = await new Client().req('POST', '/payments/webhooks/paystack', forged.raw, { 'Content-Type': 'application/json', 'x-paystack-signature': forged.sig });
    const events = await one(`SELECT COUNT(*)::int AS n FROM payment_events WHERE reference = $1`, [ref]);
    check('duplicate webhook stored once', r.status === 200 && events.n === 1, events);
    const clearing = await one(`SELECT COALESCE(SUM(le.debit - le.credit), 0) AS bal FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.account_id WHERE la.code = 'clearing:paystack'`);
    check('ledger: R5 commission in Paystack clearing', round2(parseFloat(clearing.bal) - clearingBefore) === 5, clearing);

    // Return from the gateway
    r = await new Client().req('GET', `/payments/return/${ref}`);
    check('app payers return to the app', r.status === 302 && r.location?.startsWith('itiyum://orders?reference=') && r.location.includes('status=success'), r.location);
    r = await new Client().req('GET', `/payments/status/${ref}`);
    check('status endpoint: succeeded', r.json.status === 'succeeded' && r.json.orderId === paidOrder, r.json);

    // Cancel a paid order → automatic refund + commission reversed
    await owner.req('PATCH', `/business-owner/orders/${paidOrder}/status`, { status: 'cancelled', reason: 'Out of stock' });
    const refund = paystack.refunds.at(-1);
    check('cancelling a paid order refunds it in full through Paystack', refund?.transaction === ref && refund?.amount === init.amount, refund);
    o = await one('SELECT payment_status, commission_status FROM orders WHERE id = $1', [paidOrder]);
    check('order refunded and commission reversed', o.payment_status === 'refunded' && o.commission_status === 'reversed', o);
    const clearing2 = await one(`SELECT COALESCE(SUM(le.debit - le.credit), 0) AS bal FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.account_id WHERE la.code = 'clearing:paystack'`);
    check('ledger: commission back to zero after the refund', round2(parseFloat(clearing2.bal) - clearingBefore) === 0, clearing2);

    // Web return path
    cartId = await cartFor(diner, biz.id, menuId, 'pickup', 1);
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'paystack' });
    const webRef = r.json.reference;
    r = await new Client().req('GET', `/payments/return/${webRef}`);
    check('web payers return to the order page', r.status === 302 && r.location?.startsWith('https://web.itiyum.test/order-confirmation/'), r.location);

    // ---------------------------------------------------------- restaurant's own Zapper
    r = await owner.req('POST', '/business-owner/payments/zapper', { merchantId: 'M123', siteId: 'S456', apiKey: 'zapper-site-key-123' });
    check('Zapper details saved for review', r.status === 201 && r.json.account?.status === 'pending', r.json);
    const stored = await one(`SELECT credentials_encrypted FROM merchant_payment_accounts WHERE business_id = $1 AND provider = 'zapper'`, [biz.id]);
    check('Zapper API key stored encrypted', stored.credentials_encrypted && !stored.credentials_encrypted.includes('zapper-site-key-123'));
    const pendingZ = (await admin.req('GET', '/admin/finance/merchant-accounts?status=pending')).json.accounts.find((a) => a.business_id === biz.id);
    r = await admin.req('POST', `/admin/finance/merchant-accounts/${pendingZ.id}/approve`, {});
    check('admin approves the Zapper account', r.json.account?.status === 'active', r.json);
    cartId = await cartFor(diner, biz.id, menuId, 'pickup', 1);
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'zapper' });
    check('Zapper checkout uses the restaurant\'s own merchant account', r.status === 200 && /pay\.zapper\.test/.test(r.json.paymentUrl || ''), r.json);
    const zRef = r.json.reference;
    const zOrder = r.json.order.id;
    const session = Object.entries(zapper.sessions).find(([, s]) => s.body.merchantOrderId === zRef);
    check('Zapper session created with the restaurant\'s credentials', session && session[1].merchantId === 'M123' && session[1].apiKey === 'zapper-site-key-123', session);
    o = await one('SELECT commission_mode, commission_amount FROM orders WHERE id = $1', [zOrder]);
    check('Zapper order commission is deferred (invoiced)', o.commission_mode === 'deferred' && parseFloat(o.commission_amount) === 5, o);
    const n = { sessionId: session[0], amount: session[1].body.amount, currencyISOCode: 'ZAR', merchantOrderId: zRef, paymentReference: `ZP${RUN}`, paymentStatus: 'Success', paymentUTCDate: new Date().toISOString(), userMessage: '' };
    n.signature = crypto.createHash('sha256').update(['zapper-site-key-123', n.sessionId, n.amount, n.currencyISOCode, n.merchantOrderId, n.paymentReference, n.paymentStatus, n.paymentUTCDate, n.userMessage].join('|')).digest('hex');
    r = await new Client().req('POST', `/payments/webhooks/zapper/${pendingZ.id}`, { ...n, signature: 'forged' });
    check('Zapper webhook with a wrong signature rejected', r.status === 401, r.status);
    r = await new Client().req('POST', `/payments/webhooks/zapper/${pendingZ.id}`, n);
    o = await one('SELECT payment_status FROM orders WHERE id = $1', [zOrder]);
    check('signed Zapper webhook marks the order paid', r.status === 200 && o.payment_status === 'paid', { r: r.json, o });

    // ---------------------------------------------------------- negotiated terms + credit control
    r = await admin.req('PATCH', `/admin/finance/merchants/${biz.id}`, { commissionRateOverride: 1.25, commissionNotes: 'Pilot' });
    await sleep(500);
    r = await owner.req('GET', '/business-owner/payments');
    check('negotiated commission overrides the plan', r.json.commission?.rate === 1.25 && r.json.commission?.source === 'negotiated', r.json.commission);
    await admin.req('PATCH', `/admin/finance/merchants/${biz.id}`, { restricted: true, restrictionReason: 'Invoice overdue' });
    cartId = await cartFor(diner, biz.id, menuId, 'pickup', 1);
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'cash' });
    check('restricted merchant cannot take new orders', r.status === 403 && r.json.code === 'ORDERS_RESTRICTED', r.json);
    await admin.req('PATCH', `/admin/finance/merchants/${biz.id}`, { restricted: false });
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'cash' });
    check('restriction lifted: orders flow again', r.status === 200, r.json);

    // ---------------------------------------------------------- billing
    // Complete the cash order placed after the restriction was lifted (commission 1.25% of R100).
    const lastCash = (await one(`SELECT id FROM orders WHERE business_id = $1 AND payment_method = 'cash' AND status = 'confirmed' ORDER BY created_at DESC LIMIT 1`, [biz.id])).id;
    for (const s of ['preparing', 'ready', 'completed']) await owner.req('PATCH', `/business-owner/orders/${lastCash}/status`, { status: s });
    // Zapper order (deferred commission R5) completes too.
    for (const s of ['confirmed', 'preparing', 'ready', 'completed']) await owner.req('PATCH', `/business-owner/orders/${zOrder}/status`, { status: s });
    // A paid plan that renews within the next 10 days is billed on the invoice.
    const starter = await one(`SELECT id FROM subscription_plans WHERE user_type = 'business_owner' AND name = 'Starter' AND is_active`);
    await db.query(`INSERT INTO user_subscriptions (tenant_id, user_id, plan_id, status, billing_cycle, current_price, start_date, end_date)
      SELECT tenant_id, id, $2, 'active', 'monthly', 49, NOW() - INTERVAL '25 days', NOW() + INTERVAL '5 days' FROM users WHERE id = $1
      ON CONFLICT (user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active', current_price = 49, billing_cycle = 'monthly',
        end_date = NOW() + INTERVAL '5 days', pending_plan_id = NULL`, [owner.user.id, starter.id]);
    r = await owner.req('GET', '/business-owner/billing');
    const notInvoiced = r.json.notYetInvoiced?.find((k) => k.kind === 'commission');
    check('fees waiting for the next invoice are shown', notInvoiced && notInvoiced.amount === 16.25, r.json.notYetInvoiced);
    const nextMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1, 8));
    r = await admin.req('POST', '/admin/finance/invoices/run', { asOf: nextMonth.toISOString(), force: true });
    check('monthly invoice run issues invoices', r.status === 200 && r.json.invoices >= 1 && r.json.renewals >= 1, r.json);
    r = await owner.req('GET', '/business-owner/billing');
    const inv1 = r.json.invoices?.[0];
    check('invoice = R16.25 commission + R49 Starter renewal', inv1 && inv1.total === 65.25 && inv1.status === 'issued', inv1);
    r = await owner.req('GET', `/business-owner/billing/invoices/${inv1.id}`);
    check('invoice lines grouped by kind', r.json.lines?.some((l) => l.kind === 'commission' && l.count === 3) && r.json.lines?.some((l) => l.kind === 'subscription'), r.json.lines);
    await admin.req('PUT', '/admin/finance/settings', { bank_details: 'Test Bank, Itiyum (Pty) Ltd, 62000000000, branch 250655' });
    r = await owner.req('GET', `/business-owner/billing/invoices/${inv1.id}/html`);
    check('unpaid invoice shows Itiyum\'s bank details and the reference for EFT', /62000000000/.test(r.json) && new RegExp(`Reference: <b>${inv1.invoice_number}`).test(r.json), String(r.json).slice(-400));
    check('printable invoice (no VAT until registered)', r.status === 200 && /<h1>Invoice<\/h1>/.test(r.json) && /ITY-\d{4}-\d{6}/.test(r.json) && !/Tax invoice/.test(r.json), String(r.json).slice(0, 200));
    r = await diner.req('GET', `/business-owner/billing/invoices/${inv1.id}`);
    check('diners cannot see merchant invoices', r.status === 403, r.status);

    r = await owner.req('POST', `/business-owner/billing/invoices/${inv1.id}/pay`, { saveCard: true });
    check('invoice payment page (Itiyum\'s own Paystack account, no split)', r.status === 201 && !paystack.initialized[r.json.reference]?.subaccount, r.json);
    const invRef = r.json.reference;
    const invEvent = { event: 'charge.success', data: { id: `inv${RUN}`, reference: invRef, status: 'success', amount: paystack.initialized[invRef].amount, currency: 'ZAR',
      paid_at: new Date().toISOString(), authorization: { authorization_code: 'AUTH_saved', reusable: true, brand: 'visa', last4: '4081', exp_month: '12', exp_year: '2030' } } };
    const signedInv = signPaystack(invEvent);
    await new Client().req('POST', '/payments/webhooks/paystack', signedInv.raw, { 'Content-Type': 'application/json', 'x-paystack-signature': signedInv.sig });
    r = await owner.req('GET', '/business-owner/billing');
    check('invoice paid, nothing owed', r.json.invoices?.[0]?.status === 'paid' && r.json.balanceOwed === 0, { inv: r.json.invoices?.[0], bal: r.json.balanceOwed });
    check('card saved for automatic payments', r.json.savedCard?.last4 === '4081', r.json.savedCard);
    const sub = await one('SELECT end_date FROM user_subscriptions WHERE user_id = $1', [owner.user.id]);
    check('paying the invoice renewed the plan for another month', new Date(sub.end_date) > new Date(Date.now() + 25 * 86400000), sub);

    // Next month: auto-charged to the saved card
    cartId = await cartFor(diner, biz.id, menuId, 'pickup', 4);
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'cash' });
    for (const s of ['preparing', 'ready', 'completed']) await owner.req('PATCH', `/business-owner/orders/${r.json.order.id}/status`, { status: s });
    const monthAfter = new Date(Date.UTC(nextMonth.getUTCFullYear(), nextMonth.getUTCMonth() + 1, 1, 8));
    const chargesBefore = paystack.charges.length;
    r = await admin.req('POST', '/admin/finance/invoices/run', { asOf: monthAfter.toISOString(), force: true });
    check('saved card charged automatically', r.json.autoCharged >= 1 && paystack.charges.length === chargesBefore + 1 && paystack.charges.at(-1).authorization_code === 'AUTH_saved', { run: r.json, charge: paystack.charges.at(-1) });
    r = await owner.req('GET', '/business-owner/billing');
    check('auto-charged invoice (R5 commission + R49 monthly renewal) is paid', r.json.invoices?.[0]?.status === 'paid' && r.json.invoices[0].total === 54, r.json.invoices?.[0]);

    // Credit control: no card, unpaid invoice, 31 days overdue → orders paused
    await owner.req('DELETE', '/business-owner/billing/card');
    cartId = await cartFor(diner, biz.id, menuId, 'pickup', 8);
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'cash' });
    for (const s of ['preparing', 'ready', 'completed']) await owner.req('PATCH', `/business-owner/orders/${r.json.order.id}/status`, { status: s });
    const third = new Date(Date.UTC(monthAfter.getUTCFullYear(), monthAfter.getUTCMonth() + 1, 1, 8));
    r = await admin.req('POST', '/admin/finance/invoices/run', { asOf: third.toISOString(), force: true });
    const inv3 = (await one(`SELECT * FROM merchant_invoices WHERE business_id = $1 ORDER BY created_at DESC LIMIT 1`, [biz.id]));
    check('without a card the invoice (R10 + R49 renewal) waits for payment', inv3.status === 'issued' && parseFloat(inv3.total) === 59, inv3);
    const late = new Date(new Date(inv3.due_date).getTime() + 31 * 86400000);
    r = await admin.req('POST', '/admin/finance/billing/daily', { asOf: late.toISOString() });
    const restrictedRow = await one('SELECT orders_restricted_at, orders_restricted_by FROM businesses WHERE id = $1', [biz.id]);
    check('31 days overdue: invoice overdue and online orders paused', r.json.overdue >= 1 && restrictedRow.orders_restricted_by === 'credit_control', { run: r.json, restrictedRow });
    cartId = await cartFor(diner, biz.id, menuId, 'pickup', 1);
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'cash' });
    check('paused merchant cannot take orders', r.status === 403 && r.json.code === 'ORDERS_RESTRICTED', r.json);
    r = await admin.req('GET', '/admin/finance/aging');
    check('aging report shows the overdue invoice', r.json.invoices?.some((i) => i.id === inv3.id), r.json.buckets);
    r = await admin.req('POST', `/admin/finance/invoices/${inv3.id}/mark-paid`, { amount: 20, reference: `EFT-part-${RUN}` });
    check('a part payment leaves the invoice open and orders paused', r.json.invoice?.status === 'partially_paid'
      && (await one('SELECT orders_restricted_at FROM businesses WHERE id = $1', [biz.id])).orders_restricted_at !== null, r.json.invoice?.status);
    r = await admin.req('POST', `/admin/finance/invoices/${inv3.id}/mark-paid`, { amount: 39, reference: `EFT-${RUN}` });
    check('EFT recorded by admin pays the invoice', r.json.invoice?.status === 'paid', r.json);
    const lifted = await one('SELECT orders_restricted_at FROM businesses WHERE id = $1', [biz.id]);
    check('paying lifts the pause automatically', lifted.orders_restricted_at === null, lifted);
    r = await admin.req('POST', `/admin/finance/invoices/${inv3.id}/mark-paid`, { amount: 39, reference: `EFT-${RUN}` });
    check('the same bank payment cannot be recorded twice', r.json.duplicate === true, r.json);

    // ---------------------------------------------------------- reservations revenue (Free venue)
    const owner2 = await account(`owner2_${RUN}@commerce.test`, { role: 'business_owner', businessName: `Durban Curry House ${RUN}` });
    const biz2 = await one('SELECT id FROM businesses WHERE owner_id = $1', [owner2.user.id]);
    const CITY = `Durban${RUN}`;
    await db.query(`UPDATE businesses SET created_at = NOW() - INTERVAL '40 days', city = $2, business_type = 'restaurant' WHERE id = $1`, [biz2.id, CITY]);
    await sleep(31000); // entitlement cache
    r = await owner2.req('GET', '/business-owner/revenue/reservations/usage');
    check('Free venue: 20 online bookings a month', r.json.limit === 20 && r.json.used === 0, r.json);
    const dayAhead = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const bookingBody = (extra = {}) => ({ businessId: biz2.id, bookingDate: dayAhead(10), bookingTime: '19:00', partySize: 2, contactName: 'Diner Test',
      contactPhone: '+27825550123', contactEmail: diner.user.email, ...extra });
    r = await diner.req('POST', '/bookings', bookingBody());
    check('booking accepted on Free', r.status === 201 && r.json.id, r.json);
    const freeBooking = r.json.id;
    await owner2.req('PATCH', `/bookings/${freeBooking}/status`, { status: 'confirmed' });
    let fee = await one(`SELECT amount FROM billable_items WHERE idempotency_key = $1`, [`booking_fee:${freeBooking}`]);
    check('confirmed booking on Free adds the R4 booking fee to the invoice', fee && parseFloat(fee.amount) === 4, fee);
    await owner2.req('PATCH', `/bookings/${freeBooking}/status`, { status: 'completed' });
    const feeCount = await one(`SELECT COUNT(*)::int AS n FROM billable_items WHERE source_id = $1 AND kind = 'booking_fee'`, [freeBooking]);
    check('booking fee charged once even when completed later', feeCount.n === 1, feeCount);
    // Fill the month's allowance directly, then the next online booking is refused.
    await db.query(`INSERT INTO bookings (tenant_id, business_id, booking_date, booking_time, party_size, status, contact_name, contact_email, contact_phone, booking_reference)
      SELECT b.tenant_id, b.id, CURRENT_DATE + 20, '18:00', 2, 'confirmed', 'Filler', 'filler@commerce.test', '+27825550000', 'FILL' || $2 || g
      FROM businesses b, generate_series(1, 19) g WHERE b.id = $1`, [biz2.id, RUN]);
    r = await diner.req('POST', '/bookings', bookingBody());
    check('Free venue at its monthly limit refuses new online bookings', r.status === 403 && r.json.code === 'BOOKINGS_LIMIT_REACHED', r.json);
    await db.query(`DELETE FROM bookings WHERE business_id = $1 AND contact_name = 'Filler'`, [biz2.id]);

    // Deposits need premium reservations
    r = await owner2.req('PUT', '/business-owner/revenue/deposits', { enabled: true, amountPerGuest: 50, minPartySize: 4, refundWindowHours: 24 });
    check('deposits are a premium reservations feature', r.status === 403 && r.json.code === 'FEATURE_NOT_IN_PLAN', r.json);
    r = await owner2.req('POST', '/business-owner/revenue/promotions', { productCode: 'premium_reservations', payment: 'invoice' });
    check('premium reservations add-on bought on the invoice', r.status === 201 && r.json.promotion?.status === 'active', r.json);
    r = await owner2.req('PUT', '/business-owner/revenue/deposits', { enabled: true, amountPerGuest: 50, minPartySize: 4, refundWindowHours: 24 });
    check('deposit settings saved with the add-on', r.status === 200 && r.json.settings?.amount_per_guest === 50, r.json);
    r = await diner.req('POST', '/bookings', bookingBody({ partySize: 4 }));
    check('no online payment account: booking goes ahead without a deposit', r.status === 201 && !r.json.deposit, r.json);
    await owner2.req('PUT', '/business-owner/payments/verification', { legalName: 'Durban Curry House', entityType: 'sole_proprietor', registrationNumber: '8001015009087', acceptTerms: true });
    r = await owner2.req('POST', '/business-owner/payments/paystack', { bankCode: '632005', accountNumber: '2234567890', accountName: 'Durban Curry House', documentType: 'identityNumber', documentNumber: '8001015009087' });
    check('second venue connects Paystack', r.status === 201, r.json);
    const sub2 = (await one(`SELECT subaccount_code FROM merchant_payment_accounts WHERE business_id = $1 AND provider = 'paystack'`, [biz2.id])).subaccount_code;

    const payDeposit = async (body) => {
      const b = await diner.req('POST', '/bookings', bookingBody(body));
      const dep = b.json.deposit;
      if (dep) {
        const ev = { event: 'charge.success', data: { id: `dep${RUN}${dep.reference}`, reference: dep.reference, status: 'success', amount: paystack.initialized[dep.reference].amount, currency: 'ZAR', paid_at: new Date().toISOString() } };
        const s = signPaystack(ev);
        await new Client().req('POST', '/payments/webhooks/paystack', s.raw, { 'Content-Type': 'application/json', 'x-paystack-signature': s.sig });
      }
      return b;
    };
    r = await payDeposit({ partySize: 4 });
    const depInit = paystack.initialized[r.json.deposit?.reference];
    check('group of 4: R200 deposit paid straight to the restaurant (no Itiyum fee)', r.json.deposit?.amount === 200 && depInit?.subaccount === sub2 && !depInit?.transaction_charge, { dep: r.json.deposit, depInit });
    // An unpaid deposit: public status (no personal details) and paying again from the booking page
    const unpaid = await diner.req('POST', '/bookings', bookingBody({ partySize: 6, bookingDate: dayAhead(12) }));
    const unpaidRef = unpaid.json.booking_reference;
    let pub = await new Client().req('GET', `/bookings/reference/${unpaidRef}/deposit`);
    check('guests can see a booking\'s deposit status without personal details', pub.status === 200 && pub.json.booking?.deposit_status === 'required'
      && pub.json.booking?.deposit_amount === 300 && !('contact_email' in (pub.json.booking || {})) && !('contact_phone' in (pub.json.booking || {})), pub.json);
    pub = await new Client().req('POST', `/bookings/reference/${unpaidRef}/deposit`, {});
    check('an unpaid deposit can be paid again from the booking page', pub.status === 201 && /checkout\.paystack\.test/.test(pub.json.paymentUrl || '') && pub.json.amount === 300, pub.json);
    await diner.req('PATCH', `/bookings/${unpaid.json.id}/status`, { status: 'cancelled' });
    let bk = await one('SELECT status, deposit_status FROM bookings WHERE id = $1', [r.json.id]);
    check('paid deposit confirms the booking', bk.deposit_status === 'paid' && bk.status === 'confirmed', bk);
    const refundsBefore = paystack.refunds.length;
    await diner.req('PATCH', `/bookings/${r.json.id}/status`, { status: 'cancelled' });
    bk = await one('SELECT deposit_status FROM bookings WHERE id = $1', [r.json.id]);
    check('diner cancels 10 days ahead: deposit refunded', bk.deposit_status === 'refunded' && paystack.refunds.length === refundsBefore + 1 && paystack.refunds.at(-1).amount === 20000, { bk, refund: paystack.refunds.at(-1) });
    r = await payDeposit({ partySize: 4, bookingDate: dayAhead(0), bookingTime: '23:30' });
    await diner.req('PATCH', `/bookings/${r.json.id}/status`, { status: 'cancelled' });
    bk = await one('SELECT deposit_status FROM bookings WHERE id = $1', [r.json.id]);
    check('late cancellation: the restaurant keeps the deposit', bk.deposit_status === 'forfeited' && paystack.refunds.length === refundsBefore + 1, bk);
    r = await payDeposit({ partySize: 5, bookingDate: dayAhead(3) });
    await owner2.req('PATCH', `/bookings/${r.json.id}/status`, { status: 'no_show' });
    bk = await one('SELECT deposit_status FROM bookings WHERE id = $1', [r.json.id]);
    check('no-show: deposit forfeited to the restaurant', bk.deposit_status === 'forfeited', bk);
    r = await payDeposit({ partySize: 12, bookingDate: dayAhead(4) });
    await owner2.req('PATCH', `/bookings/${r.json.id}/status`, { status: 'cancelled' });
    bk = await one('SELECT deposit_status, is_group_booking FROM bookings WHERE id = $1', [r.json.id]);
    check('restaurant cancels: deposit refunded; 12 guests flagged as a group', bk.deposit_status === 'refunded' && bk.is_group_booking === true, bk);

    // ---------------------------------------------------------- self-service advertising
    r = await owner2.req('GET', '/business-owner/revenue/promotions/products');
    check('advertising catalogue with Itiyum prices', r.json.products?.length >= 10 && r.json.products.find((p) => p.code === 'featured_restaurant')?.price === 39 && r.json.creditsAvailable === 0, r.json);
    r = await owner2.req('POST', '/business-owner/revenue/promotions/quote', { productCode: 'featured_restaurant', quantity: 3 });
    check('quote: 3 featured days = R117', r.json.total === 117 && r.json.amountDue === 117, r.json);
    r = await owner2.req('POST', '/business-owner/revenue/promotions', { productCode: 'featured_restaurant', quantity: 3, payment: 'card' });
    const adRef = r.json.reference;
    check('featured placement paid by card on Itiyum\'s own account', r.status === 201 && r.json.paymentUrl && !paystack.initialized[adRef]?.subaccount && paystack.initialized[adRef]?.amount === 11700, { r: r.json, init: paystack.initialized[adRef] });
    const featuredId = r.json.promotion.id;
    r = await new Client().req('GET', `/promotions/featured?city=${CITY}`);
    check('unpaid promotion is not shown', !r.json.restaurants?.some((x) => x.id === biz2.id), r.json);
    const adRevBefore = parseFloat((await one(`SELECT COALESCE(SUM(le.credit - le.debit), 0) AS bal FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.account_id WHERE la.code = 'revenue:advertising'`)).bal);
    const adEv = signPaystack({ event: 'charge.success', data: { id: `ad${RUN}`, reference: adRef, status: 'success', amount: 11700, currency: 'ZAR', paid_at: new Date().toISOString() } });
    await new Client().req('POST', '/payments/webhooks/paystack', adEv.raw, { 'Content-Type': 'application/json', 'x-paystack-signature': adEv.sig });
    r = await new Client().req('GET', `/promotions/featured?city=${CITY}`);
    check('paid featured placement shown, labelled sponsored', r.json.restaurants?.some((x) => x.id === biz2.id && x.sponsored === true), r.json);
    const adRev = parseFloat((await one(`SELECT COALESCE(SUM(le.credit - le.debit), 0) AS bal FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.account_id WHERE la.code = 'revenue:advertising'`)).bal);
    check('ledger: R117 advertising revenue', round2(adRev - adRevBefore) === 117, { adRev, adRevBefore });
    r = await admin.req('POST', `/admin/finance/promotions/${featuredId}/pause`, { note: 'Image check' });
    const hidden = await new Client().req('GET', `/promotions/featured?city=${CITY}`);
    check('admin can pause a promotion', r.json.promotion?.status === 'paused' && !hidden.json.restaurants?.some((x) => x.id === biz2.id), r.json);
    await admin.req('POST', `/admin/finance/promotions/${featuredId}/resume`, {});

    r = await owner2.req('POST', '/business-owner/revenue/promotions', { productCode: 'sponsored_search', budget: 20, target: { keywords: ['curry'] }, payment: 'invoice' });
    check('sponsored search needs at least R50 budget', r.status === 400, r.json);
    r = await owner2.req('POST', '/business-owner/revenue/promotions', { productCode: 'sponsored_search', budget: 50, bid: 2, target: { keywords: [`curry${RUN}`, 'biryani'] }, payment: 'invoice' });
    check('sponsored search started on the invoice', r.status === 201 && r.json.promotion?.status === 'active', r.json);
    const searchPromo = r.json.promotion.id;
    r = await new Client().req('GET', `/promotions/sponsored?q=best curry${RUN} near me`);
    check('sponsored result for a matching search', r.json.results?.length === 1 && r.json.results[0].id === biz2.id && r.json.results[0].sponsored, r.json);
    r = await new Client().req('GET', '/promotions/sponsored?q=pizza');
    check('no sponsored result for other searches', r.json.results?.every((x) => x.promotion_id !== searchPromo), r.json);
    await diner.req('POST', `/promotions/click/${searchPromo}`, {});
    await diner.req('POST', `/promotions/click/${searchPromo}`, {});
    await owner.req('POST', `/promotions/click/${searchPromo}`, {});
    let sp = await one('SELECT spent, clicks FROM venue_promotions WHERE id = $1', [searchPromo]);
    check('pay per click: R2 per visitor per day, repeat clicks free', parseFloat(sp.spent) === 4 && sp.clicks === 3, sp);
    r = await owner2.req('POST', `/business-owner/revenue/promotions/${searchPromo}/cancel`, {});
    check('cancel returns the unspent R46', r.json.returned === 46, r.json);
    const credit = await one(`SELECT amount FROM billable_items WHERE idempotency_key = $1`, [`promo:${searchPromo}:unspent`]);
    check('unspent budget credited on the invoice', credit && parseFloat(credit.amount) === -46, credit);

    // Push campaign only to opted-in diners in the city
    const fan = await account(`fan_${RUN}@commerce.test`);
    const quiet = await account(`quiet_${RUN}@commerce.test`);
    await db.query(`UPDATE users SET city = $2 WHERE id = ANY($1::uuid[])`, [[fan.user.id, quiet.user.id], CITY]);
    r = await fan.req('GET', '/notifications/settings');
    r = await fan.req('PUT', '/notifications/settings', { push_marketing: true });
    check('diners can opt in to offers by push', r.status === 200 && r.json.settings?.push_marketing === true, r.json);
    await quiet.req('GET', '/notifications/settings');
    r = await owner2.req('POST', '/business-owner/revenue/promotions', { productCode: 'push_campaign', payment: 'invoice' });
    check('campaign needs a headline and message', r.status === 400, r.json);
    r = await owner2.req('POST', '/business-owner/revenue/promotions', { productCode: 'push_campaign', payment: 'invoice',
      creative: { headline: '2-for-1 Friday', body: 'Two mutton curries for the price of one this Friday.' } });
    check('push campaign sent at the base price', r.status === 201 && parseFloat(r.json.promotion?.price_total) === 169 && r.json.promotion?.status === 'completed', r.json);
    const fanNote = await one(`SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND type = 'promotion'`, [fan.user.id]);
    const quietNote = await one(`SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND type = 'promotion'`, [quiet.user.id]);
    check('only the opted-in diner receives it', fanNote.n === 1 && quietNote.n === 0, { fanNote, quietNote });

    // ---------------------------------------------------------- leads
    r = await new Client().req('POST', '/promotions/leads', { kind: 'event', contactName: 'Office Party', contactEmail: `events_${RUN}@commerce.test`, city: CITY, guests: 40, eventDate: dayAhead(30) });
    check('lead requests need consent to share', r.status === 400, r.json);
    r = await new Client().req('POST', '/promotions/leads', { kind: 'event', contactName: 'Office Party', contactEmail: `events_${RUN}@commerce.test`,
      contactPhone: '+27825559999', city: CITY, guests: 40, eventDate: dayAhead(30), details: 'Year-end lunch', consentShare: true });
    check('event request matched to venues in the city', r.status === 201 && r.json.matched === 1, r.json);
    const leadId = r.json.id;
    r = await owner2.req('GET', '/business-owner/revenue/leads');
    let lead = r.json.leads?.find((l) => l.id === leadId);
    check('venue sees the request without contact details until it accepts', lead && lead.guests === 40 && lead.contact_email === null && lead.fee === 35, lead);
    r = await owner2.req('POST', `/business-owner/revenue/leads/${leadId}/accept`, {});
    check('accepting shows the contact', r.json.lead?.contact_email === `events_${RUN}@commerce.test`, r.json);
    const leadFee = await one(`SELECT amount FROM billable_items WHERE idempotency_key = $1`, [`lead:${leadId}:${biz2.id}`]);
    check('accepted lead adds the R35 lead fee', leadFee && parseFloat(leadFee.amount) === 35, leadFee);
    r = await owner2.req('POST', `/business-owner/revenue/leads/${leadId}/accept`, {});
    check('a lead is charged once', r.status === 409, r.json);
    r = await admin.req('POST', `/admin/finance/leads/${leadId}/spam`, {});
    check('fake request: admin marks spam and the fee is credited', r.json.credited === 1, r.json);

    r = await owner2.req('GET', '/business-owner/billing');
    const kinds = Object.fromEntries((r.json.notYetInvoiced || []).map((k) => [k.kind, k.amount]));
    // advertising: R229 add-on + R50 search budget - R46 unspent + R169 push; leads R35 - R35
    check('Free venue invoice preview: booking fees, advertising and leads', kinds.booking_fee >= 4 && kinds.advertising === 402 && (kinds.lead_fee || 0) === 0, kinds);
    r = await admin.req('PUT', '/admin/finance/products/featured_restaurant', { price: 45 });
    check('admin edits product prices', r.json.product && parseFloat(r.json.product.price) === 45, r.json);
    await admin.req('PUT', '/admin/finance/products/featured_restaurant', { price: 39 });
    r = await owner2.req('PUT', '/admin/finance/products/featured_restaurant', { price: 1 });
    check('owners cannot edit the catalogue', r.status === 403, r.status);

    // ---------------------------------------------------------- delivery with the restaurant's own drivers (Starter venue)
    r = await owner2.req('GET', '/business-owner/delivery/settings');
    check('delivery tools need a plan with delivery', r.status === 403, r.status);
    r = await owner.req('PUT', '/business-owner/delivery/settings', { feeMode: 'flat', flatFee: 30, minOrder: 500, freeOver: 1000, maxDistanceKm: 8, prepMinutes: 20 });
    check('restaurant sets its delivery charge', r.status === 200 && r.json.settings?.flat_fee === 30 && r.json.settings?.configured === true, r.json);
    r = await owner.req('POST', '/business-owner/delivery/drivers', { name: 'Sipho Driver', phone: 'not a phone' });
    check('driver needs a valid phone number', r.status === 400, r.json);
    r = await owner.req('POST', '/business-owner/delivery/drivers', { name: 'Sipho Driver', phone: '+27825551111', vehicle: 'Scooter' });
    check('driver added', r.status === 201 && r.json.driver?.id, r.json);
    const driver1 = r.json.driver.id;
    const addr = { addressLine1: '12 Florida Rd', city: 'Durban', postalCode: '4001' };

    // (the diner's cart still holds the item from the credit-control check: R200 of food)
    cartId = await cartFor(diner, biz.id, menuId, 'delivery', 1);
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'cash', deliveryAddress: addr });
    check('below the restaurant\'s delivery minimum: refused', r.status === 400 && r.json.code === 'DELIVERY_MIN_ORDER', r.json);
    await owner.req('PUT', '/business-owner/delivery/settings', { minOrder: 50, freeOver: 100 });
    r = await diner.req('GET', `/checkout/${cartId}/summary?addressLine1=12%20Florida%20Rd&city=Durban`);
    check('free delivery above the restaurant\'s threshold', r.json.pricing?.deliveryFee === 0 && r.json.pricing?.deliveryInfo?.free === true, r.json.pricing);
    await owner.req('PUT', '/business-owner/delivery/settings', { freeOver: null });
    r = await diner.req('GET', `/checkout/${cartId}/summary?addressLine1=12%20Florida%20Rd&city=Durban`);
    check('diner pays R30 restaurant delivery + R3 service fee (10%, at least R2)', r.json.pricing?.deliveryFee === 33
      && r.json.pricing?.deliveryInfo?.restaurantDelivery === 30 && r.json.pricing?.deliveryInfo?.serviceFee === 3, r.json.pricing);
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'cash', deliveryAddress: addr });
    check('cash delivery order placed with a tracking link', r.status === 200 && r.json.order?.deliveryFee === 33 && /^[0-9a-f]{40}$/.test(r.json.order?.trackingToken || ''), r.json);
    const dOrder = r.json.order.id;
    const trackToken = r.json.order.trackingToken;
    o = await one('SELECT delivery_fee, delivery_courier_fee, delivery_margin, delivery_margin_status, total_amount FROM orders WHERE id = $1', [dOrder]);
    check('order keeps the split: R30 restaurant, R3 Itiyum', parseFloat(o.delivery_courier_fee) === 30 && parseFloat(o.delivery_margin) === 3 && o.delivery_margin_status === 'pending', o);
    r = await new Client().req('GET', `/delivery/track/${trackToken}`);
    check('diner tracking: waiting for a driver', r.json.tracking?.status === 'pending' && r.json.tracking?.driver === null, r.json);
    r = await diner.req('GET', `/orders/${dOrder}`);
    check('order page links to tracking', r.json.trackingToken === trackToken, r.json.trackingToken);

    r = await owner.req('POST', `/business-owner/delivery/deliveries/${dOrder}/assign`, { driverId: driver1 });
    check('driver assigned; owner gets the driver link to share', r.json.status === 'assigned' && /\/driver\/[0-9a-f]{40}$/.test(r.json.driverLink || ''), r.json);
    const driverToken = r.json.driverLink.split('/').pop();
    r = await new Client().req('GET', `/delivery/driver/${driverToken}`);
    check('driver link: drop-off address and cash to collect', r.json.job?.customer?.address?.includes('12 Florida Rd') && r.json.job?.collectCash === parseFloat(o.total_amount), r.json);
    r = await new Client().req('POST', `/delivery/driver/${driverToken}/location`, { lat: -29.84, lng: 31.02 });
    check('no location sharing before pick-up', r.status === 409, r.json);
    r = await new Client().req('POST', `/delivery/driver/${driverToken}/status`, { status: 'picked_up' });
    check('driver marks picked up', r.json.job?.status === 'picked_up', r.json);
    r = await new Client().req('POST', `/delivery/driver/${driverToken}/location`, { lat: -29.845, lng: 31.025 });
    r = await new Client().req('GET', `/delivery/track/${trackToken}`);
    check('diner sees the driver on the way, with position and phone', r.json.tracking?.status === 'on_the_way' && r.json.tracking?.location?.lat === -29.845
      && r.json.tracking?.driver?.name === 'Sipho' && r.json.tracking?.driver?.phone === '+27825551111', r.json.tracking);
    r = await new Client().req('POST', `/delivery/driver/${driverToken}/status`, { status: 'failed' });
    check('a failed delivery needs a reason', r.status === 400, r.json);
    r = await new Client().req('POST', `/delivery/driver/${driverToken}/status`, { status: 'delivered' });
    check('driver marks delivered', r.json.job?.status === 'delivered', r.json);
    o = await one('SELECT status, commission_status, delivery_margin_status FROM orders WHERE id = $1', [dOrder]);
    check('delivered: order delivered and commission accrued', o.status === 'delivered' && o.commission_status === 'accrued' && o.delivery_margin_status === 'accrued', o);
    const marginItem = await one('SELECT amount FROM billable_items WHERE idempotency_key = $1', [`delivery-margin:${dOrder}`]);
    const dispatchItem = await one('SELECT amount FROM billable_items WHERE idempotency_key = $1', [`dispatch:${dOrder}`]);
    check('cash delivery: R3 service fee and R3 Starter dispatch fee on the invoice', parseFloat(marginItem?.amount) === 3 && parseFloat(dispatchItem?.amount) === 3, { marginItem, dispatchItem });
    r = await new Client().req('GET', `/delivery/track/${trackToken}`);
    check('after delivery the position is gone', r.json.tracking?.status === 'delivered' && r.json.tracking?.location === null && r.json.tracking?.timeline?.length >= 3, r.json.tracking);
    const told = await one(`SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND title LIKE $2`, [diner.user.id, `%delivered%`]);
    check('diner notified along the way', told.n >= 1, told);

    // Card delivery: the margin is split off at payment with the commission, and refunded with the order
    cartId = await cartFor(diner, biz.id, menuId, 'delivery', 1);
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'paystack', deliveryAddress: addr });
    const cRef = r.json.reference;
    const cOrder = r.json.order.id;
    const cInit = paystack.initialized[cRef];
    check('card delivery: Itiyum takes commission R1.25 + service fee R3 at source', cInit?.transaction_charge === 425 && cInit?.subaccount === subCode, cInit);
    const delRevBefore = parseFloat((await one(`SELECT COALESCE(SUM(le.credit - le.debit), 0) AS bal FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.account_id WHERE la.code = 'revenue:delivery'`)).bal);
    const cEv = signPaystack({ event: 'charge.success', data: { id: `del${RUN}`, reference: cRef, status: 'success', amount: cInit.amount, currency: 'ZAR', paid_at: new Date().toISOString() } });
    await new Client().req('POST', '/payments/webhooks/paystack', cEv.raw, { 'Content-Type': 'application/json', 'x-paystack-signature': cEv.sig });
    o = await one('SELECT payment_status, delivery_margin_status FROM orders WHERE id = $1', [cOrder]);
    const delRev = parseFloat((await one(`SELECT COALESCE(SUM(le.credit - le.debit), 0) AS bal FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.account_id WHERE la.code = 'revenue:delivery'`)).bal);
    check('paid: service fee collected and booked as delivery revenue', o.payment_status === 'paid' && o.delivery_margin_status === 'collected' && round2(delRev - delRevBefore) === 3, { o, delRev, delRevBefore });
    await owner.req('PATCH', `/business-owner/orders/${cOrder}/status`, { status: 'cancelled', reason: 'Driver unavailable' });
    o = await one('SELECT payment_status, delivery_margin_status FROM orders WHERE id = $1', [cOrder]);
    const delRev2 = parseFloat((await one(`SELECT COALESCE(SUM(le.credit - le.debit), 0) AS bal FROM ledger_entries le JOIN ledger_accounts la ON la.id = le.account_id WHERE la.code = 'revenue:delivery'`)).bal);
    const cDel = await one('SELECT status FROM deliveries WHERE order_id = $1', [cOrder]);
    check('cancelled: refunded, service fee reversed, delivery closed', o.payment_status === 'refunded' && o.delivery_margin_status === 'reversed'
      && round2(delRev2 - delRevBefore) === 0 && cDel.status === 'cancelled', { o, delRev2, cDel });

    // Changing the driver retires the first driver's link
    cartId = await cartFor(diner, biz.id, menuId, 'delivery', 1);
    r = await diner.req('POST', `/checkout/${cartId}`, { paymentMethod: 'cash', deliveryAddress: addr });
    const eOrder = r.json.order.id;
    const d2 = (await owner.req('POST', '/business-owner/delivery/drivers', { name: 'Thandi Driver', phone: '+27825552222' })).json.driver.id;
    const firstLink = (await owner.req('POST', `/business-owner/delivery/deliveries/${eOrder}/assign`, { driverId: driver1 })).json.driverLink;
    const secondLink = (await owner.req('POST', `/business-owner/delivery/deliveries/${eOrder}/assign`, { driverId: d2 })).json.driverLink;
    const oldJob = await new Client().req('GET', `/delivery/driver/${firstLink.split('/').pop()}`);
    const newJob = await new Client().req('GET', `/delivery/driver/${secondLink.split('/').pop()}`);
    check('new driver, new link; the old link stops working', oldJob.status === 404 && newJob.status === 200 && firstLink !== secondLink, { old: oldJob.status, new: newJob.status });
    r = await owner.req('GET', '/business-owner/delivery/deliveries');
    check('owner sees active deliveries', r.json.deliveries?.some((d) => d.order_id === eOrder && d.driver_name === 'Thandi Driver'), r.json);
    r = await owner.req('PATCH', `/business-owner/orders/${eOrder}/status`, { status: 'preparing' });
    for (const s of ['ready', 'delivered']) await owner.req('PATCH', `/business-owner/orders/${eOrder}/status`, { status: s });
    const eDel = await one('SELECT status FROM deliveries WHERE order_id = $1', [eOrder]);
    check('marking the order delivered closes its delivery', eDel.status === 'delivered', eDel);
    r = await new Client().req('GET', '/delivery/track/not-a-token');
    check('bad tracking links are refused', r.status === 404, r.status);

    // ---------------------------------------------------------- admin + ledger integrity
    r = await admin.req('GET', '/admin/finance/overview');
    check('admin overview: receivables outstanding', r.status === 200 && r.json.receivablesOutstanding >= 10, r.json);
    r = await admin.req('POST', '/admin/finance/reconciliation/run', {});
    check('reconciliation runs', r.status === 200 && typeof r.json.checked === 'number', r.json);
    r = await owner.req('GET', '/admin/finance/overview');
    check('owners cannot open admin finance', r.status === 403, r.status);
    let blocked = false;
    try { await db.query('UPDATE ledger_entries SET debit = debit + 1'); } catch (_) { blocked = true; }
    check('ledger entries cannot be edited', blocked);
    blocked = false;
    try {
      await db.query('BEGIN');
      const t = await db.query(`INSERT INTO ledger_transactions (idempotency_key, kind, description) VALUES ('unbalanced-${RUN}', 'test', 'x') RETURNING id`);
      const a = await one(`SELECT id FROM ledger_accounts WHERE code = 'revenue:commission'`);
      await db.query('INSERT INTO ledger_entries (transaction_id, account_id, debit) VALUES ($1, $2, 1)', [t.rows[0].id, a.id]);
      await db.query('COMMIT');
    } catch (_) { blocked = true; await db.query('ROLLBACK').catch(() => {}); }
    check('unbalanced ledger postings are rejected', blocked);
    const balance = await one(`SELECT SUM(debit) - SUM(credit) AS diff FROM ledger_entries`);
    check('whole ledger balances', parseFloat(balance.diff) === 0, balance);

    const problems = apiLog.split('\n').filter((l) => /Merchant payments error|Admin finance error|Order money step failed|Automatic refund failed|Payment confirm failed|Merchant revenue error|Promotions error|Deposit refund failed|Merchant delivery error|Delivery link error/.test(l));
    check('no payment errors in the API log', problems.length === 0, problems);
  } finally {
    if (fail && process.env.SHOW_API_LOG) console.log(apiLog.split(String.fromCharCode(10)).filter((l) => /error|Error/.test(l)).slice(-25).join(String.fromCharCode(10)));
    api.kill();
    paystackServer.close(); zapperServer.close();
    await db.end();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
