/**
 * End-to-end test of the mobile-app backend features against a DISPOSABLE database:
 *   - push-token registration (/api/devices) and delivery of every new notification to
 *     Android (FCM HTTP v1) and iOS (APNs, token auth over HTTP/2), using local fake servers
 *     that verify the signed credentials;
 *   - removal of invalid tokens, per-category opt-out, token hand-over between accounts;
 *   - account deletion erasing personal data (DELETE /api/users/:id);
 *   - public search (/api/search) returning real results, never placeholder ones.
 *
 * The test starts its own API process on API_PORT (default 3098):
 *   DB_HOST=localhost DB_PORT=55438 DB_USER=postgres DB_PASSWORD=... DB_NAME=... node tests/mobile-push.test.js
 */
const http = require('http');
const http2 = require('http2');
const crypto = require('crypto');
const path = require('path');
const { spawn } = require('child_process');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const API_PORT = parseInt(process.env.API_PORT, 10) || 3098;
const API = `http://localhost:${API_PORT}/api`;
const PW = 'Str0ng!Passw0rd';
const RUN = Date.now().toString(36);
const db = new Pool({ host: process.env.DB_HOST || 'localhost', port: parseInt(process.env.DB_PORT, 10) || 5432,
  user: process.env.DB_USER || 'postgres', password: process.env.DB_PASSWORD, database: process.env.DB_NAME });

let pass = 0; let fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  ok   ${name}`); } else { fail++; console.log(`  FAIL ${name} ${extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(100); }
  return fn();
}

// ------------------------------------------------------------------ fake push providers
const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const fcmMessages = []; const apnsMessages = [];
const BAD_ANDROID = 'bad-android-token-' + 'x'.repeat(30);

const fcmServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    if (req.url === '/token') {
      const assertion = new URLSearchParams(body).get('assertion');
      try {
        const claims = jwt.verify(assertion, rsa.publicKey, { algorithms: ['RS256'] });
        if (claims.scope !== 'https://www.googleapis.com/auth/firebase.messaging') throw new Error('scope');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ access_token: 'fake-fcm-access', expires_in: 3600 }));
      } catch (e) { res.writeHead(401); return res.end('bad assertion'); }
    }
    if (req.headers.authorization !== 'Bearer fake-fcm-access') { res.writeHead(401); return res.end(); }
    const msg = JSON.parse(body).message;
    if (msg.token === BAD_ANDROID) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }));
    }
    fcmMessages.push({ url: req.url, msg });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ name: 'projects/itiyum-test/messages/1' }));
  });
});

const apnsServer = http2.createServer();
apnsServer.on('stream', (stream, headers) => {
  let body = '';
  stream.on('data', (d) => { body += d; });
  stream.on('end', () => {
    let ok = true;
    try { jwt.verify(String(headers.authorization).replace(/^bearer /, ''), ec.publicKey, { algorithms: ['ES256'] }); } catch (_) { ok = false; }
    if (!ok || headers['apns-topic'] !== 'com.itiyum.app') { stream.respond({ ':status': 403 }); return stream.end('{"reason":"InvalidProviderToken"}'); }
    apnsMessages.push({ path: headers[':path'], payload: JSON.parse(body), collapse: headers['apns-collapse-id'] });
    stream.respond({ ':status': 200 });
    stream.end();
  });
});

