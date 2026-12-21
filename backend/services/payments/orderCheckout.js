/**
 * Shared order-payment steps for every route that creates an order (cart checkout,
 * direct orders, guest orders, the apps).
 *
 *   resolve()  before the order row: credit-control restriction, delivery entitlement,
 *              and the payment method the diner can really use at this restaurant
 *   attach()   after the order row: commission terms, then the online payment if any
 */
const orchestrator = require('./orchestrator');
const commission = require('../finance/commission');
const deliveryFees = require('../delivery/fees');
const { businessHasFeature } = require('../subscriptionService');

const ONLINE_ALIASES = ['ewallet', 'credit_card', 'online', 'card'];
const ACCEPTED = ['cash', 'paystack', 'zapper', ...ONLINE_ALIASES];

class CheckoutError extends Error {
  constructor(status, body) { super(body.error); this.status = status; this.body = body; }
}

async function resolve(client, { businessId, paymentMethod = 'cash', orderType }) {
  if (!ACCEPTED.includes(paymentMethod)) throw new CheckoutError(400, { error: 'Invalid payment method' });
  const r = await client.query('SELECT orders_restricted_at FROM businesses WHERE id = $1', [businessId]);
  if (r.rows[0]?.orders_restricted_at) {
    throw new CheckoutError(403, { error: 'This restaurant cannot take online orders right now. Please contact them directly.', code: 'ORDERS_RESTRICTED' });
  }
  if (orderType === 'delivery' && !(await businessHasFeature(businessId, 'deliveryOrders'))) {
    throw new CheckoutError(403, { error: 'This restaurant offers collection and dine-in only. Choose pick up instead.', code: 'DELIVERY_UNAVAILABLE' });
  }
  const methods = await orchestrator.methodsFor(businessId, client);
  const wanted = ONLINE_ALIASES.includes(paymentMethod) ? (methods.find((m) => m.online) || {}).id : paymentMethod;
  const chosen = methods.find((m) => m.id === wanted);
  if (!chosen) {
    throw new CheckoutError(409, {
      error: wanted ? 'This restaurant does not accept that payment method.' : 'This restaurant takes cash only at the moment.',
      code: 'PAYMENT_METHOD_UNAVAILABLE', methods: methods.map(({ id, label }) => ({ id, label }))
    });
  }
  return chosen;
}

/**
 * Delivery fee for a new order: { fee, courierFee, margin, ... } or null for other order types.
 * Out-of-range addresses and orders below the restaurant's minimum become a 400.
 */
async function deliveryQuote(client, { businessId, orderType, deliveryAddress, foodValue }) {
  if (orderType !== 'delivery') return null;
  try {
    return await deliveryFees.quote(businessId, deliveryAddress, foodValue, client);
  } catch (e) {
    if (e instanceof deliveryFees.DeliveryError) throw new CheckoutError(400, { error: e.message, code: e.code });
    throw e;
  }
}

/**
 * Stamp commission (and the delivery split) and, for online methods, start the payment.
 * Returns { paymentUrl, reference, provider, trackingToken } (nulls for cash).
 */
async function attach(client, { order, businessId, chosen, email, userId = null, returnTo = 'web', siteName = null, foodValue, delivery = null }) {
  await client.query('UPDATE orders SET payment_provider = $2, payment_method = $2 WHERE id = $1', [order.id, chosen.id]);
  const q = await commission.stampOrder(client, order.id, businessId, foodValue, chosen.settlement === 'split' ? 'split' : 'deferred');
  let trackingToken = null;
  if (delivery && order.order_type === 'delivery') {
    await deliveryFees.stamp(client, order.id, businessId, delivery);
    trackingToken = (await client.query('SELECT tracking_token FROM deliveries WHERE order_id = $1', [order.id])).rows[0]?.tracking_token || null;
  }
  if (!chosen.online) {
    await client.query(`UPDATE orders SET status = 'confirmed', payment_status = 'pending' WHERE id = $1 AND status = 'pending'`, [order.id]);
    return { paymentUrl: null, reference: null, provider: 'cash', trackingToken };
  }
  try {
    const started = await orchestrator.start({
      purpose: 'order', purposeId: order.id, businessId, userId, email, amount: parseFloat(order.total_amount),
      provider: chosen.id, platformFee: await deliveryFees.platformFeeFor(q.gross, delivery?.margin), siteName, returnTo: returnTo === 'app' ? 'app' : 'web',
      webReturnPath: `/order-confirmation/${order.id}`, metadata: { order_number: order.order_number }
    });
    await client.query('UPDATE orders SET payment_intent_id = $2 WHERE id = $1', [order.id, started.intent.id]);
    return { paymentUrl: started.checkoutUrl, reference: started.intent.reference, provider: chosen.id, trackingToken };
  } catch (e) {
    throw new CheckoutError(e.status === 409 ? 409 : 503, { error: `${e.message}. You can choose cash instead.` });
  }
}

module.exports = { resolve, attach, deliveryQuote, CheckoutError };
