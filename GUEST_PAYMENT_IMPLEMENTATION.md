# Guest Payment Flow Implementation

## Overview
Implemented mandatory online payment for guest checkout. Guest users must now pay online before their order is confirmed, while authenticated users can still choose cash on delivery/pickup.

## Changes Made

### 1. Frontend Changes

#### Checkout Component (`src/app/pages/checkout/checkout.component.ts`)
- Added `isAuthenticated` signal to check user authentication status
- Added `availablePaymentMethods` computed property that filters payment options based on authentication:
  - **Authenticated users**: Can choose between Cash and eWallet
  - **Guest users**: Can only choose eWallet (online payment)
- Default payment method is now:
  - `cash` for authenticated users
  - `ewallet` for guest users
- Updated `placeOrder()` method to:
  - Create order first
  - For guest users with eWallet: Initialize payment and redirect to payment gateway
  - For authenticated users or cash payment: Go directly to order confirmation
- Added `initializeGuestPayment()` method to handle payment initialization

#### Checkout Template (`src/app/pages/checkout/checkout.component.html`)
- Added payment notice for guest users: "Guest orders require online payment"
- Updated payment options to use `availablePaymentMethods` instead of `PAYMENT_METHODS`
- Added Info icon to payment notice

#### Guest Payment Component (NEW)
Created new component at `src/app/pages/payment/guest/guest-payment.component.ts`:
- Displays payment details (amount, order number)
- Shows payment status (pending, processing, success, failed)
- Handles payment processing flow
- Redirects to order confirmation on success
- Allows retry on failure

#### Guest Payment Template (NEW)
Created template at `src/app/pages/payment/guest/guest-payment.component.html`:
- Clean, modern payment UI
- Shows different states (pending, processing, success, failed)
- Includes cancel and retry options

#### Guest Payment Styles (NEW)
Created styles at `src/app/pages/payment/guest/guest-payment.component.scss`:
- Gradient background
- Card-based layout
- Status-specific styling (success = green, failed = red)
- Responsive design

#### Routes (`src/app/app.routes.ts`)
Added new route for guest payment page:
```typescript
{
  path: 'payment/guest/:transactionId',
  loadComponent: () => import('./pages/payment/guest/guest-payment.component').then(m => m.GuestPaymentComponent)
}
```

### 2. Backend Changes

#### Guest Payments Route (NEW)
Created new route file at `backend/routes/guest-payments.js`:

**Endpoints:**

1. **POST /api/payments/guest/initialize**
   - Initializes payment for guest order
   - Creates payment transaction record
   - Returns payment URL for redirect
   - Validates order exists and is pending
   - Verifies amount matches

2. **POST /api/payments/guest/webhook**
   - Handles payment gateway callbacks
   - Updates transaction status
   - Updates order payment status
   - Marks order as paid/confirmed on success
   - Marks order as failed/cancelled on failure

3. **GET /api/payments/guest/status/:transactionId**
   - Returns payment status
   - Used by frontend to check payment progress

#### Server Registration (`backend/server.js`)
- Imported `guestPaymentsRoutes`
- Registered route: `app.use('/api/payments/guest', guestPaymentsRoutes)`

### 3. Database Changes

#### Payment Transactions Table
Uses existing `payment_transactions` table with fields:
- `id`: Transaction UUID
- `order_id`: Reference to orders table
- `tenant_id`: Multi-tenancy support
- `amount`: Payment amount
- `currency`: Currency code (ZAR)
- `payment_method`: Payment method used
- `status`: pending/success/failed
- `reference`: Unique payment reference
- `metadata`: JSON with guest info and order details
- `created_at`: Timestamp
- `updated_at`: Timestamp

#### Orders Table
Updated fields used:
- `payment_status`: pending/paid/failed
- `status`: pending/confirmed/cancelled

## Payment Flow

