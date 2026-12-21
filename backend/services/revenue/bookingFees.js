/**
 * Reservations as a revenue stream (management proposal slide 16).
 *
 *   - Monthly online-booking limit per venue (Free tier; unlimited on paid plans).
 *   - Confirmed-booking fee and seated-guest fee per plan (invoiced monthly; paid plans
 *     include standard reservations at R0 unless admin sets a fee).
 *   - Deposits: paid by the diner directly to the restaurant's own gateway account.
 *     Itiyum's booking fee is invoiced separately; Itiyum never holds the deposit.
 *     Refunded when the restaurant cancels, or the diner cancels before the refund window;
 *     kept by the restaurant for late cancellations and no-shows.
 *   - Premium reservations (deposits, group bookings): Business+ plans or the add-on.
 */
const pool = require('../../config/database');
const orchestrator = require('../payments/orchestrator');
const billing = require('../finance/billing');
const settings = require('../finance/settings');
const { getBusinessPlanLimits, hasFeature } = require('../subscriptionService');

async function hasPremiumReservations(businessId) {
  const limits = await getBusinessPlanLimits(businessId);
  if (hasFeature(limits?.features, 'premiumReservations')) return true;
  const { rows } = await pool.query(`
    SELECT 1 FROM venue_promotions WHERE business_id = $1 AND product_code = 'premium_reservations' AND status = 'active'
      AND start_date <= CURRENT_DATE AND (end_date IS NULL OR end_date >= CURRENT_DATE) LIMIT 1`, [businessId]);
  return rows.length > 0;
}

/** { allowed, limit, used } for this calendar month. */
async function checkLimit(businessId, db = pool) {
  const limits = await getBusinessPlanLimits(businessId);
  const limit = limits?.reservation_monthly_limit ?? -1;
  if (limit < 0) return { allowed: true, limit: -1, used: null };
  const { rows } = await db.query(`
    SELECT COUNT(*)::int AS n FROM bookings
    WHERE business_id = $1 AND created_at >= date_trunc('month', NOW()) AND status <> 'cancelled'`, [businessId]);
  return { allowed: rows[0].n < limit, limit, used: rows[0].n };
}

/** Deposit due for a party at this venue (0 when none applies). */
async function depositFor(businessId, partySize) {
  const { rows } = await pool.query('SELECT * FROM booking_deposit_settings WHERE business_id = $1 AND enabled', [businessId]);
  const s = rows[0];
  if (!s || partySize < s.min_party_size || !(parseFloat(s.amount_per_guest) > 0)) return 0;
  if (!(await hasPremiumReservations(businessId))) return 0;
  const methods = await orchestrator.methodsFor(businessId);
  if (!methods.some((m) => m.online)) return 0; // no way to collect it: the booking goes ahead without a deposit
  return Math.round(parseFloat(s.amount_per_guest) * partySize * 100) / 100;
}

/**
 * Called after a booking is created. Flags group bookings and, when a deposit applies,
 * starts the payment. Returns { deposit: { amount, paymentUrl, reference } } or {}.
 */
async function afterCreate(booking, { email, userId, returnTo = 'web' }) {
  const s = await settings.getAll();
  if (booking.party_size >= s.group_booking_size) {
    await pool.query('UPDATE bookings SET is_group_booking = true WHERE id = $1', [booking.id]);
  }
  const amount = await depositFor(booking.business_id, booking.party_size);
  if (!(amount > 0)) return {};
  const method = (await orchestrator.methodsFor(booking.business_id)).find((m) => m.online);
  const started = await orchestrator.start({
    purpose: 'booking_deposit', purposeId: booking.id, businessId: booking.business_id, userId, email,
    amount, provider: method.id, platformFee: 0, returnTo,
    webReturnPath: `/booking/${booking.booking_reference}`, metadata: { booking_reference: booking.booking_reference }
  });
  await pool.query(`UPDATE bookings SET deposit_amount = $2, deposit_status = 'required', deposit_intent_id = $3 WHERE id = $1`,
    [booking.id, amount, started.intent.id]);
  return { deposit: { amount, paymentUrl: started.checkoutUrl, reference: started.intent.reference } };
}

