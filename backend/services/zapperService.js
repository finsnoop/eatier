/**
 * Zapper Payment Service (Hosted Payment Page API v3.1)
 *
 * Docs: https://zapper.gitbook.io/integrations/web/hosted-payment-page
 * Base URL: https://gateway.zapper.com/api/v3.1
 *
 * Credentials are read from env (never hardcoded):
 *   ZAPPER_MERCHANT_ID    -> "merchantId"  header
 *   ZAPPER_SITE_ID        -> "merchantSiteId" header
 *   ZAPPER_SITE_API_KEY   -> "x-api-key" header AND webhook signature key (v3.1)
 */

const https = require('https');
const http = require('http');

const BASE_PATH = '/api/v3.1';
// Test hook: ZAPPER_GATEWAY_URL points the client at a local stand-in.
const gateway = () => new URL(process.env.ZAPPER_GATEWAY_URL || 'https://gateway.zapper.com');

class ZapperService {
  constructor() {
    // Credentials are read fresh from env on each request, not cached
  }

  /**
   * Get current credentials from environment (read fresh each time)
   */
  getCredentials(override) {
    // A restaurant's own merchant account (marketplace orders) or Itiyum's (Itiyum's own sales).
    if (override && override.merchantId) return override;
    return {
      merchantId: process.env.ZAPPER_MERCHANT_ID,
      merchantSiteId: process.env.ZAPPER_SITE_ID,
      apiKey: process.env.ZAPPER_SITE_API_KEY || process.env.ZAPPER_MERCHANT_API_KEY
    };
  }

  /**
   * True when the required Zapper credentials are configured.
   */
  isConfigured(override) {
    const creds = this.getCredentials(override);
    return !!(creds.merchantId && creds.merchantSiteId && creds.apiKey);
  }

  /**
   * Low-level HTTPS request helper for the Zapper gateway.
   */
  request(method, path, { headers = {}, body = null, query = null, credentials = null } = {}) {
    return new Promise((resolve, reject) => {
      const creds = this.getCredentials(credentials);
      const base = gateway();
      let urlPath = BASE_PATH + path;
      if (query) {
        const qs = new URLSearchParams(query).toString();
        urlPath += `?${qs}`;
      }

      const options = {
        hostname: base.hostname,
        port: base.port || (base.protocol === 'http:' ? 80 : 443),
        path: urlPath,
        method,
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'merchantId': creds.merchantId,
          'merchantSiteId': creds.merchantSiteId,
          'x-api-key': creds.apiKey,
          ...headers
        }
      };

      console.log('🔐 Zapper API Request:', {
        method,
        path: urlPath,
        merchantId: creds.merchantId,
        merchantSiteId: creds.merchantSiteId,
        apiKeyPrefix: creds.apiKey ? creds.apiKey.substring(0, 8) + '...' : 'MISSING'
      });

      const req = (base.protocol === 'http:' ? http : https).request(options, (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          let parsed = null;
          try { parsed = data ? JSON.parse(data) : {}; } catch (_) { parsed = { raw: data }; }
          console.log('📥 Zapper API Response:', { 
            statusCode: res.statusCode, 
            status: parsed.status,
            errors: parsed.errors,
            fullBody: parsed
          });
          resolve({ statusCode: res.statusCode, body: parsed });
        });
      });

      req.on('error', (err) => {
        console.error('❌ Zapper API Error:', err.message);
        reject(err);
      });

      req.on('timeout', () => {
        req.destroy();
        console.error('❌ Zapper API Request Timeout');
        reject(new Error('Request timeout'));
      });