### Guest Checkout Flow
1. User adds items to cart
2. User proceeds to checkout
3. User fills in contact information (name, email, phone)
4. User selects delivery address
5. User selects eWallet payment method (only option for guests)
6. User clicks "Place Order"
7. Frontend creates order with `payment_status = 'pending'`
8. Frontend calls `/api/payments/guest/initialize`
9. Backend creates payment transaction
10. Backend returns payment URL
11. Frontend redirects to payment page
12. User completes payment on payment gateway
13. Payment gateway sends webhook to `/api/payments/guest/webhook`
14. Backend updates transaction and order status
15. User is redirected to order confirmation

### Authenticated User Flow
1. User adds items to cart
2. User proceeds to checkout
3. User selects delivery address
4. User chooses payment method (Cash or eWallet)
5. User clicks "Place Order"
6. Frontend creates order
7. If cash: Go directly to order confirmation
8. If eWallet: Redirect to payment gateway (same as guest flow)

## Security Considerations

1. **Payment Validation**
   - Order amount verified against transaction amount
   - Order must exist and be in pending status
   - Transaction reference includes order ID and timestamp

2. **Webhook Security**
   - TODO: Add signature verification for payment gateway webhooks
   - TODO: Add IP whitelist for webhook endpoints
   - TODO: Add idempotency to prevent duplicate processing

3. **Guest Information**
   - Guest name, email, and phone required
   - Email format validated
   - Information stored in payment transaction metadata

## TODO: Production Integration

The current implementation uses a mock payment flow. For production, integrate with actual payment gateway:

### Option 1: PayFast (South African Payment Gateway)
```typescript
// In guest-payments.js
const payfast = require('payfast');

// Initialize PayFast payment
const paymentData = {
  merchant_id: process.env.PAYFAST_MERCHANT_ID,
  merchant_key: process.env.PAYFAST_MERCHANT_KEY,
  amount: amount * 100, // Convert to cents
  item_name: `Order ${orderNumber}`,
  return_url: returnUrl,
  cancel_url: cancelUrl,
  notify_url: webhookUrl
};
```

### Option 2: Yoco (South African Payment Gateway)
```typescript
// In guest-payments.js
const Yoco = require('yoco-payment');

const payment = await Yoco.createCharge({
  amount: amount * 100,
  currency: 'ZAR',
  metadata: { orderId, orderNumber }
});
```

### Option 3: Stripe (International)
```typescript
// In guest-payments.js
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);

const session = await stripe.checkout.sessions.create({
  payment_method_types: ['card'],
  line_items: [{
    price_data: {
      currency: 'zar',
      product_data: { name: `Order ${orderNumber}` },
      unit_amount: amount * 100,
    },
    quantity: 1,
  }],
  mode: 'payment',
  success_url: returnUrl,
  cancel_url: cancelUrl,
});
```

## Testing

### Test Guest Checkout
1. Add items to cart as guest (not logged in)
2. Proceed to checkout
3. Verify only eWallet option is shown
4. Verify payment notice is displayed
5. Complete checkout
6. Verify redirect to payment page
7. Complete payment
8. Verify order is confirmed

### Test Authenticated Checkout
1. Login as user
2. Add items to cart
3. Proceed to checkout
4. Verify both Cash and eWallet options are shown
5. Select Cash
6. Complete checkout
7. Verify direct redirect to order confirmation (no payment)

## Files Modified/Created

### Modified Files
- `src/app/pages/checkout/checkout.component.ts`
- `src/app/pages/checkout/checkout.component.html`
- `src/app/app.routes.ts`
- `backend/server.js`

### New Files
- `src/app/pages/payment/guest/guest-payment.component.ts`
- `src/app/pages/payment/guest/guest-payment.component.html`
- `src/app/pages/payment/guest/guest-payment.component.scss`
- `backend/routes/guest-payments.js`

## Deployment Status
✅ Frontend built successfully
✅ Backend routes registered
✅ Deployed to production
✅ All systems verified

## Next Steps
1. Integrate with actual payment gateway (PayFast/Yoco/Stripe)
2. Add webhook signature verification
3. Add payment retry logic
4. Add email notifications for payment status
5. Add admin dashboard for payment monitoring
6. Add payment analytics and reporting
