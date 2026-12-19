/**
 * Zapper Callback URL Configuration Test
 *
 * Tests that callback URLs are correctly configured for the environment
 *
 * Usage: node tests/zapper-callback-urls.test.js
 */

const http = require('http');

const BASE_URL = process.env.API_URL || 'http://localhost:3001';

let sessionCookie = null;

function request(method, path, body = null, headers = {}) {
  if (sessionCookie) headers = { Cookie: sessionCookie, ...headers };
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers: { 'Content-Type': 'application/json', ...headers }
    };

    const req = http.request(options, (res) => {
      const access = [].concat(res.headers['set-cookie'] || []).find(c => c.startsWith('access_token='));
      if (access) sessionCookie = access.split(';')[0];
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

async function testCallbackUrls() {
  console.log('🔍 Zapper Callback URL Configuration Test');
  console.log('==========================================\n');

  console.log('📋 Current Environment Configuration:');
  console.log(`   FRONTEND_URL: ${process.env.FRONTEND_URL || 'Not set'}`);
  console.log(`   API_URL: ${process.env.API_URL || 'Not set'}`);
  console.log(`   ZAPPER_CALLBACK_URL: ${process.env.ZAPPER_CALLBACK_URL || 'Not set (defaults to https://itiyum.com/payment/callback)'}`);
  console.log(`   ZAPPER_WEBHOOK_URL: ${process.env.ZAPPER_WEBHOOK_URL || 'Not set (defaults to https://itiyum.com/api/payments/zapper/webhook)'}`);

  console.log('\n📋 Expected Callback URLs in Session:');
  
  // /initialize requires a signed-in user
  if (process.env.ADMIN_PASSWORD) {
    await request('POST', '/api/auth/login', {
      email: process.env.ADMIN_EMAIL || 'admin@itiyum.com', password: process.env.ADMIN_PASSWORD
    });
  }
  const sessionRes = await request('POST', '/api/payments/zapper/initialize', {
    type: 'subscription',
    amountZAR: (await paidPlan()).price,
    planId: (await paidPlan()).code
  });

  if (sessionRes.status !== 200) {
    console.log(`   ❌ Failed to create session: ${sessionRes.data.error}`);
    return;
  }

  console.log(`   Session created: ${sessionRes.data.sessionId}`);
  console.log(`   Redirect URL: ${sessionRes.data.redirectUrl}`);

  console.log('\n⚠️  Potential Issues:');
  
  const callbackUrl = process.env.ZAPPER_CALLBACK_URL || 'https://itiyum.com/payment/callback';
  const webhookUrl = process.env.ZAPPER_WEBHOOK_URL || 'https://itiyum.com/api/payments/zapper/webhook';
  const frontendUrl = process.env.FRONTEND_URL || 'https://itiyum.com';

  if (callbackUrl.includes('itiyum.com') && !frontendUrl.includes('itiyum.com')) {
    console.log(`   ❌ MISMATCH: Callback URL points to itiyum.com but FRONTEND_URL is ${frontendUrl}`);
    console.log(`      When users complete payment, Zapper will redirect to itiyum.com`);
    console.log(`      but your app might be running on ${frontendUrl}`);
    console.log(`      This will cause the redirect to fail!`);
  }

  if (webhookUrl.includes('itiyum.com') && !process.env.API_URL?.includes('itiyum.com')) {
    console.log(`   ⚠️  Webhook URL points to itiyum.com`);
    console.log(`      Make sure this domain is accessible from Zapper's servers`);
  }

  console.log('\n💡 Recommendations:');
  console.log('   1. For staging/development, update ZAPPER_CALLBACK_URL to match your frontend domain');
  console.log('   2. For production, ensure ZAPPER_CALLBACK_URL matches FRONTEND_URL');
  console.log('   3. Update ZAPPER_WEBHOOK_URL to match your API domain');
  console.log('   4. Test the callback endpoint is accessible:');
  console.log(`      curl -I ${callbackUrl}`);
  console.log(`      curl -I ${webhookUrl}`);

  console.log('\n📋 Testing Callback Endpoint Accessibility:');
  
  try {
    const callbackTest = await testUrl(callbackUrl);
    console.log(`   ${callbackUrl}: ${callbackTest ? '✅ Accessible' : '❌ Not accessible'}`);
  } catch (e) {
    console.log(`   ${callbackUrl}: ❌ Error - ${e.message}`);
  }

  try {
    const webhookTest = await testUrl(webhookUrl);
    console.log(`   ${webhookUrl}: ${webhookTest ? '✅ Accessible' : '❌ Not accessible'}`);
  } catch (e) {
    console.log(`   ${webhookUrl}: ❌ Error - ${e.message}`);
  }
}

function testUrl(url) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const options = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || 443,
      path: parsedUrl.pathname,
      method: 'HEAD',
      timeout: 5000
    };

    const req = https.request(options, (res) => {
      resolve(res.statusCode < 500);
    });

    req.on('error', reject);
    req.end();
  });
}

const https = require('https');
testCallbackUrls().catch(console.error);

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
