/**
 * Custom Integrations: deliver signed webhook events to a business owner's endpoints.
 *
 *   POST <url>
 *   Content-Type: application/json
 *   X-Itiyum-Event: booking.created
 *   X-Itiyum-Delivery: <uuid>
 *   X-Itiyum-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, `${t}.${body}`)>
 *
 * Delivery is asynchronous (never blocks the request that triggered it), retried up to
 * 3 times with backoff, logged in webhook_deliveries, and only sent when the owner's
 * current plan includes customIntegrations. Targets are re-validated against the SSRF
 * guard on every attempt and the resolved IP is pinned.
 */
const https = require('https');
const crypto = require('crypto');
const pool = require('../config/database');
const { assertPublicHttpsUrl } = require('../utils/safeUrl');
const { getUserPlanLimits, hasFeature } = require('./subscriptionService');

const EVENTS = ['booking.created', 'booking.updated', 'booking.cancelled', 'order.created', 'order.updated', 'review.created', 'test'];
const RETRY_DELAYS = [0, 30000, 300000];

function sign(secret, body) {
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

async function postOnce(hook, event, body, deliveryId) {
  const { url, address } = await assertPublicHttpsUrl(hook.url);
  return new Promise((resolve) => {
    const req = https.request({
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method: 'POST',
      servername: url.hostname,
      lookup: (_h, opts, cb) => {
        const family = address.includes(':') ? 6 : 4;
        return opts && opts.all ? cb(null, [{ address, family }]) : cb(null, address, family);
      },
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'User-Agent': 'Itiyum-Webhooks/1.0',
        'X-Itiyum-Event': event,
        'X-Itiyum-Delivery': deliveryId,
        'X-Itiyum-Signature': sign(hook.secret, body)
      },
      timeout: 10000
    }, (resp) => {
      resp.resume();
      resp.on('end', () => resolve({ status: resp.statusCode, ok: resp.statusCode >= 200 && resp.statusCode < 300 }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: null, ok: false, error: 'timeout' }); });
    req.on('error', (e) => resolve({ status: null, ok: false, error: e.code || e.message }));
    req.write(body);
    req.end();
  });
}

async function deliver(hook, event, payload, attempt = 1, deliveryId = crypto.randomUUID()) {
  const body = JSON.stringify({ id: deliveryId, event, created_at: new Date().toISOString(), data: payload });
  let result;
  try {
    result = await postOnce(hook, event, body, deliveryId);
  } catch (e) {
    result = { status: null, ok: false, error: e.message };
  }
  await pool.query(
    `INSERT INTO webhook_deliveries (webhook_id, event, attempt, status_code, success, error) VALUES ($1, $2, $3, $4, $5, $6)`,
    [hook.id, event, attempt, result.status, result.ok, result.error ? String(result.error).slice(0, 300) : null]).catch(() => {});
  await pool.query(
    `UPDATE webhooks SET last_delivery_at = NOW(), consecutive_failures = CASE WHEN $2 THEN 0 ELSE consecutive_failures + 1 END WHERE id = $1`,
    [hook.id, result.ok]).catch(() => {});
  if (!result.ok && attempt < RETRY_DELAYS.length && event !== 'test') {
    setTimeout(() => deliver(hook, event, payload, attempt + 1, deliveryId).catch(() => {}), RETRY_DELAYS[attempt]).unref?.();
  }
  return result;
}

/**
 * Fire-and-forget: notify the owner of `businessId` (or user `ownerId`) about an event.
 */
function dispatch({ businessId = null, ownerId = null, event, payload }) {
  setImmediate(async () => {
    try {
      let owner = ownerId;
      if (!owner && businessId) {
        const r = await pool.query('SELECT owner_id FROM businesses WHERE id = $1', [businessId]);
        owner = r.rows[0]?.owner_id;
      }
      if (!owner) return;
      const limits = await getUserPlanLimits(owner);
      if (!hasFeature(limits.features, 'customIntegrations')) return;
      const { rows } = await pool.query(
        `SELECT id, url, secret FROM webhooks WHERE user_id = $1 AND is_active AND events @> $2::jsonb AND consecutive_failures < 50`,
        [owner, JSON.stringify([event])]);
      for (const hook of rows) deliver(hook, event, payload).catch(() => {});
    } catch (e) {
      console.error('Webhook dispatch error:', e.message);
    }
  });
}

module.exports = { dispatch, deliver, EVENTS, sign };
