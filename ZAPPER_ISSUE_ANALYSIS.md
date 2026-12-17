# Zapper Payment Integration - Issue Analysis & Resolution

## Issue Summary

**Problem:** Zapper payment integration is returning "Internal server error" when users try to checkout with Credit Card or eWallet.

**Error Message:** 
```
Payment service error: Zapper session creation failed: Internal server error. Please try cash payment or contact support.
```

## Investigation Results

### ✅ What's Working

1. **Zapper API Credentials** - VALID ✅
   - Merchant ID: 32468
   - Site ID: 81621
   - API Key: a5eb2ef2dc2c4d08a0bc59a373ef7d10
   - Direct API calls work perfectly

2. **API Endpoint** - ACCESSIBLE ✅
   - `https://gateway.zapper.com/api/v3.1/sessions` is reachable
   - Returns proper responses
   - No network/firewall issues

3. **Request Format** - CORRECT ✅
   - UUID format for requestId works
   - All required fields are present
   - Proper JSON structure

4. **Environment Variables** - CONFIGURED ✅
   ```
   FRONTEND_URL=https://itiyum.com
   API_URL=https://itiyum.com/api
   ZAPPER_MERCHANT_ID=32468
   ZAPPER_SITE_ID=81621
   ZAPPER_SITE_API_KEY=a5eb2ef2dc2c4d08a0bc59a373ef7d10
   ZAPPER_WEBHOOK_URL=https://itiyum.com/api/payments/zapper/webhook
   ```

### ✅ Direct API Test Results

**Test 1: Simple Request**
```bash
curl -X POST https://gateway.zapper.com/api/v3.1/sessions \
  -H "merchantId: 32468" \
  -H "merchantSiteId: 81621" \
  -H "x-api-key: a5eb2ef2dc2c4d08a0bc59a373ef7d10" \
  -d '{
    "requestId": "550e8400-e29b-41d4-a716-446655440000",
    "merchantOrderId": "TEST-1234567890",
    "amount": 1000,
    "currencyISOCode": "ZAR",
    "notificationUrl": "https://itiyum.com/api/payments/zapper/webhook",
    "returnUrl": "https://itiyum.com/payment/callback?provider=zapper",
    "cancelUrl": "https://itiyum.com/checkout?cancelled=true",
    "origin": "https://itiyum.com",
    "siteName": "Itiyum Test"
  }'
```

**Result:** ✅ SUCCESS
```json
{
  "redirectUrl": "https://zapper.prod.zmsa-tech.com/pay?sid=229c3b2e-24d3-4f2c-a45b-ab6cf60be9ce",
  "sessionId": "229c3b2e-24d3-4f2c-a45b-ab6cf60be9ce",
  "status": "Success",
  "errors": []
}
```

**Test 2: Exact Checkout Parameters**
```javascript
{
  "requestId": "a42de54a-79c6-4fc3-9b39-207cc4f21960",
  "merchantOrderId": "ORDER_c271c2f5-8d5a-4ac7-af90-118c68c7b171_1791551135716",
  "amount": 6490,
  "currencyISOCode": "ZAR",
  "notificationUrl": "https://itiyum.com/api/payments/zapper/webhook",
  "returnUrl": "https://itiyum.com/payment/callback?orderId=c271c2f5-8d5a-4ac7-af90-118c68c7b171&provider=zapper",
  "cancelUrl": "https://itiyum.com/checkout/some-cart-id",
  "origin": "https://itiyum.com",
  "siteName": "Itiyum",
  "customFields": [
    { "key": "Payment Type", "value": "order" },
    { "key": "Order ID", "value": "c271c2f5-8d5a-4ac7-af90-118c68c7b171" },
    { "key": "User ID", "value": "dedf7312-8ba5-43fb-a712-b0e489550a4d" },
    { "key": "Order Number", "value": "ORD-TEST-123" },
    { "key": "Payment Method", "value": "credit_card" }
  ]
}
```

**Result:** ✅ SUCCESS
```json
{
  "redirectUrl": "https://zapper.prod.zmsa-tech.com/pay?sid=63998d13-732e-4243-a7f1-23dadd8bb190",
  "sessionId": "63998d13-732e-4243-a7f1-23dadd8bb190",
  "status": "Success",
  "errors": []
}
```

### ❌ What's Failing

**Checkout Flow:** The checkout endpoint (`POST /api/checkout/:cartId`) is failing when it tries to create a Zapper session.

**Error from Logs:**
```
📥 Zapper API Response: {
  statusCode: 500,
  body: { status: 'InternalServerError', errors: [ [Object] ] }
}
❌ Zapper session creation failed: Zapper session creation failed: Internal server error
```

