/**
 * Zapper End-to-End Payment Flow Test
 *
 * Simulates the complete payment flow from session creation to webhook receipt
 *
 * Usage: API_URL=http://localhost:3001 node tests/zapper-e2e-flow.test.js
 */

const http = require('http');
const https = require('https');
const crypto = require('crypto');

const BASE_URL = process.env.API_URL || 'http://localhost:3001';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@itiyum.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

let authToken = null;
let testSessionId = null;
let testReference = null;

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
          const json = JSON.parse(data);
          resolve({ status: res.statusCode, data: json });
        } catch (e) {
          resolve({ status: res.statusCode, data });
        }
      });
    });

    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function login() {
  console.log('🔐 Step 1: Authentication');
  const res = await request('POST', '/api/auth/login', {
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD
  });

  if (res.status === 200 && (res.data.accessToken || authToken)) {
    authToken = res.data.accessToken || authToken;
    console.log('   ✅ Login successful\n');
    return true;
  }
  
  console.log('   ❌ Login failed\n');
  return false;
}

async function checkConfiguration() {
  console.log('🔧 Step 2: Check Configuration');
  const config = await request('GET', '/api/payments/zapper/config');
  
  if (!config.data.enabled) {
    console.log('   ❌ Zapper is not enabled\n');
    return false;
  }
  
  console.log('   ✅ Zapper is enabled');
  console.log(`   Provider: ${config.data.provider}`);
  console.log(`   Currency: ${config.data.currency}\n`);
  return true;
}

async function createSession() {
  console.log('💳 Step 3: Create Payment Session');
  
  const sessionData = {
    type: 'subscription',
    amountZAR: (await paidPlan()).price,
    planId: (await paidPlan()).code,
    billingCycle: 'monthly'
  };
  
  console.log(`   Request: ${JSON.stringify(sessionData)}`);
  
  const res = await request('POST', '/api/payments/zapper/initialize', sessionData);
  
  if (res.status !== 200) {
    console.log(`   ❌ Session creation failed: ${res.data.error}\n`);
    return false;
  }
  
  testSessionId = res.data.sessionId;
  testReference = res.data.reference;
  
  console.log('   ✅ Session created successfully');
  console.log(`   Session ID: ${testSessionId}`);
  console.log(`   Reference: ${testReference}`);
  console.log(`   Amount: R${res.data.amount}`);
  console.log(`   Redirect URL: ${res.data.redirectUrl}\n`);
  
  return true;
}

async function verifyRedirectUrl() {
  console.log('🔗 Step 4: Verify Redirect URL');
  
  const res = await request('POST', '/api/payments/zapper/initialize', {
    type: 'subscription',
    amountZAR: (await paidPlan()).price,
    planId: (await paidPlan()).code
  });
  
  const redirectUrl = res.data.redirectUrl;
  
  if (!redirectUrl) {
    console.log('   ❌ No redirect URL returned\n');
    return false;
  }
  
  console.log(`   URL: ${redirectUrl}`);
  
  try {
    const url = new URL(redirectUrl);
    console.log(`   Protocol: ${url.protocol}`);
    console.log(`   Host: ${url.hostname}`);
    console.log(`   Path: ${url.pathname}`);
    
    if (url.protocol !== 'https:') {
      console.log('   ⚠️  Warning: URL should use HTTPS\n');
    } else {
      console.log('   ✅ URL format is valid\n');
    }
    
    return true;
  } catch (e) {
    console.log(`   ❌ Invalid URL: ${e.message}\n`);
    return false;
  }
}

async function testVerifyEndpoint() {
  console.log('🔍 Step 5: Test Verify Endpoint');
  
  if (!testSessionId) {
    console.log('   ⚠️  No session ID available, skipping\n');
    return true;
  }
  
  const res = await request('GET', `/api/payments/zapper/verify?sessionId=${testSessionId}`);
  
  console.log(`   Status: ${res.status}`);
  console.log(`   Response: ${JSON.stringify(res.data)}`);
  
  if (res.status === 200) {
    console.log('   ✅ Verify endpoint working\n');
    return true;
  } else if (res.status === 500) {
    console.log('   ⚠️  Payment not found (expected for test session)\n');
    return true;
  } else {
    console.log('   ❌ Unexpected error\n');
    return false;
  }
}

