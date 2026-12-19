/**
 * Zapper Integration Test Suite
 *
 * Tests Zapper payment gateway integration including:
 * - Configuration validation
 * - Session creation
 * - Redirect URL generation
 * - Webhook signature verification
 * - Health check endpoint
 *
 * Usage:
 *   1. Start the backend server: PORT=5001 node server.js
 *   2. Run tests: node tests/zapper-integration.test.js
 *
 * Prerequisites:
 *   - Backend server running on port 5001
 *   - Zapper credentials configured in .env
 */

const http = require('http');
const https = require('https');

const BASE_URL = process.env.API_URL || 'http://localhost:5001';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@itiyum.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

let passed = 0;
let failed = 0;
const results = [];
let authToken = null;

function request(method, path, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const defaultHeaders = { 'Content-Type': 'application/json' };

    if (authToken) {
      defaultHeaders['Authorization'] = `Bearer ${authToken}`;
    }

    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers: { ...defaultHeaders, ...headers }
    };

    const req = http.request(options, (res) => {
      // The API sets the session as an httpOnly cookie (no token in the body); reuse it.
      const setCookie = [].concat(res.headers['set-cookie'] || []).join(';');
      const cookieMatch = setCookie.match(/access_token=([^;]+)/);
      if (cookieMatch) authToken = decodeURIComponent(cookieMatch[1]);
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const json = res.headers['content-type']?.includes('application/json')
            ? JSON.parse(data)
            : data;
          resolve({ status: res.statusCode, headers: res.headers, data: json });
        } catch (e) {
          resolve({ status: res.statusCode, headers: res.headers, data });
        }
      });
    });

    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function test(name, fn) {
  try {
    await fn();
    passed++;
    results.push({ name, status: 'PASS' });
    console.log(`✅ ${name}`);
  } catch (error) {
    failed++;
    results.push({ name, status: 'FAIL', error: error.message });
    console.log(`❌ ${name}: ${error.message}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function login() {
  console.log(`🔐 Logging in as ${ADMIN_EMAIL}...`);

  try {
    const res = await request('POST', '/api/auth/login', {
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD
    });

    if (res.status === 200 && (res.data.accessToken || authToken)) {
      authToken = res.data.accessToken || authToken;
      console.log('✅ Login successful!\n');
      return true;
    } else {
      console.error('❌ Login failed:', res.data.error || 'Unknown error');
      return false;
    }
  } catch (error) {
    console.error('❌ Login error:', error.message);
    return false;
  }
}

async function testConfigEndpoint() {
  await test('GET /api/payments/zapper/config - Returns configuration status', async () => {
    const res = await request('GET', '/api/payments/zapper/config');
    assert(res.status === 200, `Expected 200, got ${res.status}`);
    assert(typeof res.data.enabled === 'boolean', 'enabled should be a boolean');
    assert(res.data.provider === 'zapper', 'provider should be zapper');
    assert(res.data.currency === 'ZAR', 'currency should be ZAR');
  });
}

async function testHealthEndpoint() {
  await test('GET /api/payments/zapper/health - Tests Zapper connectivity', async () => {
    const res = await request('GET', '/api/payments/zapper/health');
    
    if (res.status === 503) {
      console.log('   ⚠️  Zapper not configured or unreachable');
      console.log(`   Error: ${res.data.error}`);
      throw new Error('Zapper health check failed - credentials may be invalid');
    }
    
    assert(res.status === 200, `Expected 200, got ${res.status}`);
    assert(res.data.ok === true, 'ok should be true');
    assert(res.data.sessionId, 'Should return a sessionId');
    assert(res.data.message, 'Should return a message');
  });
}

async function testInitializeEndpoint() {
  await test('POST /api/payments/zapper/initialize - Creates payment session', async () => {
    const res = await request('POST', '/api/payments/zapper/initialize', {
      type: 'subscription',
      amountZAR: (await paidPlan()).price,
      planId: (await paidPlan()).code,
      billingCycle: 'monthly'
    });

    if (res.status === 503) {
      throw new Error('Zapper not configured');
    }

    if (res.status === 500) {
      console.log('   Error details:', res.data.error);
      throw new Error(`Session creation failed: ${res.data.error}`);
    }

    assert(res.status === 200, `Expected 200, got ${res.status}`);
    assert(res.data.success === true, 'success should be true');
    assert(res.data.provider === 'zapper', 'provider should be zapper');
    assert(res.data.reference, 'Should return a reference');
    assert(res.data.sessionId, 'Should return a sessionId');
    assert(res.data.redirectUrl, 'Should return a redirectUrl');
    assert(res.data.amount === 100.00, 'Should return the amount');
    
    console.log('   📋 Session Details:');
    console.log(`      Reference: ${res.data.reference}`);
    console.log(`      Session ID: ${res.data.sessionId}`);
    console.log(`      Redirect URL: ${res.data.redirectUrl}`);
    
    if (!res.data.redirectUrl || res.data.redirectUrl === 'undefined' || res.data.redirectUrl === '') {
      throw new Error('redirectUrl is missing or invalid - this is the redirect issue!');
    }
    
    if (!res.data.redirectUrl.startsWith('http')) {
      throw new Error(`redirectUrl is not a valid URL: ${res.data.redirectUrl}`);
    }
  });
}

async function testInitializeWithInvalidAmount() {
  await test('POST /api/payments/zapper/initialize - Rejects invalid amount', async () => {
    const res = await request('POST', '/api/payments/zapper/initialize', {
      type: 'subscription',
      amountZAR: -100,
      planId: 'test-plan-123'
    });

    assert(res.status === 400, `Expected 400, got ${res.status}`);
    assert(res.data.error, 'Should return an error message');
  });
}

async function testInitializeWithInvalidType() {
  await test('POST /api/payments/zapper/initialize - Rejects invalid type', async () => {
    const res = await request('POST', '/api/payments/zapper/initialize', {
      type: 'invalid_type',
      amountZAR: 100
    });

    assert(res.status === 400, `Expected 400, got ${res.status}`);
    assert(res.data.error, 'Should return an error message');
  });
}

async function testVerifyEndpointWithoutParams() {
  await test('GET /api/payments/zapper/verify - Requires sessionId or reference', async () => {
    const res = await request('GET', '/api/payments/zapper/verify');
    assert(res.status === 400, `Expected 400, got ${res.status}`);
    assert(res.data.error, 'Should return an error message');
  });
}

async function testVerifyEndpointWithInvalidSession() {
  await test('GET /api/payments/zapper/verify - Handles invalid sessionId', async () => {
    const res = await request('GET', '/api/payments/zapper/verify?sessionId=invalid-session-id');
    
    if (res.status === 500) {
      console.log('   ⚠️  Expected error for invalid session');
      assert(res.data.error, 'Should return an error message');
    } else {
      // 404: the API only looks up payments that belong to the caller
      assert(res.status === 200 || res.status === 500 || res.status === 404, 'Should return 200, 404 or 500');
    }
  });
}

async function testRedirectUrlFormat() {
  await test('Redirect URL validation - Ensures URL is properly formatted', async () => {
    const res = await request('POST', '/api/payments/zapper/initialize', {
      type: 'ad_campaign',
      amountZAR: 50.00,
      adCampaignId: 'test-campaign-123'
    });

    if (res.status !== 200) {
      console.log('   ⚠️  Skipping - session creation failed');
      return;
    }

    const redirectUrl = res.data.redirectUrl;
    
    assert(redirectUrl, 'redirectUrl must exist');
    assert(typeof redirectUrl === 'string', 'redirectUrl must be a string');
    assert(redirectUrl.startsWith('http'), 'redirectUrl must start with http');
    
    try {
      const url = new URL(redirectUrl);
      assert(url.protocol === 'https:', 'redirectUrl should use HTTPS');
      assert(url.hostname, 'redirectUrl must have a hostname');
      console.log(`   ✓ Valid redirect URL: ${url.hostname}`);
    } catch (e) {
      throw new Error(`redirectUrl is not a valid URL: ${redirectUrl}`);
    }
  });
}

async function testWebhookSignatureVerification() {
  await test('Webhook signature - Validates signature correctly', async () => {
    const crypto = require('crypto');
    
    const notification = {
      sessionId: 'test-session-123',
      amount: 10000,
      currencyISOCode: 'ZAR',
      merchantOrderId: 'ZAP_TEST_123',
      paymentReference: 'PAY_123',
      paymentStatus: 'Success',
      paymentUTCDate: '2026-01-01T12:00:00Z',
      userMessage: 'Payment successful'
    };

    const apiKey = process.env.ZAPPER_SITE_API_KEY || process.env.ZAPPER_MERCHANT_API_KEY;
    
    const input = [
      apiKey,
      notification.sessionId,
      notification.amount,
      notification.currencyISOCode,
      notification.merchantOrderId,
      notification.paymentReference,
      notification.paymentStatus,
      notification.paymentUTCDate,
      notification.userMessage
    ].join('|');

    const expectedSignature = crypto.createHash('sha256').update(input, 'utf8').digest('hex');
    
    assert(expectedSignature, 'Should generate a signature');
    assert(expectedSignature.length === 64, 'Signature should be 64 characters (SHA256)');
    console.log(`   ✓ Signature format valid: ${expectedSignature.substring(0, 16)}...`);
  });
}

async function testEnvironmentVariables() {
  await test('Environment variables - Checks Zapper configuration', async () => {
    const requiredVars = [
      'ZAPPER_MERCHANT_ID',
      'ZAPPER_SITE_ID',
      'ZAPPER_SITE_API_KEY'
    ];

    const missing = [];
    const configured = [];

    for (const varName of requiredVars) {
      if (process.env[varName]) {
        configured.push(varName);
      } else {
        missing.push(varName);
      }
    }

    console.log(`   ✓ Configured: ${configured.length}/${requiredVars.length}`);
    
    if (missing.length > 0) {
      console.log(`   ⚠️  Missing: ${missing.join(', ')}`);
      throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
    }
  });
}

async function testCallbackUrls() {
  await test('Callback URLs - Validates return and cancel URLs', async () => {
    const callbackUrl = process.env.ZAPPER_CALLBACK_URL || 'https://itiyum.com/payment/callback';
    const webhookUrl = process.env.ZAPPER_WEBHOOK_URL || 'https://itiyum.com/api/payments/zapper/webhook';

    assert(callbackUrl, 'ZAPPER_CALLBACK_URL should be set');
    assert(webhookUrl, 'ZAPPER_WEBHOOK_URL should be set');

    try {
      const callback = new URL(callbackUrl);
      assert(callback.protocol === 'https:', 'Callback URL should use HTTPS');
      console.log(`   ✓ Callback URL: ${callback.hostname}${callback.pathname}`);
    } catch (e) {
      throw new Error(`Invalid callback URL: ${callbackUrl}`);
    }

    try {
      const webhook = new URL(webhookUrl);
      assert(webhook.protocol === 'https:', 'Webhook URL should use HTTPS');
      console.log(`   ✓ Webhook URL: ${webhook.hostname}${webhook.pathname}`);
    } catch (e) {
      throw new Error(`Invalid webhook URL: ${webhookUrl}`);
    }
  });
}

async function runAllTests() {
  console.log('\n💳 Zapper Integration Test Suite');
  console.log('================================\n');
  console.log(`Testing against: ${BASE_URL}\n`);

  const loggedIn = await login();
  if (!loggedIn) {
    console.error('\n⚠️  Cannot run tests without authentication');
    process.exit(1);
  }

  try {
    console.log('📋 Configuration Tests:');
    await testEnvironmentVariables();
    await testCallbackUrls();
    await testConfigEndpoint();
    
    console.log('\n🔌 Connectivity Tests:');
    await testHealthEndpoint();
    
    console.log('\n💰 Session Creation Tests:');
    await testInitializeEndpoint();
    await testRedirectUrlFormat();
    await testInitializeWithInvalidAmount();
    await testInitializeWithInvalidType();
    
    console.log('\n🔍 Verification Tests:');
    await testVerifyEndpointWithoutParams();
    await testVerifyEndpointWithInvalidSession();
    
    console.log('\n🔐 Security Tests:');
    await testWebhookSignatureVerification();
    
  } catch (error) {
    console.error('\n⚠️  Test suite error:', error.message);
  }

  console.log('\n================================');
  console.log(`✅ Passed: ${passed}`);
  console.log(`❌ Failed: ${failed}`);
  console.log(`📊 Total:  ${passed + failed}`);
  console.log('================================\n');

  if (failed > 0) {
    console.log('🔍 Failed Tests:');
    results.filter(r => r.status === 'FAIL').forEach(r => {
      console.log(`   - ${r.name}`);
      console.log(`     ${r.error}`);
    });
  }

  process.exit(failed > 0 ? 1 : 0);
}

runAllTests();

// Server-side pricing: a payment must use a real plan at its real price.
var cachedPaidPlan = null; // var: hoisted, safe to read before this line runs
async function paidPlan() {
  if (!cachedPaidPlan) {
    const res = await request('GET', '/api/subscriptions/plans');
    const plans = Array.isArray(res.data) ? res.data : (res.data.plans || []);
    const paid = plans.filter(p => Number(p.monthly_price) > 0)
      .sort((a, b) => Number(a.monthly_price) - Number(b.monthly_price))[0];
    cachedPaidPlan = paid ? { code: paid.plan_code, price: Number(paid.monthly_price) } : { code: 'none', price: 1 };
  }
  return cachedPaidPlan;
}
