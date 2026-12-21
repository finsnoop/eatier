/**
 * End-to-end test of plan entitlements (Free/Starter/Pro/Business/Enterprise), the
 * subscription lifecycle (trial, expiry, scheduled downgrade, bank-transfer upgrade)
 * and admin oversight, against a live API backed by a DISPOSABLE database.
 *
 *   API_URL=http://localhost:3099 FRONTEND_ORIGIN=http://localhost:4300 \
 *   DB_HOST=localhost DB_PORT=55437 DB_USER=postgres DB_PASSWORD=... DB_NAME=... \
 *   ADMIN_EMAIL=admin@itiyum.com ADMIN_PASSWORD=... node tests/plan-features.test.js
 *
 * The API must run with FRONTEND_URL=$FRONTEND_ORIGIN and generous AUTH_RATE_LIMIT.
 */
const { Pool } = require('pg');
const API = `${(process.env.API_URL || 'http://localhost:3099').replace(/\/+$/, '')}/api`;
const ORIGIN = process.env.FRONTEND_ORIGIN || 'http://localhost:4300';
const db = new Pool({ host: process.env.DB_HOST || 'localhost', port: parseInt(process.env.DB_PORT, 10) || 5432,
  user: process.env.DB_USER || 'postgres', password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
const PW = 'Str0ng!Passw0rd';
const RUN = Date.now().toString(36);
let pass = 0, fail = 0;
const results = [];
function check(name, cond, extra) {
  if (cond) { pass++; results.push(`  ok   ${name}`); }
  else { fail++; results.push(`  FAIL ${name} ${extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ''}`); }
}
async function sql(q) {
  const { rows } = await db.query(q);
  const v = rows[0] ? Object.values(rows[0])[0] : '';
  return v === true ? 't' : v === false ? 'f' : (v == null ? '' : String(v));
}

class Client {
  constructor() { this.cookies = {}; this.headers = {}; }
  async req(method, p, body, extraHeaders = {}) {
    const h = { Origin: ORIGIN, ...this.headers, ...extraHeaders };
    const c = Object.entries(this.cookies).filter(([k]) => (`/api${p}`).startsWith(k.split('|')[1])).map(([k, v]) => `${k.split('|')[0]}=${v}`).join('; ');
    if (c) h.Cookie = c;
    if (body) h['Content-Type'] = 'application/json';
    const r = await fetch(API + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
    for (const sc of r.headers.getSetCookie()) {
      const [pair] = sc.split(';'); const i = pair.indexOf('=');
      const cp = (/;\s*Path=([^;]+)/i.exec(sc) || [])[1] || '/';
      const k = `${pair.slice(0, i)}|${cp}`; const v = pair.slice(i + 1);
      if (/Expires=Thu, 01 Jan 1970/i.test(sc) || !v) delete this.cookies[k]; else this.cookies[k] = v;
    }
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { status: r.status, json: j, headers: r.headers };
  }
}
async function login(email, password = PW) {
  const c = new Client();
  const r = await c.req('POST', '/auth/login', { email, password });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(r.json)}`);
  c.user = r.json.user;
  return c;
}
async function register(email, extra) {
  const c = new Client();
  const r = await c.req('POST', '/auth/register', { email, password: PW, firstName: 'Test', lastName: 'User', ...extra });
  if (r.status !== 201 && r.status !== 409) console.log('register', email, r.status, JSON.stringify(r.json).slice(0, 200));
  return login(email);
}

async function main() {
const admin = await login(process.env.ADMIN_EMAIL || 'admin@itiyum.com', process.env.ADMIN_PASSWORD);
const owner = await register(`owner_${RUN}@plans.test`, { role: 'business_owner', businessName: `Plan Bistro ${RUN}`, businessType: 'restaurant', businessAddress: '1 Main Rd, Cape Town', country: 'South Africa' });
const diner = await register(`diner_${RUN}@plans.test`, {});
let biz = await owner.req('GET', '/business-owner/my-business');
if (biz.status === 404 || !biz.json?.id && !biz.json?.business?.id) {
  await owner.req('POST', '/business-owner/my-business', { name: `Plan Bistro ${RUN}`, type: 'restaurant', phone: '+27 21 555 0101', country: 'South Africa' });
  biz = await owner.req('GET', '/business-owner/my-business');
}
const businessId = biz.json?.id || biz.json?.business?.id;
check('owner has a business', !!businessId, biz.json);
const ownerId = owner.user.id;
const plans = (await admin.req('GET', '/subscriptions/plans?userType=business_owner')).json;
const planList = (plans.plans || plans).filter((p) => (p.user_type || p.userType) === 'business_owner' || !p.user_type);
const byName = (n) => planList.find((p) => p.name === n);
check('5 business tiers at published prices', ['Free:0', 'Starter:49', 'Pro:249', 'Business:599', 'Enterprise:1499'].every((s) => {
  const [n, pr] = s.split(':'); const p = byName(n); return p && Number(p.monthly_price ?? p.monthlyPrice) === Number(pr);
}), planList.map((p) => `${p.name}:${p.monthly_price ?? p.monthlyPrice}`));
const setPlan = async (name, extra = {}) => {
  const p = byName(name);
  const r = await admin.req('POST', `/admin/billing/subscriptions/user/${ownerId}`, { planId: p.id, billingCycle: 'monthly', status: 'active', ...extra });
  check(`admin sets ${name}`, r.status === 200, r.json);
  return r;
};

// ---------- Trial (Starter features)
let me = await owner.req('GET', '/subscriptions/me');
check('new owner is on Starter trial', me.json?.entitlements?.status === 'trial' || me.json?.status === 'trial', me.json);
let r = await diner.req('POST', '/bookings', { businessId, bookingDate: new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10), bookingTime: '19:00', partySize: 2, contactName: 'Dee Diner', contactPhone: '+27 82 555 0101', contactEmail: `diner_${RUN}@plans.test`, marketingConsent: true });
check('trial: diner can book (reservationSystem)', r.status === 201, r.json);
const booking1 = r.json?.id;
r = await owner.req('GET', '/business-owner/orders');
check('trial: incoming orders open (every tier takes orders)', r.status === 200, r.json);
r = await owner.req('GET', '/business-owner/loyalty');
check('trial: loyalty locked', r.status === 403, r.json);
r = await owner.req('GET', `/business/analytics/${businessId}`);
check('trial: advanced analytics locked', r.status === 403 && r.json.requiredFeature === 'advancedAnalytics', r.json);
r = await owner.req('GET', `/insights/business/${businessId}`);
check('trial (Starter): basic analytics included', r.status === 200, r.json);
r = await owner.req('GET', `/businesses/${businessId}`);
check('public capabilities: reservations, ordering and delivery on', r.json?.business?.capabilities?.reservations === true && r.json.business.capabilities.onlineOrdering === true && r.json.business.capabilities.delivery === true, r.json?.business?.capabilities);

// ---------- Expired: the Free plan (listed, ordering and limited bookings on; paid features off)
await setPlan('Starter', { status: 'expired' });
r = await diner.req('POST', '/bookings', { businessId, bookingDate: new Date(Date.now() + 4 * 864e5).toISOString().slice(0, 10), bookingTime: '19:30', partySize: 2, contactName: 'Dee', contactPhone: '+27 82 555 0101', contactEmail: `diner_${RUN}@plans.test` });
// trial still applies (business < 14 days old) => expired subscription falls back to trial. Age the business to test pause.
await sql(`UPDATE businesses SET created_at = NOW() - interval '30 days' WHERE owner_id = '${ownerId}'`);
await setPlan('Starter', { status: 'expired' });
r = await diner.req('POST', '/bookings', { businessId, bookingDate: new Date(Date.now() + 4 * 864e5).toISOString().slice(0, 10), bookingTime: '19:30', partySize: 2, contactName: 'Dee', contactPhone: '+27 82 555 0101', contactEmail: `diner_${RUN}@plans.test` });
check('no plan = Free: online bookings still taken', r.status === 201, r.json);
r = await diner.req('GET', `/businesses/${businessId}`);
check('no plan: venue still listed', r.status === 200, r.status);
check('Free: ordering on, delivery and loyalty off', r.json?.business?.capabilities?.onlineOrdering === true && r.json.business.capabilities.delivery === false && r.json.business.capabilities.loyalty === false, r.json?.business?.capabilities);
me = await owner.req('GET', '/subscriptions/me');
check('Free plan: 5% commission', me.json?.entitlements?.status === 'free' && me.json.entitlements.commission_rate === 5, me.json?.entitlements);

// ---------- Pro
await setPlan('Pro');
const menu = await owner.req('POST', '/business-owner/menu', { title: 'Bobotie', description: 'Classic', price: 120, category: 'Mains' });
const menuId = menu.json?.id || menu.json?.item?.id || menu.json?.menuItem?.id;
check('owner adds menu item', !!menuId, menu.json);
r = await diner.req('POST', '/orders', { businessId, orderType: 'pickup', items: [{ menuItemId: menuId, quantity: 2 }], paymentMethod: 'cash', marketingConsent: true });
check('basic: diner can order online', r.status === 201, r.json);
const orderId = r.json?.order?.id;
r = await owner.req('GET', '/business-owner/orders');
check('basic: owner sees incoming order', r.status === 200 && r.json.orders.some((o) => o.id === orderId), r.json);
r = await owner.req('PUT', '/business-owner/loyalty', { visits_required: 2, reward_description: 'Free dessert', is_active: true });
check('basic: loyalty program configured', r.status === 200, r.json);
check('cash order arrives confirmed', (await sql(`SELECT status FROM orders WHERE id = '${orderId}'`)) === 'confirmed');
for (const st of ['preparing', 'ready', 'completed']) {
  r = await owner.req('PATCH', `/business-owner/orders/${orderId}/status`, { status: st });
  check(`order -> ${st}`, r.status === 200, r.json);
}
r = await owner.req('PATCH', `/business-owner/orders/${orderId}/status`, { status: 'pending' });
check('order: invalid transition refused', r.status === 409, r.json);
r = await owner.req('PATCH', `/business-owner/bookings/${booking1}/status`, { status: 'completed' });
check('owner completes booking', r.status === 200, r.json);
await new Promise((res) => setTimeout(res, 500));
r = await diner.req('GET', '/loyalty/me');
const card = r.json?.cards?.find((c) => c.business_id === businessId);
check('diner earned 2 stamps and a reward', card && card.visits === 2 && card.rewards_available === 1, r.json);
r = await diner.req('GET', `/loyalty/business/${businessId}`);
check('restaurant page shows loyalty progress', r.json?.program?.visits_required === 2 && r.json?.member?.rewards_available === 1, r.json);
r = await owner.req('GET', '/business-owner/loyalty/members');
const member = r.json?.members?.[0];
r = await owner.req('POST', `/business-owner/loyalty/members/${member?.id}/redeem`);
check('owner redeems reward', r.status === 200 && r.json.member.rewards_redeemed === 1, r.json);
r = await owner.req('POST', `/business-owner/loyalty/members/${member?.id}/redeem`);
check('cannot redeem twice', r.status === 409, r.json);
r = await owner.req('PUT', '/business-owner/brand/social', { social_links: { instagram: 'https://instagram.com/planbistro', whatsapp: '+27 82 555 0101' } });
check('basic: social links saved', r.status === 200 && r.json.social_links.instagram, r.json);
r = await owner.req('PUT', '/business-owner/brand/style', { brand_color: '#123456' });
check('pro: custom branding included', r.status === 200, r.json);
r = await owner.req('GET', `/insights/business/${businessId}`);
check('basic: analytics unlocked', r.status === 200, r.status);
r = await owner.req('GET', `/business/analytics/${businessId}`);
check('pro: advanced analytics included', r.status === 200, r.json);
r = await owner.req('POST', '/business-owner/locations', { name: 'Plan Bistro 2', city: 'Durban' });
check('basic: second location refused', r.status === 403 && r.json.requiredFeature === 'multiLocation', r.json);
r = await owner.req('GET', '/business-owner/marketing');
check('basic: email marketing locked', r.status === 403, r.json);
r = await owner.req('POST', '/support/tickets', { subject: 'Help', message: 'Question', category: 'general' });
check('basic: support ticket is standard priority', r.status === 201 && r.json.ticket.priority === 'standard', r.json);

// ---------- Business
await setPlan('Business');
r = await owner.req('GET', `/business/analytics/${businessId}`);
check('pro: advanced analytics unlocked (order revenue counted)', r.status === 200 && Number(r.json.orderMetrics?.totalOrders) >= 1, r.json?.orderMetrics);
r = await owner.req('POST', `/insights/export/business/${businessId}`, { period: '7days' });
check('pro: CSV export', r.status === 200 && String(r.json).startsWith('date,bookings'), String(r.json).slice(0, 80));
r = await owner.req('PUT', '/business-owner/brand/style', { brand_color: '#123456' });
check('pro: branding saved', r.status === 200, r.json);
const loc2 = await owner.req('POST', '/business-owner/locations', { name: 'Plan Bistro Durban', city: 'Durban' });
check('pro: add location 2', loc2.status === 201, loc2.json);
r = await owner.req('POST', '/business-owner/locations', { name: 'Plan Bistro Joburg', city: 'Johannesburg' });
check('pro: add location 3', r.status === 201, r.json);
r = await owner.req('POST', '/business-owner/locations', { name: 'Plan Bistro 4', city: 'Pretoria' });
check('pro: location 4 refused (limit 3)', r.status === 403, r.json);
r = await owner.req('GET', '/business-owner/my-business', null, { 'X-Business-Id': loc2.json?.location?.id });
check('switching venue with X-Business-Id', (r.json?.id || r.json?.business?.id) === loc2.json?.location?.id, r.json?.id || r.json?.business);
r = await owner.req('GET', '/business-owner/my-business');
check('default venue is the first one', (r.json?.id || r.json?.business?.id) === businessId, r.json?.id);
r = await owner.req('GET', '/business-owner/marketing');
check('pro: marketing shows opted-in diner', r.status === 200 && r.json.subscribers.subscribed >= 1, r.json);
r = await owner.req('POST', '/support/tickets', { subject: 'Urgent', message: 'Help', category: 'technical' });
check('pro: ticket is priority', r.status === 201 && r.json.ticket.priority === 'priority', r.json);
const ticketId = r.json?.ticket?.id;
r = await owner.req('GET', '/api-access/key');
check('business: API access included', r.status === 200, r.json);

// ---------- Downgrade scheduling (self-service)
r = await owner.req('GET', `/subscriptions/quote?planId=${byName('Pro').id}&billingCycle=monthly`);
check('quote downgrade', r.json?.action === 'downgrade' || r.json?.quote?.action === 'downgrade', r.json);
r = await owner.req('POST', '/subscriptions/change', { planId: byName('Pro').id, billingCycle: 'monthly' });
check('schedule downgrade to Pro', r.status === 200, r.json);
me = await owner.req('GET', '/subscriptions/me');
check('pending change visible, still Business', (me.json?.entitlements || me.json)?.pending_change?.plan_name === 'Pro' && /Business/.test((me.json?.entitlements || me.json)?.plan_name), me.json);
r = await owner.req('GET', `/subscriptions/quote?planId=${byName('Enterprise').id}&billingCycle=monthly`);
const q = r.json?.quote || r.json;
check('quote upgrade to Enterprise with credit', q?.action === 'upgrade' && q.amountDue <= 1499, q);
// Lifecycle: make the downgrade due now
await sql(`UPDATE user_subscriptions SET end_date = NOW() - interval '1 minute', pending_change_at = NOW() - interval '1 minute' WHERE user_id = '${ownerId}'`);
r = await admin.req('POST', '/admin/billing/lifecycle/run');
check('lifecycle applied the downgrade', r.status === 200 && r.json.summary.applied >= 1, r.json);
me = await owner.req('GET', '/subscriptions/me');
check('after downgrade: Pro plan awaiting payment, venue on the Free plan meanwhile', (me.json?.entitlements || me.json)?.status === 'free', me.json);

// ---------- Bank transfer upgrade + admin confirmation
r = await owner.req('POST', '/payments/bank/initialize', { type: 'subscription', planId: byName('Enterprise').id, billingCycle: 'monthly' });
check('bank transfer initialised', r.status === 200 && r.json.reference, r.json);
const ref = r.json?.reference;
r = await owner.req('POST', '/payments/bank/confirm', { reference: ref });
check('owner marks EFT sent', r.status === 200, r.json);
r = await admin.req('GET', '/admin/billing/payments?status=awaiting');
check('admin sees transfer in queue', r.json?.payments?.some((p) => p.reference === ref), r.json);
r = await admin.req('POST', `/admin/billing/payments/${ref}/confirm`);
check('admin confirms transfer', r.status === 200, r.json);
me = await owner.req('GET', '/subscriptions/me');
check('Enterprise active after confirmation', /Enterprise/.test((me.json?.entitlements || me.json)?.plan_name) && (me.json?.entitlements || me.json)?.status === 'active', me.json);
r = await admin.req('POST', `/admin/billing/payments/${ref}/confirm`);
check('double confirm refused', r.status === 409, r.json);

// ---------- Enterprise: API + webhooks
r = await owner.req('POST', '/api-access/key');
const apiKey = r.json?.apiKey;
check('API key issued once', r.status === 201 && /^itiyum_live_/.test(apiKey || ''), r.json);
r = await owner.req('GET', '/api-access/key');
check('API key not shown again', r.json?.hasKey && !JSON.stringify(r.json).includes(apiKey), r.json);
const api = new Client(); api.headers = { 'x-api-key': apiKey };
r = await api.req('GET', '/v1/me');
check('API v1 /me', r.status === 200 && r.json.api === 'itiyum/v1', r.json);
r = await api.req('GET', '/v1/businesses');
check('API v1 lists 3 venues', r.json?.data?.length === 3, r.json);
r = await api.req('GET', `/v1/businesses/${businessId}/menu`);
check('API v1 menu', r.status === 200 && r.json.data.length >= 1, r.json);
r = await api.req('GET', `/v1/businesses/${businessId}/bookings`);
check('API v1 bookings', r.status === 200 && r.json.data.length >= 1, r.json);
r = await api.req('GET', `/v1/businesses/${businessId}/orders`);
check('API v1 orders', r.status === 200 && r.json.data.length >= 1, r.json);
r = await api.req('GET', `/v1/businesses/${businessId}/reviews`);
check('API v1 reviews', r.status === 200, r.json);
const otherBiz = await sql(`SELECT id FROM businesses WHERE owner_id <> '${ownerId}' LIMIT 1`);
if (otherBiz) { r = await api.req('GET', `/v1/businesses/${otherBiz}/bookings`); check('API v1 cannot read another owner\'s venue', r.status === 404, r.json); }
const bad = new Client(); bad.headers = { 'x-api-key': 'itiyum_live_' + '0'.repeat(48) };
r = await bad.req('GET', '/v1/me');
check('API v1 rejects unknown key', r.status === 401, r.json);
r = await owner.req('POST', '/webhooks', { url: 'http://127.0.0.1/hook', events: ['booking.created'] });
check('webhook to private address refused', r.status === 400, r.json);
r = await owner.req('POST', '/webhooks', { url: 'https://example.com/itiyum-hook', events: ['booking.created', 'order.created'] });
check('webhook created with secret', r.status === 201 && /^whsec_/.test(r.json.secret || ''), r.json);
const hookId = r.json?.webhook?.id;
if (hookId) {
  r = await owner.req('POST', `/webhooks/${hookId}/test`);
  check('webhook test delivery attempted and logged', r.status === 200, r.json);
  r = await owner.req('GET', '/webhooks');
  check('delivery log visible', r.json?.webhooks?.[0]?.recent_deliveries?.length >= 1, r.json?.webhooks?.[0]);
}

// ---------- Downgrade by admin cuts API access immediately
await setPlan('Pro');
r = await api.req('GET', '/v1/me');
check('API v1 refused after downgrade', r.status === 403 && r.json.requiredFeature === 'apiAccess', r.json);

// ---------- Admin oversight
r = await admin.req('GET', '/admin/billing/overview');
check('admin overview', r.status === 200 && r.json.plans.length > 0 && r.json.feature_usage, r.json);
r = await admin.req('GET', `/admin/billing/subscriptions/user/${ownerId}`);
check('admin sees owner history', r.status === 200 && r.json.events.length >= 5 && r.json.payments.length >= 1, r.json?.events?.length);
r = await admin.req('GET', '/admin/billing/subscriptions?q=' + RUN);
check('admin finds subscription by search', r.json?.subscriptions?.length === 1, r.json);
r = await admin.req('GET', '/admin/billing/support');
check('admin support queue: priority first', r.json?.tickets?.[0]?.priority === 'priority', r.json?.tickets?.map((t) => t.priority));
r = await admin.req('PATCH', `/admin/billing/support/${ticketId}`, { status: 'resolved', admin_response: 'Fixed for you.' });
check('admin replies to ticket', r.status === 200 && r.json.ticket.status === 'resolved', r.json);
r = await owner.req('GET', '/support/tickets');
check('owner sees reply', r.json?.tickets?.some((t) => t.admin_response === 'Fixed for you.'), r.json);
r = await admin.req('GET', '/admin/billing/integrations');
check('admin sees webhooks/api keys', r.status === 200 && r.json.api_keys.length >= 1, r.json);
r = await admin.req('GET', '/admin/billing/plans');
const basicPlan = r.json?.plans?.find((p) => p.name === 'Starter' && p.is_active);
r = await admin.req('PATCH', `/admin/billing/plans/${basicPlan.id}`, { features: { customBranding: true } });
check('admin edits plan features', r.status === 200 && r.json.plan.features.customBranding === true, r.json);
await admin.req('PATCH', `/admin/billing/plans/${basicPlan.id}`, { features: { customBranding: false } });
r = await owner.req('GET', '/admin/billing/overview');
check('non-admin blocked from admin billing', r.status === 403, r.status);
r = await diner.req('GET', '/business-owner/orders');
check('diner blocked from owner orders', r.status === 403 || r.status === 401, r.status);

// ---------- Unsubscribe
const token = await sql(`SELECT unsubscribe_token FROM marketing_consents WHERE business_id = '${businessId}' LIMIT 1`);
r = await new Client().req('GET', `/marketing/unsubscribe/${token}`);
check('unsubscribe link works', r.status === 200 && /unsubscribed/i.test(r.json), r.status);
check('consent marked unsubscribed', await sql(`SELECT unsubscribed_at IS NOT NULL FROM marketing_consents WHERE unsubscribe_token = '${token}'`) === 't');

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
}

main().then(() => db.end().then(() => process.exit(fail ? 1 : 0)))
  .catch((e) => { console.error(e); db.end().finally(() => process.exit(1)); });