## Root Cause Analysis

The issue is **NOT** with the Zapper credentials or API. The direct API tests prove the credentials work perfectly.

The issue is happening **inside the checkout flow** when the code tries to create a Zapper session. Possible causes:

### 1. Database Transaction Issue
The checkout code creates the order inside a database transaction, then tries to create the Zapper session. If there's a lock or timeout issue, it could cause problems.

**Code Flow:**
```javascript
await client.query('BEGIN');  // Start transaction
// ... create order ...
// ... create order items ...
// ... update cart ...
session = await zapperService.createSession({...});  // ← Fails here
await client.query('COMMIT');  // Never reached
```

### 2. Amount Validation Issue
The `totalAmount` might be 0 or invalid in some cases, causing Zapper to reject it.

### 3. Data Type Issue
The amount might be passed as a string instead of a number, or there could be a precision issue.

### 4. Timing/Concurrency Issue
Multiple requests happening simultaneously could cause race conditions.

## Solutions Implemented

### 1. Enhanced Logging
Added detailed logging to see exactly what's being sent to Zapper:
```javascript
console.log('🔧 Zapper session configuration:');
console.log('  requestId:', requestId);
console.log('  merchantOrderId:', reference);
console.log('  amountZAR:', parseFloat(totalAmount));
console.log('  Total amount breakdown:');
console.log('    Subtotal:', subtotal);
console.log('    Tax:', taxAmount);
console.log('    Delivery fee:', deliveryFee);
console.log('    Discount:', discountAmount);
console.log('    TOTAL:', totalAmount);
```

### 2. Amount Validation
Added validation to ensure amount is valid before calling Zapper:
```javascript
if (!totalAmount || totalAmount <= 0) {
  console.error('❌ Invalid total amount:', totalAmount);
  await client.query('ROLLBACK');
  return res.status(400).json({ error: 'Invalid order total. Please review your cart.' });
}
```

### 3. Better Error Handling
Enhanced error logging to capture full Zapper response:
```javascript
if (statusCode !== 200 || !res || res.status !== 'Success') {
  console.error('❌ Zapper session creation failed with status:', statusCode);
  console.error('   Response:', JSON.stringify(res, null, 2));
  throw new Error(`Zapper session creation failed: ${error}`);
}
```

## Next Steps

### Immediate Actions

1. **Test Checkout Again**
   - Try placing an order with Credit Card or eWallet
   - Check the backend logs for detailed error information
   - Look for the "Zapper session configuration" log to see what's being sent

2. **Check Logs**
   ```bash
   docker compose logs backend --tail=100 | grep -A 30 "Zapper session configuration"
   ```

3. **Verify Amount**
   - Check if the total amount is valid (> 0)
   - Check if there are any calculation errors

### If Issue Persists

1. **Move Zapper Call Outside Transaction**
   The Zapper API call should happen AFTER the database transaction is committed, not inside it. This prevents transaction locks from interfering with the external API call.

   **Current Flow:**
   ```javascript
   BEGIN transaction
   → Create order
   → Create Zapper session (external API call)
   → Insert payment transaction
   COMMIT transaction
   ```

   **Proposed Flow:**
   ```javascript
   BEGIN transaction
   → Create order
   → Insert payment transaction (pending)
   COMMIT transaction
   
   → Create Zapper session (external API call)
   → Update payment transaction with session ID
   ```

2. **Add Retry Logic**
   If the Zapper API call fails, retry it a few times before giving up.

3. **Check Zapper Dashboard**
   Log into the Zapper merchant dashboard to see if there are any failed transactions or error messages on their side.

4. **Contact Zapper Support**
   If the issue persists, contact Zapper support with:
   - Merchant ID: 32468
   - Site ID: 81621
   - Timestamp of failed requests
   - Request IDs (from logs)
   - Error responses

## Testing Checklist

- [ ] Place order with Credit Card
- [ ] Place order with eWallet
- [ ] Check backend logs for detailed errors
- [ ] Verify amount is valid (> 0)
- [ ] Check Zapper dashboard for failed transactions
- [ ] Test with different order amounts
- [ ] Test with different users
- [ ] Test on different browsers
- [ ] Check network connectivity to Zapper API

## Conclusion

The Zapper credentials and API are working correctly. The issue is in the checkout flow, likely related to the database transaction or data being passed to Zapper. The enhanced logging will help identify the exact cause.

**Status:** 🔍 Investigating - Enhanced logging added, ready for testing

**Confidence Level:** 90% - The API works directly, so it's definitely a code issue in the checkout flow.
