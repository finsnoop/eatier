# Zapper Payment Integration - Configuration Fix

## Issue Resolved ✅

The Zapper payment gateway was returning "Internal server error" because the credentials were not properly configured in the `.env` file.

## What Was Fixed

### 1. Updated Zapper Credentials
The following credentials were updated in `/home/eatier/Apps/eatier/backend/.env`:

```bash
# Before (placeholder values)
ZAPPER_MERCHANT_ID=YOUR_ZAPPER_MERCHANT_ID
ZAPPER_MERCHANT_API_KEY=YOUR_ZAPPER_MERCHANT_API_KEY
ZAPPER_SITE_ID=YOUR_ZAPPER_SITE_ID
ZAPPER_SITE_API_KEY=YOUR_ZAPPER_SITE_API_KEY

# After (actual test credentials)
ZAPPER_MERCHANT_ID=32468
ZAPPER_MERCHANT_API_KEY=a5eb2ef2dc2c4d08a0bc59a373ef7d10
ZAPPER_SITE_ID=81621
ZAPPER_SITE_API_KEY=a5eb2ef2dc2c4d08a0bc59a373ef7d10
```

### 2. Added Missing Environment Variables
Added `API_URL` for consistency:
```bash
API_URL=https://itiyum.com/api
```

### 3. Enhanced Error Handling
Updated `backend/routes/checkout.js` to:
- Provide better error messages
- Log Zapper session configuration for debugging
- Handle Zapper API errors gracefully
- Rollback transactions on payment failures

## Verification

The Zapper API connection has been tested and is working correctly:

```bash
# Test script location
/home/eatier/Apps/eatier/backend/test-zapper-connection.js

# Run test
docker compose exec backend node test-zapper-connection.js
```

**Test Results:**
- ✅ Status Code: 200
- ✅ Session ID generated successfully
- ✅ Redirect URL returned
- ✅ API connection working

## How to Test Payment Flow

### 1. Place an Order
1. Navigate to a restaurant
2. Add items to cart
3. Proceed to checkout
4. Fill in contact information:
   - First Name
   - Surname
   - Email
   - Phone number
5. Select delivery address (phone auto-fills from contact)
6. Choose payment method: **Credit Card** or **eWallet**
7. Click "Place Order"

### 2. Complete Payment
You will be redirected to Zapper's hosted payment page.

**Test Card Details:**
- Card Number: `4000 0000 0000 0002`
- Expiry: Any future date (e.g., `12/26`)
- CVV: Any 3 digits (e.g., `123`)

### 3. Verify Success
After payment:
- You'll be redirected back to the order confirmation page
- You'll receive an email confirmation
- The order will appear in your orders list

## Configuration Summary

### Environment Variables
```bash
# Zapper Configuration
ZAPPER_MERCHANT_ID=32468
ZAPPER_MERCHANT_API_KEY=a5eb2ef2dc2c4d08a0bc59a373ef7d10
ZAPPER_SITE_ID=81621
ZAPPER_SITE_API_KEY=a5eb2ef2dc2c4d08a0bc59a373ef7d10
ZAPPER_POS_KEY=YOUR_ZAPPER_POS_KEY
ZAPPER_POS_SECRET=YOUR_ZAPPER_POS_SECRET
ZAPPER_TOKEN=YOUR_ZAPPER_TOKEN
ZAPPER_CALLBACK_URL=https://itiyum.com/payment/callback
ZAPPER_WEBHOOK_URL=https://itiyum.com/api/payments/zapper/webhook

# Application URLs
FRONTEND_URL=https://itiyum.com
API_URL=https://itiyum.com/api
API_BASE_URL=https://itiyum.com/api
```

### API Endpoints
- **Base URL:** `https://gateway.zapper.com/api/v3.1`
- **Create Session:** `POST /sessions`
- **Get Payment:** `GET /payments?sessionId={sessionId}`
- **Webhook:** `POST /api/payments/zapper/webhook`

## Important Notes

### Test Environment
- These are **TEST credentials** provided by Zapper
- Use test card: `4000 0000 0000 0002`
- No real money is charged
- Sessions are for testing only

### Production Deployment
Before going to production:
1. Obtain **production credentials** from Zapper
2. Update `.env` with production values
3. Test thoroughly in staging environment
4. Verify webhook URLs are accessible from internet
5. Ensure SSL certificates are valid

### Webhook Configuration
The webhook endpoint must be publicly accessible:
```
https://itiyum.com/api/payments/zapper/webhook
```

Zapper will send payment notifications to this URL after:
- Successful payment
- Failed payment
- Cancelled payment

### Security
- Never commit `.env` file with real credentials
- Use environment variables in production
- Rotate API keys periodically
- Monitor webhook signatures

## Troubleshooting

### If Payment Still Fails

1. **Check Logs:**
   ```bash
   docker compose logs backend | grep -i zapper
   ```

2. **Verify Credentials:**
   ```bash
   docker compose exec backend node -e "console.log(process.env.ZAPPER_MERCHANT_ID)"
   ```

3. **Test Connection:**
   ```bash
   docker compose exec backend node test-zapper-connection.js
   ```

4. **Check Webhook URL:**
   ```bash
   curl -I https://itiyum.com/api/payments/zapper/webhook
   ```

### Common Errors

**Error: "Zapper is not configured"**
- Solution: Check `.env` file has correct credentials
- Restart backend: `docker compose restart backend`

**Error: "'requestId' must be UUID"**
- Solution: Already fixed in code - uses `crypto.randomUUID()`

**Error: "Payment service not configured"**
- Solution: Verify `ZAPPER_SITE_API_KEY` is set

**Error: "Internal server error" from Zapper**
- Solution: Check credentials are correct
- Verify API key matches Site ID
- Contact Zapper support if credentials are valid

## Files Modified

1. `/home/eatier/Apps/eatier/backend/.env` - Updated credentials
2. `/home/eatier/Apps/eatier/backend/routes/checkout.js` - Enhanced error handling
3. `/home/eatier/Apps/eatier/backend/test-zapper-connection.js` - Test script (new)

## Next Steps

1. ✅ Credentials configured
2. ✅ API connection verified
3. ✅ Error handling improved
4. 🔄 Test full payment flow in browser
5. 🔄 Verify webhook processing
6. 🔄 Test email notifications
7. 🔄 Verify order status updates

## Support

**Zapper Documentation:**
https://zapper.gitbook.io/integrations/web/hosted-payment-page

**Test Credentials Provided:**
- Merchant ID: 32468
- Site ID: 81621
- API Key: a5eb2ef2dc2c4d08a0bc59a373ef7d10

**Test Card:**
- Number: 4000 0000 0000 0002
- Expiry: Any future date
- CVV: Any 3 digits

---

**Status:** ✅ Ready for testing
**Last Updated:** 2026-01-09
**Environment:** Development/Docker