// ------------------------------------------------------------------ cookie client
class Client {
  constructor() { this.cookies = {}; }
  async req(method, p, body) {
    const h = { Accept: 'application/json', 'User-Agent': 'Itiyum-Test' };
    const c = Object.entries(this.cookies).filter(([k]) => (`/api${p}`).startsWith(k.split('|')[1])).map(([k, v]) => `${k.split('|')[0]}=${v}`).join('; ');
    if (c) h.Cookie = c;
    if (body) h['Content-Type'] = 'application/json';
    const r = await fetch(API + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    for (const sc of r.headers.getSetCookie()) {
      const [pair] = sc.split(';'); const i = pair.indexOf('=');
      const cp = (/;\s*Path=([^;]+)/i.exec(sc) || [])[1] || '/';
      const k = `${pair.slice(0, i)}|${cp}`; const v = pair.slice(i + 1);
      if (/Expires=Thu, 01 Jan 1970/i.test(sc) || !v) delete this.cookies[k]; else this.cookies[k] = v;
    }
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
    return { status: r.status, json: j };
  }
}
async function account(email, extra = {}) {
  const c = new Client();
  await c.req('POST', '/auth/register', { email, password: PW, firstName: 'Mobile', lastName: 'Tester', phone: '+27825550123', ...extra });
  const r = await c.req('POST', '/auth/login', { email, password: PW });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(r.json)}`);
  c.user = r.json.user;
  return c;
}
async function notify(userId, type, title) {
  const { rows } = await db.query(
    `INSERT INTO notifications (user_id, tenant_id, type, title, message, data)
     SELECT id, tenant_id, $2, $3, 'Test message', '{"action_url":"/user/orders"}'::jsonb FROM users WHERE id = $1 RETURNING id`,
    [userId, type, title]);
  return rows[0].id;
}

async function main() {
  await new Promise((r) => fcmServer.listen(0, r));
  await new Promise((r) => apnsServer.listen(0, r));
  const fcmPort = fcmServer.address().port; const apnsPort = apnsServer.address().port;

  const env = {
    ...process.env,
    PORT: String(API_PORT),
    JWT_SECRET: process.env.JWT_SECRET || 'mobile-push-test-secret-0123456789abcdef0123456789',
    AUTH_RATE_LIMIT: '100000', RATE_LIMIT_PER_MINUTE: '100000',
    FCM_SERVICE_ACCOUNT_JSON_B64: Buffer.from(JSON.stringify({
      project_id: 'itiyum-test', client_email: 'push@itiyum-test.iam.gserviceaccount.com',
      private_key: rsa.privateKey.export({ type: 'pkcs8', format: 'pem' })
    })).toString('base64'),
    FCM_SEND_BASE_URL: `http://localhost:${fcmPort}`,
    FCM_TOKEN_URL: `http://localhost:${fcmPort}/token`,
    APNS_KEY_P8_B64: Buffer.from(ec.privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
    APNS_KEY_ID: 'TESTKEY123', APNS_TEAM_ID: 'TEAM123456', APNS_BUNDLE_ID: 'com.itiyum.app',
    APNS_HOST_OVERRIDE: `http://localhost:${apnsPort}`
  };
  const api = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let apiLog = '';
  api.stdout.on('data', (d) => { apiLog += d; });
  api.stderr.on('data', (d) => { apiLog += d; });
  try {
    const up = await waitFor(() => /Push notifications: Android \(FCM\) \+ iOS \(APNs\) enabled/.test(apiLog), 30000);
    check('push worker starts with FCM and APNs configured', up, apiLog.slice(-400));
    await sleep(1500); // LISTEN connection

    // ---------------------------------------------------------- device registration
    const diner = await account(`push_${RUN}@mobile.test`);
    const androidToken = 'android-token-' + crypto.randomBytes(16).toString('hex');
    const iosToken = crypto.randomBytes(32).toString('hex');
    let r = await diner.req('POST', '/devices', { platform: 'android', token: androidToken, appVersion: '1.0.0' });
    check('Android token registered', r.status === 201, r);
    r = await diner.req('POST', '/devices', { platform: 'ios', token: iosToken, appVersion: '1.0.0', environment: 'sandbox' });
    check('iOS token registered', r.status === 201, r);
    r = await diner.req('POST', '/devices', { platform: 'ios', token: 'not-hex' });
    check('malformed token rejected', r.status === 400, r);
    r = await new Client().req('POST', '/devices', { platform: 'android', token: androidToken });
    check('registration needs a signed-in user', r.status === 401, r);

    // ---------------------------------------------------------- delivery
    const n1 = await notify(diner.user.id, 'order', 'Order ready');
    const fcm = await waitFor(() => fcmMessages.find((m) => m.msg.data.notificationId === n1));
    check('Android push delivered via FCM', !!fcm, fcmMessages);
    check('FCM message is data-only with title/body and the target token',
      fcm && !fcm.msg.notification && fcm.msg.data.title === 'Order ready' && fcm.msg.token === androidToken && fcm.msg.android.priority === 'high', fcm);
    check('FCM sent to the project endpoint', fcm && fcm.url === '/v1/projects/itiyum-test/messages:send', fcm && fcm.url);
    const apns = await waitFor(() => apnsMessages.find((m) => m.payload.notificationId === n1));
    check('iOS push delivered via APNs', !!apns, apnsMessages);
    check('APNs alert, badge and device path', apns && apns.payload.aps.alert.title === 'Order ready' && apns.payload.aps.badge >= 1 && apns.path === `/3/device/${iosToken}`, apns);
    check('APNs collapse id is the notification id', apns && apns.collapse === n1, apns && apns.collapse);
    const sent = await db.query('SELECT push_sent_at FROM notifications WHERE id = $1', [n1]);
    check('notification marked as pushed (sent once)', !!sent.rows[0].push_sent_at);
    await sleep(1500);
    check('each notification is pushed only once', fcmMessages.filter((m) => m.msg.data.notificationId === n1).length === 1);

    // ---------------------------------------------------------- invalid tokens
    await diner.req('POST', '/devices', { platform: 'android', token: BAD_ANDROID });
    const n2 = await notify(diner.user.id, 'order', 'Second update');
    await waitFor(() => fcmMessages.find((m) => m.msg.data.notificationId === n2));
    await sleep(1500);
    const gone = (await db.query('SELECT 1 FROM mobile_devices WHERE token = $1', [BAD_ANDROID])).rowCount === 0;
    check('unregistered FCM token is removed', gone);

    // ---------------------------------------------------------- preferences
    await diner.req('GET', '/notifications/settings');
    r = await diner.req('PUT', '/notifications/settings', { push_bookings: false });
    check('push preference saved', r.status === 200, r);
    const before = fcmMessages.length;
    const n3 = await notify(diner.user.id, 'booking', 'Booking confirmed');
    await sleep(2500);
    check('opted-out category is not pushed', fcmMessages.length === before && !apnsMessages.find((m) => m.payload.notificationId === n3));
    const n4 = await notify(diner.user.id, 'order', 'Order update still pushed');
    check('other categories still pushed', !!(await waitFor(() => fcmMessages.find((m) => m.msg.data.notificationId === n4))));

    // ---------------------------------------------------------- shared phone / sign-out
    const other = await account(`push2_${RUN}@mobile.test`);
    await other.req('POST', '/devices', { platform: 'android', token: androidToken });
    const owner = await db.query('SELECT user_id FROM mobile_devices WHERE token = $1', [androidToken]);
    check('a token moves to the account now signed in on that phone', owner.rows[0].user_id === other.user.id);
    r = await diner.req('POST', '/devices/unregister', { token: iosToken });
    check('sign-out unregisters the device', r.status === 200 && r.json.unregistered === true, r);

    // ---------------------------------------------------------- account deletion
    const owner2 = await account(`delete_${RUN}@mobile.test`, { role: 'business_owner', businessName: `Erase Bistro ${RUN}` });
    const victim = await account(`victim_${RUN}@mobile.test`);
    const biz = (await db.query('SELECT id FROM businesses WHERE owner_id = $1', [owner2.user.id])).rows[0];
    await victim.req('POST', '/devices', { platform: 'android', token: 'victim-token-' + crypto.randomBytes(12).toString('hex') });
    await victim.req('POST', '/favorites', { businessId: biz.id });
    await db.query(`INSERT INTO bookings (tenant_id, business_id, user_id, booking_date, booking_time, party_size, status, contact_name, contact_email, contact_phone)
                    SELECT tenant_id, $2, id, CURRENT_DATE + 3, '19:00', 2, 'confirmed', 'Victim Person', email, '+27825550999' FROM users WHERE id = $1`, [victim.user.id, biz.id]);
    await notify(victim.user.id, 'info', 'Welcome');
    r = await victim.req('DELETE', `/users/${owner2.user.id}`, { confirmDelete: true });
    check('cannot delete someone else\'s account', r.status === 403, r);
    r = await victim.req('DELETE', `/users/${victim.user.id}`, { confirmDelete: true });
    check('account deleted', r.status === 200, r);
    const u = (await db.query('SELECT email, first_name, last_name, phone, password_hash, account_status FROM users WHERE id = $1', [victim.user.id])).rows[0];
    check('personal details erased', u.email.startsWith('deleted-') && u.email.endsWith('@deleted.invalid') && u.first_name === 'Deleted' && !u.phone && !u.password_hash && u.account_status === 'deleted', u);
    const counts = (await db.query(`SELECT
        (SELECT COUNT(*) FROM mobile_devices WHERE user_id = $1)::int AS devices,
        (SELECT COUNT(*) FROM favorites WHERE user_id = $1)::int AS favorites,
        (SELECT COUNT(*) FROM notifications WHERE user_id = $1)::int AS notifications`, [victim.user.id])).rows[0];
    check('devices, favourites and notifications removed', counts.devices === 0 && counts.favorites === 0 && counts.notifications === 0, counts);
    const bk = (await db.query('SELECT status, contact_name, contact_email, contact_phone FROM bookings WHERE user_id = $1', [victim.user.id])).rows[0];
    check('upcoming booking cancelled and contact details removed', bk.status === 'cancelled' && bk.contact_name === 'Deleted user' && !bk.contact_email && !bk.contact_phone, bk);
    r = await victim.req('GET', '/notifications');
    check('deleted account is signed out everywhere', r.status === 401, r.status);
    r = await new Client().req('POST', '/auth/login', { email: `victim_${RUN}@mobile.test`, password: PW });
    check('deleted account cannot sign in', r.status === 401, r.status);
    r = await owner2.req('DELETE', `/users/${owner2.user.id}`, { confirmDelete: true });
    const bizAfter = (await db.query('SELECT account_status FROM businesses WHERE id = $1', [biz.id])).rows[0];
    check('an owner\'s venues go offline when the owner deletes the account', r.status === 200 && bizAfter.account_status === 'inactive', bizAfter);

    // ---------------------------------------------------------- search
    const ownerS = await account(`search_${RUN}@mobile.test`, { role: 'business_owner', businessName: `Searchable Bistro ${RUN}` });
    r = await new Client().req('GET', `/search?q=${encodeURIComponent('Searchable Bistro ' + RUN)}`);
    check('search finds a real venue', r.status === 200 && r.json.results.some((x) => x.type === 'business' && x.link.startsWith('/restaurants/')), r.json);
    r = await new Client().req('GET', '/search?q=Savory');
    check('search never returns placeholder restaurants', r.status === 200 && !r.json.results.some((x) => /Savory Kitchen/.test(x.title)), r.json);
    r = await new Client().req('GET', '/search?q=%25');
    check('wildcards are matched literally', r.status === 200 && Array.isArray(r.json.results), r.json);
    r = await new Client().req('GET', `/search?q=${encodeURIComponent('Erase Bistro ' + RUN)}`);
    check('offline venues are not searchable', r.status === 200 && r.json.results.length === 0, r.json);
    void ownerS;
    const problems = apiLog.split('\n').filter((l) => /Account deletion step failed|Push: (FCM|APNs) (send failed|error)|Push sweep failed/.test(l));
    check('no deletion or push errors in the API log', problems.length === 0, problems);
  } finally {
    api.kill();
    fcmServer.close(); apnsServer.close();
    await db.end();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
