const express = require('express');

// Itiyum is a South African platform; all amounts are ZAR (R).
const DEFAULT_COUNTRY = 'South Africa';
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken } = require('../middleware/auth');
const { calculateDeliveryFee, formatAddress, BASE_DELIVERY_FEE, PRICE_PER_KM, MIN_DELIVERY_FEE, MAX_DELIVERY_FEE } = require('../services/distanceCalculator');
const zapperService = require('../services/zapperService');
const { v4: uuidv4 } = require('uuid');
const { sendOrderConfirmation } = require('../services/emailService');
const { businessHasFeature } = require('../services/subscriptionService');
const webhooks = require('../services/webhookDispatcher');
const marketing = require('../services/marketingService');
const crypto = require('crypto');
const { priceItemsFromMenu, PricingError, round2 } = require('../utils/orderPricing');

// Apply authentication to all routes
router.use(authenticateToken);

// ============================================================================
// POST /api/checkout/:cartId/calculate-delivery - Calculate delivery fee
// ============================================================================
router.post('/:cartId/calculate-delivery', async (req, res) => {
  try {
    const userId = req.user.userId;
    const tenantId = req.user.tenant_id;
    const { cartId } = req.params;
    const { deliveryAddress } = req.body;

    if (!deliveryAddress || !deliveryAddress.addressLine1 || !deliveryAddress.city) {
      return res.status(400).json({ error: 'Complete delivery address is required' });
    }

    // Get cart with business address
    const cartResult = await pool.query(`
      SELECT sc.*, b.address as business_address, b.latitude as business_lat, b.longitude as business_lng
      FROM shopping_carts sc
      JOIN businesses b ON sc.business_id = b.id
      WHERE sc.id = $1 AND sc.user_id = $2 AND sc.tenant_id = $3 AND sc.status = 'active'
      FOR UPDATE OF sc
    `, [cartId, userId, tenantId]);

    if (cartResult.rows.length === 0) {
      return res.status(404).json({ error: 'Cart not found' });
    }

    const cart = cartResult.rows[0];
    const businessAddress = cart.business_address;

    if (!businessAddress) {
      return res.status(400).json({ error: 'Business address not configured' });
    }

    // Format customer address
    const customerAddress = formatAddress({
      street: deliveryAddress.addressLine1,
      city: deliveryAddress.city,
      state: deliveryAddress.state,
      postalCode: deliveryAddress.postalCode,
      country: deliveryAddress.country || DEFAULT_COUNTRY
    });

    // Calculate delivery fee
    const deliveryInfo = await calculateDeliveryFee(businessAddress, customerAddress);

    res.json({
      success: true,
      deliveryFee: deliveryInfo.deliveryFee,
      distanceKm: deliveryInfo.distanceKm,
      duration: deliveryInfo.duration,
      distanceText: deliveryInfo.distanceText,
      pricingBreakdown: {
        baseFee: BASE_DELIVERY_FEE,
        pricePerKm: PRICE_PER_KM,
        distance: deliveryInfo.distanceKm,
        calculatedFee: deliveryInfo.deliveryFee,
        minFee: MIN_DELIVERY_FEE,
        maxFee: MAX_DELIVERY_FEE
      }
    });
  } catch (error) {
    console.error('Error calculating delivery fee:', error);
    res.status(500).json({ 
      error: 'Failed to calculate delivery fee' 
    });
  }
});

