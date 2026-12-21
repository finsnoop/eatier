/**
 * Push notifications for the native apps.
 *
 * Every row inserted into `notifications` is announced by a database trigger on the
 * 'itiyum_notification' channel (migration 072). This worker LISTENs for those ids,
 * claims each one atomically (push_sent_at), and delivers it to the user's registered
 * devices: Android through Firebase Cloud Messaging (HTTP v1), iOS through APNs
 * (token-based auth over HTTP/2). A sweep picks up anything missed while the listening
 * connection was down. Several API instances can run this safely: a row is claimed once.
 *
 * Configuration (each platform is optional; without it that platform is skipped):
 *   FCM_SERVICE_ACCOUNT_JSON_B64  base64 of the Firebase service-account JSON
 *   FCM_SERVICE_ACCOUNT_FILE      or a path to that JSON file
 *   APNS_KEY_P8_B64 / APNS_KEY_FILE, APNS_KEY_ID, APNS_TEAM_ID, APNS_BUNDLE_ID
 */
const fs = require('fs');
const http2 = require('http2');
const jwt = require('jsonwebtoken');
const pool = require('../config/database');

const CHANNEL = 'itiyum_notification';
const SWEEP_MS = 60 * 1000;

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
function readSecret(b64Var, fileVar) {
  try {
    if (process.env[b64Var]) return Buffer.from(process.env[b64Var], 'base64').toString('utf8');
    if (process.env[fileVar]) return fs.readFileSync(process.env[fileVar], 'utf8');
  } catch (err) {
    console.error(`Push: could not read ${b64Var}/${fileVar}:`, err.message);
  }
  return null;
}

let cachedConfig;
function config() {
  if (cachedConfig) return cachedConfig;
  let fcm = null;
  const sa = readSecret('FCM_SERVICE_ACCOUNT_JSON_B64', 'FCM_SERVICE_ACCOUNT_FILE');
  if (sa) {
    try {
      const j = JSON.parse(sa);
      if (j.client_email && j.private_key && j.project_id) {
        fcm = { clientEmail: j.client_email, privateKey: j.private_key, projectId: j.project_id };
      }
    } catch (_) { console.error('Push: FCM service account is not valid JSON'); }
  }
  let apns = null;
  const p8 = readSecret('APNS_KEY_P8_B64', 'APNS_KEY_FILE');
  if (p8 && process.env.APNS_KEY_ID && process.env.APNS_TEAM_ID) {
    apns = {
      key: p8,
      keyId: process.env.APNS_KEY_ID,
      teamId: process.env.APNS_TEAM_ID,
      bundleId: process.env.APNS_BUNDLE_ID || 'com.itiyum.app',
      // Test hook: point both gateways at a local HTTP/2 server.
      hostOverride: process.env.APNS_HOST_OVERRIDE || null
    };
  }
  cachedConfig = {
    fcm,
    apns,
    fcmSendBase: process.env.FCM_SEND_BASE_URL || 'https://fcm.googleapis.com',
    fcmTokenUrl: process.env.FCM_TOKEN_URL || 'https://oauth2.googleapis.com/token'
  };
  return cachedConfig;
}

function isConfigured() {
  const c = config();
  return Boolean(c.fcm || c.apns);
}

// ---------------------------------------------------------------------------
// Firebase Cloud Messaging (Android)
// ---------------------------------------------------------------------------
let fcmToken = null; // { value, expiresAt }
async function fcmAccessToken() {
  const c = config();
  if (fcmToken && fcmToken.expiresAt > Date.now() + 60 * 1000) return fcmToken.value;
  const now = Math.floor(Date.now() / 1000);
  const assertion = jwt.sign({
    iss: c.fcm.clientEmail,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: c.fcmTokenUrl,
    iat: now,
    exp: now + 3600
  }, c.fcm.privateKey, { algorithm: 'RS256' });
  const res = await fetch(c.fcmTokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion })
  });
  if (!res.ok) throw new Error(`FCM auth failed (${res.status})`);
  const j = await res.json();
  fcmToken = { value: j.access_token, expiresAt: Date.now() + (j.expires_in || 3600) * 1000 };
  return fcmToken.value;
}