      if (body) {
        req.write(JSON.stringify(body));
      }
      req.end();
    });
  }

  /**
   * Create a new Hosted Payment Page session.
   * @param {Object} params
   * @param {string} params.requestId      - unique request id
   * @param {string} params.merchantOrderId- merchant order/reference
   * @param {number} params.amountZAR      - amount in Rand (converted to cents)
   * @param {string} params.notificationUrl- webhook url
   * @param {string} params.returnUrl      - success redirect
   * @param {string} params.cancelUrl      - cancel redirect
   * @param {string} params.origin         - the originating domain
   * @param {Array}  params.customFields   - [{ key, value }]
   * @returns {Promise<{sessionId, redirectUrl, raw}>}
   */
  async createSession({ requestId, merchantOrderId, amountZAR, notificationUrl, returnUrl, cancelUrl, origin, siteName, customFields = [], credentials = null }) {
    if (!this.isConfigured(credentials)) {
      throw new Error('Zapper is not configured: ZAPPER_MERCHANT_ID / ZAPPER_SITE_ID / ZAPPER_SITE_API_KEY must be set.');
    }

    const maxAttempts = 3;
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const body = {
        // Fresh requestId per retry: Zapper intermittently 500s and we observed
        // no idempotent reuse guarantee across attempts.
        requestId: attempt === 1 && requestId ? requestId : this.uuid(),
        merchantOrderId,
        amount: Math.round(amountZAR * 100), // cents
        currencyISOCode: 'ZAR',
        notificationUrl,
        returnUrl,
        cancelUrl,
        origin,
        siteName,
        customFields
      };

      let statusCode, res;
      try {
        ({ statusCode, body: res } = await this.request('POST', '/sessions', { body, credentials }));
      } catch (err) {
        lastError = err;
        if (attempt < maxAttempts) {
          console.log(`🔁 Zapper request error, retrying (attempt ${attempt + 1}/${maxAttempts}):`, err.message);
          await new Promise(r => setTimeout(r, 750 * attempt));
          continue;
        }
        throw err;
      }

      if (statusCode === 200 && res && res.status === 'Success') {
        return { sessionId: res.sessionId, redirectUrl: res.redirectUrl, raw: res };
      }

      const error = res?.errors?.[0]?.message || res?.status || res?.message || `Zapper error (${statusCode})`;
      lastError = new Error(`Zapper session creation failed: ${error}`);
      console.error(`❌ Zapper session creation failed (attempt ${attempt}/${maxAttempts}) with status:`, statusCode);
      console.error('   Response:', JSON.stringify(res, null, 2));

      const transient = statusCode === 429 || statusCode === 500 || statusCode === 502 || statusCode === 503;
      if (transient && attempt < maxAttempts) {
        console.log(`🔁 Retrying Zapper session creation (attempt ${attempt + 1}/${maxAttempts})...`);
        await new Promise(r => setTimeout(r, 750 * attempt));
        continue;
      }
      break;
    }

    throw lastError;
  }

  /**
   * Get payment status by session id.
   */
  async getPaymentBySession(sessionId, credentials = null) {
    const { statusCode, body: res } = await this.request('GET', '/payments', { query: { sessionId }, credentials });
    if (statusCode !== 200 || !res || res.status !== 'Success') {
      const error = res?.errors?.[0]?.message || res?.status || res?.message || `Zapper error (${statusCode})`;
      throw new Error(`Zapper get-payments failed: ${error}`);
    }
    return res;
  }

  /**
   * Get payment status by payment reference.
   */
  async getPaymentByReference(paymentReference) {
    const { statusCode, body: res } = await this.request('GET', `/payments/${paymentReference}`);
    if (statusCode !== 200 || !res || res.status !== 'Success') {
      const error = res?.errors?.[0]?.message || res?.status || res?.message || `Zapper error (${statusCode})`;
      throw new Error(`Zapper get-payment failed: ${error}`);
    }
    return res;
  }

  /**
   * Validate the webhook signature (v3.1).
   * signatureInput = `${siteApiKey}|${sessionId}|${amount}|${currency}|${merchantOrderId}|${paymentReference}|${paymentStatus}|${paymentUTCDate}|${userMessage}`
   */
  verifyWebhookSignature(notification, signature, credentials = null) {
    const creds = this.getCredentials(credentials);
    if (!creds.apiKey) return false;
    if (!notification || !signature) return false;

    const input = [
      creds.apiKey,
      notification.sessionId || '',
      notification.amount || 0,
      notification.currencyISOCode || '',
      notification.merchantOrderId || '',
      notification.paymentReference || '',
      notification.paymentStatus || '',
      notification.paymentUTCDate || '',
      notification.userMessage || ''
    ].join('|');

    const crypto = require('crypto');
    const hash = crypto.createHash('sha256').update(input, 'utf8').digest('hex');
    return hash.toLowerCase() === String(signature).toLowerCase();
  }

  uuid() {
    const crypto = require('crypto');
    return crypto.randomUUID();
  }
}

module.exports = new ZapperService();