/** Start (again) the deposit payment of a booking that still needs it, e.g. after a failed card payment. */
async function payDeposit(reference, { returnTo = 'web' } = {}) {
  const { rows } = await pool.query(`
    SELECT b.*, COALESCE(u.email, b.contact_email) AS email FROM bookings b LEFT JOIN users u ON u.id = b.user_id
    WHERE b.booking_reference = $1`, [reference]);
  const booking = rows[0];
  if (!booking) throw Object.assign(new Error('Booking not found'), { status: 404 });
  if (booking.deposit_status !== 'required' || !(parseFloat(booking.deposit_amount) > 0) || ['cancelled', 'completed', 'no_show'].includes(booking.status)) {
    throw Object.assign(new Error('This booking has no deposit to pay'), { status: 409 });
  }
  const method = (await orchestrator.methodsFor(booking.business_id)).find((m) => m.online);
  if (!method) throw Object.assign(new Error('The restaurant cannot take card payments right now. Please contact them.'), { status: 409 });
  const started = await orchestrator.start({
    purpose: 'booking_deposit', purposeId: booking.id, businessId: booking.business_id, userId: booking.user_id, email: booking.email,
    amount: parseFloat(booking.deposit_amount), provider: method.id, platformFee: 0, returnTo,
    webReturnPath: `/booking/${booking.booking_reference}`, metadata: { booking_reference: booking.booking_reference }
  });
  await pool.query('UPDATE bookings SET deposit_intent_id = $2 WHERE id = $1', [booking.id, started.intent.id]);
  return { amount: parseFloat(booking.deposit_amount), paymentUrl: started.checkoutUrl, reference: started.intent.reference };
}

/** Fees and deposit handling when a booking's status changes. Idempotent. */
async function onStatus(bookingId, status, { byDiner = false } = {}) {
  const { rows } = await pool.query(`
    SELECT b.*, bs.refund_window_hours, to_char(b.booking_date, 'YYYY-MM-DD') AS booking_day,
           to_char(b.booking_time, 'HH24:MI') AS booking_hm FROM bookings b
    LEFT JOIN booking_deposit_settings bs ON bs.business_id = b.business_id WHERE b.id = $1`, [bookingId]);
  const b = rows[0];
  if (!b) return;
  const limits = await getBusinessPlanLimits(b.business_id);

  if ((status === 'confirmed' || status === 'completed') && (limits?.booking_fee || 0) > 0) {
    await billing.addCharge({ businessId: b.business_id, kind: 'booking_fee', amount: limits.booking_fee,
      description: `Confirmed booking ${b.booking_reference} (${b.party_size} guests)`, sourceType: 'booking', sourceId: b.id,
      key: `booking_fee:${b.id}` });
  }
  if (status === 'completed' && (limits?.seated_guest_fee || 0) > 0) {
    await billing.addCharge({ businessId: b.business_id, kind: 'seated_guest_fee', amount: limits.seated_guest_fee * b.party_size,
      quantity: b.party_size, description: `Seated guests, booking ${b.booking_reference} (${b.party_size})`, sourceType: 'booking',
      sourceId: b.id, key: `seated_fee:${b.id}` });
  }

  if (b.deposit_status === 'paid' && b.deposit_intent_id) {
    if (status === 'cancelled') {
      // Booking times are South African local time (UTC+2, no daylight saving).
      const hoursBefore = (new Date(`${b.booking_day}T${b.booking_hm}:00+02:00`).getTime() - Date.now()) / 3600000;
      const refundable = !byDiner || hoursBefore >= (b.refund_window_hours ?? 24);
      if (refundable) {
        try {
          await orchestrator.refund(b.deposit_intent_id, { reason: byDiner ? 'Booking cancelled in time' : 'Booking cancelled by the restaurant' });
        } catch (e) {
          console.error('Deposit refund failed', b.id, e.message);
        }
      } else {
        await pool.query(`UPDATE bookings SET deposit_status = 'forfeited' WHERE id = $1`, [b.id]);
      }
    } else if (status === 'no_show') {
      await pool.query(`UPDATE bookings SET deposit_status = 'forfeited' WHERE id = $1`, [b.id]);
    }
  }
}

orchestrator.onPurpose('booking_deposit', {
  async succeeded(intent) {
    const { rows } = await pool.query(`
      UPDATE bookings SET deposit_status = 'paid', status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE status END,
        confirmed_at = COALESCE(confirmed_at, NOW()), updated_at = NOW()
      WHERE id = $1 RETURNING id, status`, [intent.purpose_id]);
    if (rows[0]?.status === 'confirmed') await onStatus(intent.purpose_id, 'confirmed');
  },
  async failed(intent) {
    await pool.query(`UPDATE bookings SET deposit_status = 'required' WHERE id = $1 AND deposit_status <> 'paid'`, [intent.purpose_id]);
  },
  async refunded(intent) {
    await pool.query(`UPDATE bookings SET deposit_status = 'refunded' WHERE id = $1`, [intent.purpose_id]);
  }
});

module.exports = { checkLimit, depositFor, afterCreate, onStatus, hasPremiumReservations, payDeposit };