/** @returns {'sent'|'invalid'|'failed'} */
async function sendFcm(token, msg) {
  const c = config();
  try {
    const access = await fcmAccessToken();
    const res = await fetch(`${c.fcmSendBase}/v1/projects/${encodeURIComponent(c.fcm.projectId)}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          token,
          // Data-only: the app shows it under the notification's id, so the same update
          // fetched later by the app's background check replaces it instead of repeating it.
          data: { ...msg.data, title: msg.title, body: msg.body },
          android: { priority: 'high', ttl: '86400s' }
        }
      })
    });
    if (res.ok) return 'sent';
    const text = await res.text();
    if (res.status === 404 || /UNREGISTERED|registration-token-not-registered/i.test(text) ||
        (res.status === 400 && /INVALID_ARGUMENT/.test(text) && /token/i.test(text))) return 'invalid';
    console.error('Push: FCM send failed', res.status);
    return 'failed';
  } catch (err) {
    console.error('Push: FCM error', err.message);
    return 'failed';
  }
}

// ---------------------------------------------------------------------------
// Apple Push Notification service (iOS)
// ---------------------------------------------------------------------------
let apnsJwt = null; // { value, issuedAt }
function apnsAuthToken() {
  const c = config();
  // Apple rejects tokens older than an hour and throttles ones refreshed too often.
  if (apnsJwt && Date.now() - apnsJwt.issuedAt < 45 * 60 * 1000) return apnsJwt.value;
  const value = jwt.sign({ iss: c.apns.teamId, iat: Math.floor(Date.now() / 1000) }, c.apns.key,
    { algorithm: 'ES256', header: { alg: 'ES256', kid: c.apns.keyId } });
  apnsJwt = { value, issuedAt: Date.now() };
  return value;
}

const apnsSessions = new Map(); // host -> ClientHttp2Session
function apnsSession(environment) {
  const c = config();
  const host = c.apns.hostOverride ||
    (environment === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com');
  let s = apnsSessions.get(host);
  if (!s || s.closed || s.destroyed) {
    s = http2.connect(host);
    s.on('error', () => apnsSessions.delete(host));
    s.on('close', () => apnsSessions.delete(host));
    s.unref();
    apnsSessions.set(host, s);
  }
  return s;
}

/** @returns {Promise<'sent'|'invalid'|'failed'>} */
function sendApns(token, environment, msg) {
  const c = config();
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    try {
      const req = apnsSession(environment).request({
        ':method': 'POST',
        ':path': `/3/device/${token}`,
        authorization: `bearer ${apnsAuthToken()}`,
        'apns-topic': c.apns.bundleId,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-collapse-id': String(msg.data.notificationId || '').slice(0, 64),
        'content-type': 'application/json'
      });
      let status = 0;
      let body = '';
      req.setEncoding('utf8');
      req.on('response', (h) => { status = h[':status']; });
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        if (status === 200) return done('sent');
        if (status === 410 || /BadDeviceToken|Unregistered|DeviceTokenNotForTopic/.test(body)) return done('invalid');
        console.error('Push: APNs send failed', status, body.slice(0, 120));
        done('failed');
      });
      req.on('error', (err) => { console.error('Push: APNs error', err.message); done('failed'); });
      req.setTimeout(10000, () => { req.close(); done('failed'); });
      req.end(JSON.stringify({
        aps: { alert: { title: msg.title, body: msg.body }, sound: 'default', badge: msg.badge, 'thread-id': msg.data.type },
        ...msg.data
      }));
    } catch (err) {
      console.error('Push: APNs error', err.message);
      done('failed');
    }
  });
}

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------
/** Which notification_settings switch governs a notification type. */
function preferenceFor(type) {
  const t = String(type || '').toLowerCase();
  if (t === 'promotion' || t.includes('marketing')) return 'push_marketing';
  if (t.includes('booking') || t.includes('reservation')) return 'push_bookings';
  if (t.includes('review') || t.includes('testimonial')) return 'push_reviews';
  if (t.includes('message') || t.includes('chat')) return 'push_messages';
  return 'push_updates';
}

async function pushAllowed(userId, type) {
  const column = preferenceFor(type); // fixed whitelist, safe to interpolate
  try {
    const { rows } = await pool.query(`SELECT ${column} AS allowed FROM notification_settings WHERE user_id = $1`, [userId]);
    // Marketing is opt-in (POPIA): no row or no answer means no.
    if (column === 'push_marketing') return rows[0]?.allowed === true;
    return rows.length === 0 || rows[0].allowed !== false;
  } catch (_) {
    if (column === 'push_marketing') return false;
    return true; // settings table without push columns: default on
  }
}

/** Deliver one notification row to every device of its user. Returns the number of devices reached. */
async function deliverNotification(notificationId) {
  const c = config();
  const { rows } = await pool.query(`
    UPDATE notifications SET push_sent_at = NOW()
    WHERE id = $1 AND push_sent_at IS NULL
    RETURNING id, user_id, type, title, message, data`, [notificationId]);
  const n = rows[0];
  if (!n || !n.user_id) return 0;

  const { rows: devices } = await pool.query(
    'SELECT token, platform, environment FROM mobile_devices WHERE user_id = $1', [n.user_id]);
  if (!devices.length || !(await pushAllowed(n.user_id, n.type))) return 0;

  const { rows: unread } = await pool.query(
    'SELECT COUNT(*)::int AS c FROM notifications WHERE user_id = $1 AND is_read = false', [n.user_id]);
  const data = n.data && typeof n.data === 'object' ? n.data : {};
  const msg = {
    title: String(n.title || 'Itiyum').slice(0, 120),
    body: String(n.message || '').slice(0, 400),
    badge: unread[0]?.c || 0,
    // FCM data values must be strings.
    data: {
      notificationId: String(n.id),
      type: String(n.type || 'info'),
      actionUrl: typeof data.action_url === 'string' ? data.action_url.slice(0, 300) : ''
    }
  };

  let reached = 0;
  for (const d of devices) {
    let outcome = 'failed';
    if (d.platform === 'android' && c.fcm) outcome = await sendFcm(d.token, msg);
    else if (d.platform === 'ios' && c.apns) outcome = await sendApns(d.token, d.environment, msg);
    else continue;
    if (outcome === 'sent') reached++;
    if (outcome === 'invalid') {
      await pool.query('DELETE FROM mobile_devices WHERE token = $1', [d.token]).catch(() => {});
    }
  }
  return reached;
}

async function sweep() {
  try {
    const { rows } = await pool.query(`
      SELECT id FROM notifications
      WHERE push_sent_at IS NULL AND created_at > NOW() - INTERVAL '10 minutes'
      ORDER BY created_at LIMIT 200`);
    for (const r of rows) await deliverNotification(r.id).catch((e) => console.error('Push:', e.message));
  } catch (err) {
    if (!/push_sent_at|mobile_devices/.test(err.message)) console.error('Push sweep failed:', err.message);
  }
}

let listener = null;
let stopped = false;
async function listen() {
  if (stopped) return;
  try {
    listener = await pool.connect();
    listener.on('notification', (m) => {
      if (m.channel === CHANNEL && m.payload) deliverNotification(m.payload).catch((e) => console.error('Push:', e.message));
    });
    listener.on('error', () => reconnect());
    await listener.query(`LISTEN ${CHANNEL}`);
  } catch (err) {
    console.error('Push: listen failed, retrying:', err.message);
    reconnect();
  }
}
function reconnect() {
  if (listener) { try { listener.release(true); } catch (_) { /* already gone */ } listener = null; }
  if (!stopped) setTimeout(listen, 5000).unref();
}

/** Start the worker. Does nothing when no push provider is configured. */
function start() {
  if (!isConfigured()) {
    console.log('Push notifications: no FCM/APNs credentials configured; mobile push disabled');
    return false;
  }
  const c = config();
  console.log(`Push notifications: ${[c.fcm && 'Android (FCM)', c.apns && 'iOS (APNs)'].filter(Boolean).join(' + ')} enabled`);
  stopped = false;
  listen();
  setInterval(sweep, SWEEP_MS).unref();
  return true;
}

function stop() {
  stopped = true;
  if (listener) { try { listener.release(true); } catch (_) { /* ignore */ } listener = null; }
  for (const s of apnsSessions.values()) { try { s.close(); } catch (_) { /* ignore */ } }
  apnsSessions.clear();
}

module.exports = { start, stop, deliverNotification, sweep, isConfigured, preferenceFor, _resetForTests: () => { cachedConfig = null; fcmToken = null; apnsJwt = null; } };