// ============================================================================
// GET /api/checkout/:cartId/summary - Get checkout summary
// ============================================================================
router.get('/:cartId/summary', async (req, res) => {
  try {
    const userId = req.user.userId;
    const tenantId = req.user.tenant_id;
    const { cartId } = req.params;

    // Get cart with items
    const cartResult = await pool.query(`
      SELECT 
        sc.*,
        b.business_name,
        b.logo_url as business_logo,
        b.address as business_address,
        b.phone as business_phone,
        (
          SELECT json_agg(json_build_object(
            'id', ci.id,
            'menuItemId', ci.menu_item_id,
            'itemName', ci.item_name,
            'itemDescription', ci.item_description,
            'itemImageUrl', ci.item_image_url,
            'quantity', ci.quantity,
            'unitPrice', ci.unit_price,
            'totalPrice', ci.total_price,
            'customizations', ci.customizations,
            'specialInstructions', ci.special_instructions
          ) ORDER BY ci.created_at)
          FROM cart_items ci WHERE ci.cart_id = sc.id
        ) as items
      FROM shopping_carts sc
      JOIN businesses b ON sc.business_id = b.id
      WHERE sc.id = $1 AND sc.user_id = $2 AND sc.tenant_id = $3
    `, [cartId, userId, tenantId]);

    if (cartResult.rows.length === 0) {
      return res.status(404).json({ error: 'Cart not found' });
    }

    const cart = cartResult.rows[0];

    if (cart.status === 'converted') {
      // Look up the order for this cart
      const orderLookup = await pool.query(
        `SELECT id, order_number FROM orders WHERE id IN (
           SELECT order_id FROM order_items WHERE cart_id = $1 LIMIT 1
         ) OR (business_id = $2 AND user_id = $3 AND created_at >= $4 ORDER BY created_at DESC LIMIT 1)`,
        [cartId, cart.business_id, userId, new Date(Date.now() - 24 * 60 * 60 * 1000)]
      ).catch(() => ({ rows: [] }));

      return res.status(410).json({
        error: 'This cart has already been checked out',
        code: 'CART_CONVERTED',
        order: orderLookup.rows[0] || null
      });
    }

    // Get user's saved addresses
    const addressesResult = await pool.query(`
      SELECT * FROM user_delivery_addresses
      WHERE user_id = $1 AND tenant_id = $2 AND is_active = true
      ORDER BY is_default DESC, created_at DESC
    `, [userId, tenantId]);

    // Calculate delivery fee based on distance (if delivery order)
    let deliveryFee = 0;
    let deliveryInfo = null;

    if (cart.order_type === 'delivery') {
      // Check if address is provided via query params
      const { addressId, addressLine1, city } = req.query;
      
      let customerAddress = null;
      
      if (addressId) {
        // Use saved address
        const savedAddr = addressesResult.rows.find(a => a.id === addressId);
        if (savedAddr) {
          customerAddress = formatAddress({
            street: savedAddr.address_line1,
            city: savedAddr.city,
            state: savedAddr.state,
            postalCode: savedAddr.postal_code,
            country: savedAddr.country || DEFAULT_COUNTRY
          });
        }
      } else if (addressLine1 && city) {
        // Use provided address
        customerAddress = formatAddress({
          street: addressLine1,
          city: city,
          country: DEFAULT_COUNTRY
        });
      }
      
      if (customerAddress && cart.business_address) {
        try {
          deliveryInfo = await calculateDeliveryFee(cart.business_address, customerAddress);
          deliveryFee = deliveryInfo.deliveryFee;
          console.log(`💰 Delivery fee calculated: R${deliveryFee} for ${deliveryInfo.distanceKm}km`);
        } catch (err) {
          console.error('Error calculating delivery fee:', err.message);
          // Use default fee on error
          deliveryFee = BASE_DELIVERY_FEE + (5 * PRICE_PER_KM);
          deliveryInfo = {
            distanceKm: 5,
            deliveryFee: deliveryFee,
            duration: '20-30 mins',
            error: 'Distance service unavailable'
          };
        }
      } else {
        console.log('💰 Delivery fee: 0 ZAR (no address provided yet)');
      }
    }

    const taxRate = 0.15; // 15% VAT (South Africa)
    const subtotal = parseFloat(cart.subtotal) || 0;
    const taxAmount = subtotal * taxRate;
    const discountAmount = parseFloat(cart.discount_amount) || 0;
    const totalAmount = subtotal + taxAmount + deliveryFee - discountAmount;

    res.json({
      cart: {
        id: cart.id,
        businessId: cart.business_id,
        businessName: cart.business_name,
        businessLogo: cart.business_logo,
        businessAddress: cart.business_address,
        businessPhone: cart.business_phone,
        orderType: cart.order_type,
        items: cart.items || [],
        itemCount: (cart.items || []).reduce((sum, item) => sum + item.quantity, 0)
      },
      pricing: {
        subtotal,
        taxAmount,
        taxRate: taxRate * 100,
        deliveryFee,
        discountAmount,
        promotionCode: cart.promotion_code,
        totalAmount,
        deliveryInfo: deliveryInfo
      },
      savedAddresses: addressesResult.rows.map(addr => ({
        id: addr.id,
        label: addr.label,
        recipientName: addr.recipient_name,
        phone: addr.phone,
        addressLine1: addr.address_line1,
        addressLine2: addr.address_line2,
        city: addr.city,
        isDefault: addr.is_default
      })),
      scheduledTime: cart.scheduled_time,
      deliveryInstructions: cart.delivery_instructions
    });
  } catch (error) {
    console.error('Error fetching checkout summary:', error);
    res.status(500).json({ error: 'Failed to fetch checkout summary' });
  }
});