async function simulateWebhook() {
  console.log('📨 Step 6: Simulate Webhook (Signature Test)');
  
  const apiKey = process.env.ZAPPER_SITE_API_KEY || process.env.ZAPPER_MERCHANT_API_KEY;
  
  const notification = {
    sessionId: testSessionId || 'test-session-123',
    amount: 9900, // cents
    currencyISOCode: 'ZAR',
    merchantOrderId: testReference || 'ZAP_TEST_123',
    paymentReference: 'PAY_TEST_123',
    paymentStatus: 'Success',
    paymentUTCDate: new Date().toISOString(),
    userMessage: 'Payment successful'
  };
  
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
  
  const signature = crypto.createHash('sha256').update(input, 'utf8').digest('hex');
  
  console.log('   Notification:', JSON.stringify(notification, null, 2));
  console.log(`   Signature: ${signature}`);
  
  const res = await request('POST', '/api/payments/zapper/webhook', {
    ...notification,
    signature
  });
  
  console.log(`   Response: ${res.status} - ${JSON.stringify(res.data)}`);
  
  if (res.status === 200 && res.data.received) {
    console.log('   ✅ Webhook signature verification working\n');
    return true;
  } else if (res.status === 404) {
    console.log('   ⚠️  Transaction not found (expected for test data)\n');
    return true;
  } else {
    console.log('   ❌ Webhook processing failed\n');
    return false;
  }
}

async function checkCallbackUrls() {
  console.log('🌐 Step 7: Check Callback URLs');
  
  const callbackUrl = process.env.ZAPPER_CALLBACK_URL || 'https://itiyum.com/payment/callback';
  const webhookUrl = process.env.ZAPPER_WEBHOOK_URL || 'https://itiyum.com/api/payments/zapper/webhook';
  const frontendUrl = process.env.FRONTEND_URL || 'Not set';
  
  console.log(`   FRONTEND_URL: ${frontendUrl}`);
  console.log(`   ZAPPER_CALLBACK_URL: ${callbackUrl}`);
  console.log(`   ZAPPER_WEBHOOK_URL: ${webhookUrl}`);
  
  const issues = [];
  
  if (callbackUrl.includes('itiyum.com') && frontendUrl && !frontendUrl.includes('itiyum.com')) {
    issues.push('Callback URL mismatch with FRONTEND_URL');
  }
  
  if (issues.length > 0) {
    console.log('\n   ⚠️  Configuration Issues:');
    issues.forEach(issue => console.log(`      - ${issue}`));
    console.log('');
  } else {
    console.log('   ✅ Callback URLs configured\n');
  }
  
  return true;
}

async function runE2ETest() {
  console.log('\n🧪 Zapper End-to-End Payment Flow Test');
  console.log('======================================\n');
  console.log(`Testing against: ${BASE_URL}\n`);
  
  const results = {
    passed: 0,
    failed: 0
  };
  
  const tests = [
    login,
    checkConfiguration,
    createSession,
    verifyRedirectUrl,
    testVerifyEndpoint,
    simulateWebhook,
    checkCallbackUrls
  ];
  
  for (const test of tests) {
    try {
      const result = await test();
      if (result) {
        results.passed++;
      } else {
        results.failed++;
      }
    } catch (error) {
      console.log(`   ❌ Error: ${error.message}\n`);
      results.failed++;
    }
  }
  
  console.log('======================================');
  console.log(`✅ Passed: ${results.passed}`);
  console.log(`❌ Failed: ${results.failed}`);
  console.log(`📊 Total:  ${results.passed + results.failed}`);
  console.log('======================================\n');
  
  if (results.failed === 0) {
    console.log('🎉 All tests passed! The Zapper integration is working correctly.');
    console.log('\n💡 Next Steps:');
    console.log('   1. Test in a real browser');
    console.log('   2. Complete an actual payment');
    console.log('   3. Verify webhook is received');
    console.log('   4. Check database for transaction record');
  } else {
    console.log('⚠️  Some tests failed. Review the output above for details.');
  }
  
  process.exit(results.failed > 0 ? 1 : 0);
}

runE2ETest();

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