// ============================================================================
// POST /api/checkout/:cartId - Process checkout and create order
// ============================================================================
router.post('/:cartId', async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    
    const userId = req.user.userId;
    const tenantId = req.user.tenant_id;
    const { cartId } = req.params;
    const {
      deliveryAddress,
      deliveryInstructions,
      scheduledTime,
      paymentMethod = 'cash',
      saveAddress = false,
      addressLabel = 'Home'
    } = req.body;

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(cartId))) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Invalid cart' });
    }
    if (!['cash', 'ewallet', 'credit_card'].includes(paymentMethod)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Invalid payment method' });
    }
    if (scheduledTime !== undefined && scheduledTime !== null && scheduledTime !== '') {
      const when = new Date(scheduledTime);
      if (!Number.isFinite(when.getTime()) || when < new Date(Date.now() - 5 * 60 * 1000) ||
          when > new Date(Date.now() + 30 * 24 * 3600 * 1000)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Choose a delivery time within the next 30 days' });
      }
    }

    // Get cart with items
    const cartResult = await client.query(`
      SELECT sc.*, 
        (SELECT json_agg(ci.*) FROM cart_items ci WHERE ci.cart_id = sc.id) as items
      FROM shopping_carts sc
      WHERE sc.id = $1 AND sc.user_id = $2 AND sc.tenant_id = $3 AND sc.status = 'active'
    `, [cartId, userId, tenantId]);

    if (cartResult.rows.length === 0) {
      return res.status(404).json({ error: 'Cart not found' });
    }

    const cart = cartResult.rows[0];
    const items = cart.items || [];

    if (!(await businessHasFeature(cart.business_id, 'onlineOrdering'))) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'This restaurant is not taking online orders right now.', code: 'ORDERING_UNAVAILABLE' });
    }

    if (items.length === 0) {
      return res.status(400).json({ error: 'Cart is empty' });
    }

    // Validate delivery address for delivery orders
    if (cart.order_type === 'delivery' && !deliveryAddress) {
      return res.status(400).json({ error: 'Delivery address is required for delivery orders' });
    }

    // Calculate delivery fee based on distance (if delivery order)
    let deliveryFee = 0;
    let deliveryInfo = null;

    if (cart.order_type === 'delivery' && deliveryAddress) {
      try {
        // Get business address for distance calculation
        const businessAddrResult = await client.query(
          'SELECT address FROM businesses WHERE id = $1',
          [cart.business_id]
        );
        
        if (businessAddrResult.rows.length > 0 && businessAddrResult.rows[0].address) {
          const businessAddress = businessAddrResult.rows[0].address;
          const customerAddress = formatAddress({
            street: deliveryAddress.addressLine1,
            city: deliveryAddress.city,
            state: deliveryAddress.state,
            postalCode: deliveryAddress.postalCode,
            country: deliveryAddress.country || DEFAULT_COUNTRY
          });

          deliveryInfo = await calculateDeliveryFee(businessAddress, customerAddress);
          deliveryFee = deliveryInfo.deliveryFee;
          
          console.log(`💰 Delivery fee calculated: R${deliveryFee} for ${deliveryInfo.distanceKm}km`);
        } else {
          console.warn('⚠️  Business address not found, using default delivery fee');
          deliveryFee = BASE_DELIVERY_FEE + (5 * PRICE_PER_KM);
        }
      } catch (err) {
        console.error('Error calculating delivery fee:', err.message);
        // Use default fee on error
        deliveryFee = BASE_DELIVERY_FEE + (5 * PRICE_PER_KM);
        deliveryInfo = {
          distanceKm: 5,
          deliveryFee: deliveryFee,
          duration: '20-30 mins',
          error: 'Distance service unavailable'
        };
      }
    } else if (cart.order_type === 'delivery') {
      console.log('💰 Delivery fee: 0 ZAR (no address provided)');
    }

    // Calculate final pricing
    // MONEY: re-price every line from the current menu. Cart rows keep the price from
    // when they were added, and the item may have been repriced or withdrawn since.
    const repriced = await priceItemsFromMenu(client, cart.business_id, items.map(i => ({
      menuItemId: i.menu_item_id,
      quantity: Number(i.quantity),
      customizations: i.customizations,
      specialInstructions: i.special_instructions
    })));
    const priceByItem = new Map(repriced.lines.map(l => [l.menuItemId, l.unitPrice]));
    for (const item of items) {
      item.unit_price = priceByItem.get(item.menu_item_id);
      item.total_price = round2(item.unit_price * Number(item.quantity));
    }
    const subtotal = repriced.subtotal;
    const taxRate = 0.15;
    const taxAmount = round2(subtotal * taxRate);

    // MONEY: re-validate the promo against the final subtotal. It was calculated when
    // applied, so removing items afterwards kept a discount the order no longer earned.
    let discountAmount = 0;
    if (cart.promotion_id) {
      const promo = await client.query(`
        SELECT discount_type, discount_value, minimum_order, max_discount FROM promotions
        WHERE id = $1 AND status = 'active' AND start_date <= CURRENT_TIMESTAMP AND end_date >= CURRENT_TIMESTAMP
      `, [cart.promotion_id]);
      const p = promo.rows[0];
      if (p && !(p.minimum_order && subtotal < parseFloat(p.minimum_order))) {
        discountAmount = p.discount_type === 'percentage'
          ? subtotal * (parseFloat(p.discount_value) / 100)
          : parseFloat(p.discount_value) || 0;
        if (p.max_discount) discountAmount = Math.min(discountAmount, parseFloat(p.max_discount));
      }
    }
    discountAmount = round2(Math.max(0, Math.min(discountAmount, subtotal)));
    const totalAmount = round2(subtotal + taxAmount + deliveryFee - discountAmount);

    // Generate order number
    const orderNumber = `ORD-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    // Format items for order
    const orderItems = items.map(item => ({
      menuItemId: item.menu_item_id,
      name: item.item_name,
      description: item.item_description,
      quantity: item.quantity,
      unitPrice: parseFloat(item.unit_price),
      totalPrice: parseFloat(item.total_price),
      customizations: item.customizations,
      specialInstructions: item.special_instructions
    }));

    // Create order
    const orderResult = await client.query(`
      INSERT INTO orders (
        user_id, business_id, tenant_id, order_number, status, order_type,
        items, subtotal, tax_amount, delivery_fee, discount_amount, total_amount,
        promotion_id, promotion_code, delivery_address, delivery_instructions,
        payment_method, payment_status, estimated_delivery_time
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
      RETURNING *
    `, [
      userId, cart.business_id, tenantId, orderNumber, 'pending', cart.order_type,
      JSON.stringify(orderItems), subtotal, taxAmount, deliveryFee, discountAmount, totalAmount,
      cart.promotion_id, cart.promotion_code, JSON.stringify(deliveryAddress), deliveryInstructions,
      paymentMethod, 'pending',
      scheduledTime || new Date(Date.now() + 45 * 60 * 1000) // Default 45 min from now
    ]);

    const order = orderResult.rows[0];

    // Insert order items into order_items table for detailed tracking
    for (const item of items) {
      await client.query(`
        INSERT INTO order_items (
          order_id, menu_item_id, tenant_id, item_name, item_description,
          quantity, unit_price, total_price, customizations, special_instructions
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      `, [
        order.id, item.menu_item_id, tenantId, item.item_name, item.item_description,
        item.quantity, item.unit_price, item.total_price,
        JSON.stringify(item.customizations || {}), item.special_instructions
      ]);
    }

    // Create initial order status history
    await client.query(`
      INSERT INTO order_status_history (order_id, tenant_id, status, changed_by)
      VALUES ($1, $2, 'pending', $3)
    `, [order.id, tenantId, userId]);

    // Save delivery address if requested
    if (saveAddress && deliveryAddress && cart.order_type === 'delivery') {
      await client.query(`
        INSERT INTO user_delivery_addresses (
          user_id, tenant_id, label, recipient_name, phone,
          address_line1, address_line2, city, state, postal_code, country,
          latitude, longitude, delivery_instructions, is_default
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
        ON CONFLICT DO NOTHING
      `, [
        userId, tenantId, addressLabel,
        deliveryAddress.recipientName || null,
        deliveryAddress.phone || null,
        deliveryAddress.addressLine1,
        deliveryAddress.addressLine2 || null,
        deliveryAddress.city,
        deliveryAddress.state || null,
        deliveryAddress.postalCode || null,
        deliveryAddress.country || DEFAULT_COUNTRY,
        deliveryAddress.latitude || null,
        deliveryAddress.longitude || null,
        deliveryInstructions || null,
        false
      ]);
    }

    // Mark cart as converted
    await client.query(`
      UPDATE shopping_carts SET status = 'converted', updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
    `, [cartId]);

    // If payment method is ewallet or credit_card, initialize Zapper payment
    let paymentUrl = null;
    let sessionId = null;
    let reference = null;

    if (paymentMethod === 'ewallet' || paymentMethod === 'credit_card') {
      if (!zapperService.isConfigured()) {
        await client.query('ROLLBACK');
        return res.status(503).json({ error: 'Payment service not configured. Please contact support or try cash payment.' });
      }

      reference = `ORDER_${order.id}_${Date.now()}`;
      
      // Build URLs with fallbacks
      const frontendUrl = process.env.FRONTEND_URL || 'https://itiyum.com';
      const apiUrl = process.env.API_URL || process.env.API_BASE_URL || 'https://itiyum.com/api';
      
      const notificationUrl = process.env.ZAPPER_WEBHOOK_URL || `${apiUrl}/payments/zapper/webhook`;
      const returnUrl = `${frontendUrl}/payment/callback?orderId=${order.id}&provider=zapper`;
      const cancelUrl = `${frontendUrl}/checkout/${cartId}`;
      const origin = frontendUrl;
      
      console.log('🔧 Zapper session configuration:');
      console.log('  requestId:', zapperService.uuid());
      console.log('  merchantOrderId:', reference);
      console.log('  amountZAR:', parseFloat(totalAmount));
      console.log('  notificationUrl:', notificationUrl);
      console.log('  returnUrl:', returnUrl);
      console.log('  cancelUrl:', cancelUrl);
      console.log('  origin:', origin);
      console.log('  siteName: Itiyum');
      console.log('  customFields: 5 fields');
      console.log('');
      console.log('  Total amount breakdown:');
      console.log('    Subtotal:', subtotal);
      console.log('    Tax:', taxAmount);
      console.log('    Delivery fee:', deliveryFee);
      console.log('    Discount:', discountAmount);
      console.log('    TOTAL:', totalAmount);
      
      // Validate amount
      if (!totalAmount || totalAmount <= 0) {
        console.error('❌ Invalid total amount:', totalAmount);
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Invalid order total. Please review your cart.' });
      }

      // Create Zapper session (Zapper supports both eWallet and credit card payments)
      let session;
      try {
        const requestId = zapperService.uuid();
        console.log('🔐 Creating Zapper session with requestId:', requestId);
        
        session = await zapperService.createSession({
          requestId: requestId,
          merchantOrderId: reference,
          amountZAR: parseFloat(totalAmount),
          notificationUrl,
          returnUrl,
          cancelUrl,
          origin,
          siteName: 'Itiyum',
          customFields: [
            { key: 'Payment Type', value: 'order' },
            { key: 'Order ID', value: order.id },
            // NOTE: Zapper 500s intermittently when User ID is a dashed UUID
            // (verified: string values pass 14/14, UUID values fail ~50%).
            { key: 'User ID', value: userId ? 'user-' + userId.replace(/-/g, '').substring(0, 16) : 'guest' },
            { key: 'Order Number', value: order.order_number },
            { key: 'Payment Method', value: paymentMethod }
          ]
        });
      } catch (zapperError) {
        console.error('❌ Zapper session creation failed:', zapperError.message);
        console.error('  Full error:', zapperError);
        await client.query('ROLLBACK');
        return res.status(503).json({ 
          error: `Payment service error: ${zapperError.message}. Please try cash payment or contact support.` 
        });
      }

      sessionId = session.sessionId;
      paymentUrl = session.redirectUrl;

      // payment_transactions.email is NOT NULL — fetch the buyer's email first
      const buyerResult = await client.query(
        'SELECT email FROM users WHERE id = $1',
        [userId]
      );
      const buyerEmail = buyerResult.rows[0]?.email || 'no-email@example.com';

      // Store pending payment transaction
      await client.query(
        `INSERT INTO payment_transactions (
          id, order_id, tenant_id, user_id, email, amount, currency, channel,
          status, reference, metadata, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, 'ZAR', $7, 'pending', $8, $9, NOW())`,
        [
          uuidv4(),
          order.id,
          tenantId,
          userId,
          buyerEmail,
          totalAmount,
          paymentMethod,
          reference,
          JSON.stringify({
            orderNumber: order.order_number,
            businessName: cart.business_name,
            zapper_session_id: sessionId
          })
        ]
      );
    } else if (paymentMethod === 'cash') {
      // For cash payment, mark order as confirmed immediately
      await client.query(
        `UPDATE orders SET status = 'confirmed', payment_status = 'pending' WHERE id = $1`,
        [order.id]
      );
    }

    await client.query('COMMIT');
    webhooks.dispatch({
      businessId: cart.business_id, event: 'order.created',
      payload: { order_id: order.id, order_number: order.order_number, status: order.status, order_type: order.order_type,
        total_amount: parseFloat(order.total_amount), payment_method: order.payment_method }
    });

    // Send order confirmation email (async, don't wait for it)
    const userResult = await client.query(
      'SELECT email, first_name, last_name FROM users WHERE id = $1',
      [userId]
    );
    
    if (userResult.rows.length > 0) {
      const user = userResult.rows[0];
      if (req.body.marketingConsent === true) {
        marketing.recordConsent({ businessId: cart.business_id, email: user.email,
          name: `${user.first_name || ''} ${user.last_name || ''}`.trim(), userId, source: 'order' });
      }
      // Send email asynchronously (don't block the response)
      sendOrderConfirmation(order, user, cart.business_name).catch(err => {
        console.error('Failed to send order confirmation email:', err);
      });
    }

    // Return order details with payment URL if applicable
    const response = {
      success: true,
      message: 'Order placed successfully',
      order: {
        id: order.id,
        orderNumber: order.order_number,
        status: order.status,
        orderType: order.order_type,
        totalAmount: parseFloat(order.total_amount),
        deliveryFee: deliveryFee,
        deliveryInfo: deliveryInfo,
        estimatedDeliveryTime: order.estimated_delivery_time,
        paymentMethod: order.payment_method,
        paymentStatus: order.payment_status
      }
    };

    // If payment URL exists, include it for frontend redirect
    if (paymentUrl) {
      response.paymentUrl = paymentUrl;
      response.sessionId = sessionId;
      response.reference = reference;
    }

    res.json(response);
  } catch (error) {
    await client.query('ROLLBACK');
    if (error instanceof PricingError) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('Error processing checkout:', error.message);
    
    // Provide detailed error messages
    let errorMessage = 'Failed to process checkout';
    let statusCode = 500;
    
    if (error.code === '23505') {
      errorMessage = 'Duplicate order detected. Please try again.';
      statusCode = 409;
    } else if (error.code === '23503') {
      errorMessage = 'Invalid reference data. Please check your cart and try again.';
      statusCode = 400;
    } else if (error.code === '23502') {
      errorMessage = 'Missing required data. Please fill in all fields.';
      statusCode = 400;
    } else if (error.message && error.message.includes('Zapper')) {
      errorMessage = 'The payment service is unavailable. Please try a different payment method or contact support.';
      statusCode = 503;
    }
    res.status(statusCode).json({ error: errorMessage });
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
});

// ============================================================================
// POST /api/checkout/addresses - Save a new delivery address
// ============================================================================
router.post('/addresses', async (req, res) => {
  try {
    const userId = req.user.userId;
    const tenantId = req.user.tenant_id;
    const {
      label = 'Home',
      recipientName,
      phone,
      addressLine1,
      addressLine2,
      city,
      state,
      postalCode,
        country = DEFAULT_COUNTRY,
      latitude,
      longitude,
      deliveryInstructions,
      isDefault = false
    } = req.body;

    if (!addressLine1 || !city) {
      return res.status(400).json({ error: 'Address line 1 and city are required' });
    }
    const tooLong = [[label, 50], [recipientName, 200], [phone, 40], [addressLine1, 300], [addressLine2, 300],
      [city, 120], [state, 120], [postalCode, 20], [country, 100], [deliveryInstructions, 500]]
      .some(([v, max]) => v !== undefined && v !== null && (typeof v !== 'string' || v.length > max));
    if (tooLong) return res.status(400).json({ error: 'One of the address fields is invalid or too long' });
    const addrCount = await pool.query(
      'SELECT COUNT(*)::int AS n FROM user_delivery_addresses WHERE user_id = $1 AND is_active = true', [userId]);
    if (addrCount.rows[0].n >= 20) return res.status(400).json({ error: 'You can save up to 20 addresses' });

    // If this is set as default, unset other defaults
    if (isDefault) {
      await pool.query(`
        UPDATE user_delivery_addresses SET is_default = false
        WHERE user_id = $1 AND tenant_id = $2
      `, [userId, tenantId]);
    }

    const result = await pool.query(`
      INSERT INTO user_delivery_addresses (
        user_id, tenant_id, label, recipient_name, phone,
        address_line1, address_line2, city, state, postal_code, country,
        latitude, longitude, delivery_instructions, is_default
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
      RETURNING *
    `, [
      userId, tenantId, label, recipientName, phone,
      addressLine1, addressLine2, city, state, postalCode, country,
      latitude, longitude, deliveryInstructions, isDefault
    ]);

    const addr = result.rows[0];
    res.json({
      success: true,
      address: {
        id: addr.id,
        label: addr.label,
        recipientName: addr.recipient_name,
        phone: addr.phone,
        addressLine1: addr.address_line1,
        addressLine2: addr.address_line2,
        city: addr.city,
        isDefault: addr.is_default
      }
    });
  } catch (error) {
    console.error('Error saving address:', error);
    res.status(500).json({ error: 'Failed to save address' });
  }
});

// ============================================================================
// GET /api/checkout/addresses - Get user's saved addresses
// ============================================================================
router.get('/addresses', async (req, res) => {
  try {
    const userId = req.user.userId;
    const tenantId = req.user.tenant_id;

    const result = await pool.query(`
      SELECT * FROM user_delivery_addresses
      WHERE user_id = $1 AND tenant_id = $2 AND is_active = true
      ORDER BY is_default DESC, created_at DESC
    `, [userId, tenantId]);

    res.json({
      addresses: result.rows.map(addr => ({
        id: addr.id,
        label: addr.label,
        recipientName: addr.recipient_name,
        phone: addr.phone,
        addressLine1: addr.address_line1,
        addressLine2: addr.address_line2,
        city: addr.city,
        state: addr.state,
        postalCode: addr.postal_code,
        country: addr.country,
        latitude: addr.latitude,
        longitude: addr.longitude,
        deliveryInstructions: addr.delivery_instructions,
        isDefault: addr.is_default
      }))
    });
  } catch (error) {
    console.error('Error fetching addresses:', error);
    res.status(500).json({ error: 'Failed to fetch addresses' });
  }
});

// ============================================================================
// DELETE /api/checkout/addresses/:addressId - Delete saved address
// ============================================================================
router.delete('/addresses/:addressId', async (req, res) => {
  try {
    const userId = req.user.userId;
    const tenantId = req.user.tenant_id;
    const { addressId } = req.params;

    const result = await pool.query(`
      UPDATE user_delivery_addresses
      SET is_active = false, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND user_id = $2 AND tenant_id = $3
      RETURNING id
    `, [addressId, userId, tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Address not found' });
    }

    res.json({ success: true, message: 'Address deleted' });
  } catch (error) {
    console.error('Error deleting address:', error);
    res.status(500).json({ error: 'Failed to delete address' });
  }
});

module.exports = router;

