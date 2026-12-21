/**
 * Self-service advertising (management proposal slide 15): promotions merchants buy for
 * their own venue. Paid by card (Itiyum's Paystack), added to the monthly invoice, or
 * from the plan's monthly advertising credits (Pro, Business, Enterprise).
 *
 * Targeting uses only what diners chose to share: their city and explicit marketing
 * opt-ins (push_marketing / email_marketing). Nothing is targeted on order history.
 */
const crypto = require('crypto');
const pool = require('../../config/database');
const ledger = require('../finance/ledger');
const billing = require('../finance/billing');
const orchestrator = require('../payments/orchestrator');
const { getBusinessPlanLimits } = require('../subscriptionService');
const { sendMail } = require('../emailService');

const round2 = ledger.round2;
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const period = (d = new Date()) => d.toISOString().slice(0, 7);
const err = (status, message, code) => Object.assign(new Error(message), { status, code });

async function products({ all = false } = {}) {
  const { rows } = await pool.query(`SELECT * FROM ad_products ${all ? '' : 'WHERE is_active'} ORDER BY sort_order`);
  return rows.map((p) => ({ ...p, price: parseFloat(p.price), extra_unit_price: parseFloat(p.extra_unit_price) }));
}
async function product(code) {
  const { rows } = await pool.query('SELECT * FROM ad_products WHERE code = $1 AND is_active', [code]);
  if (!rows[0]) throw err(404, 'Unknown advertising product');
  return { ...rows[0], price: parseFloat(rows[0].price), extra_unit_price: parseFloat(rows[0].extra_unit_price) };
}

/** Monthly plan credits left for a business. */
async function creditsAvailable(businessId) {
  const limits = await getBusinessPlanLimits(businessId);
  const allowance = parseFloat(limits?.advertising_credits || 0);
  const { rows } = await pool.query('SELECT used FROM ad_credit_usage WHERE business_id = $1 AND period = $2', [businessId, period()]);
  return round2(Math.max(0, allowance - parseFloat(rows[0]?.used || 0)));
}

/** Diners a campaign could reach (opted in, in the city). */
async function audience(kind, city) {
  const col = kind === 'push_campaign' ? 'push_marketing' : 'email_marketing';
  const { rows } = await pool.query(`
    SELECT COUNT(DISTINCT u.id)::int AS n FROM users u
    JOIN notification_settings ns ON ns.user_id = u.id AND ns.${col} = true
    ${kind === 'push_campaign' ? 'JOIN mobile_devices md ON md.user_id = u.id' : ''}
    WHERE u.account_status = 'active' AND ($1::text IS NULL OR LOWER(u.city) = LOWER($1))`, [city || null]).catch(() => ({ rows: [{ n: 0 }] }));
  return rows[0].n;
}

/** Price of a promotion before credits. */
async function price(p, { quantity = 1, budget = null, target = {} }) {
  if (p.pricing_model === 'cpc') {
    const b = round2(budget || 0);
    if (b < 50) throw err(400, 'Sponsored search needs a budget of at least R50');
    return { total: b, recipients: null };
  }
  if (p.pricing_model === 'per_send') {
    const recipients = await audience(p.code, target.city);
    const extraThousands = Math.max(0, Math.ceil((recipients - p.included_units) / 1000));
    return { total: round2(p.price + extraThousands * p.extra_unit_price), recipients };
  }
  const q = Math.max(p.min_quantity, parseInt(quantity, 10) || 1);
  return { total: round2(p.price * q), recipients: null, quantity: q };
}

function endDateFor(p, startDate, quantity) {
  if (p.pricing_model === 'per_day') return addDays(startDate, quantity - 1);
  if (p.pricing_model === 'per_week') return addDays(startDate, quantity * 7 - 1);
  if (p.pricing_model === 'per_month') return null; // runs until cancelled, billed monthly
  return null;
}

async function quote(businessId, { productCode, quantity, budget, target }) {
  const p = await product(productCode);
  const priced = await price(p, { quantity, budget, target: target || {} });
  const credits = await creditsAvailable(businessId);
  const creditsApplied = p.pricing_model === 'cpc' ? 0 : Math.min(credits, priced.total);
  return { product: p.code, total: priced.total, creditsAvailable: credits, creditsApplied, amountDue: round2(priced.total - creditsApplied),
    recipients: priced.recipients, quantity: priced.quantity || 1 };
}

async function validateTarget(businessId, p, target) {
  const t = {};
  if (target?.city) t.city = String(target.city).trim().slice(0, 80);
  if (target?.category) t.category = String(target.category).trim().toLowerCase().slice(0, 60);
  if (Array.isArray(target?.keywords)) {
    t.keywords = [...new Set(target.keywords.map((k) => String(k).trim().toLowerCase()).filter((k) => k.length >= 2).slice(0, 15))];
  }
  if (target?.menu_item_id) t.menu_item_id = String(target.menu_item_id);
  if (p.requires_target === 'city' && !t.city) {
    const { rows } = await pool.query('SELECT city FROM businesses WHERE id = $1', [businessId]);
    if (!rows[0]?.city) throw err(400, 'Choose the city to show this in');
    t.city = rows[0].city;
  }
  if (p.requires_target === 'category' && !t.category) throw err(400, 'Choose the cuisine or category to sponsor');
  if (p.requires_target === 'keywords' && !t.keywords?.length) throw err(400, 'Add at least one search keyword');
  if (p.requires_target === 'menu_item') {
    const { rows } = await pool.query('SELECT 1 FROM menus WHERE id = $1 AND business_id = $2 AND is_active', [t.menu_item_id || null, businessId]).catch(() => ({ rows: [] }));
    if (!rows[0]) throw err(400, 'Choose one of your menu items');
  }
  return t;
}

/** Scarce placements: only max_concurrent promotions per city/category at the same time. */
async function checkSlots(p, target, start, end) {
  if (!p.max_concurrent) return;
  const { rows } = await pool.query(`
    SELECT COUNT(*)::int AS n FROM venue_promotions
    WHERE product_code = $1 AND status IN ('scheduled', 'active')
      AND start_date <= COALESCE($3::date, start_date) AND COALESCE(end_date, '9999-12-31') >= $2::date
      AND ($4::text IS NULL OR LOWER(target->>'city') = LOWER($4))
      AND ($5::text IS NULL OR target->>'category' = $5)`, [p.code, start, end, target.city || null, target.category || null]);
  if (rows[0].n >= p.max_concurrent) throw err(409, 'All slots for these dates are taken. Try other dates.', 'SLOTS_FULL');
}

/**
 * Buy a promotion. payment: 'card' (returns a Paystack page) | 'invoice'.
 * Credits are applied first. Returns { promotion, paymentUrl? }.
 */
async function create(businessId, userId, email, body) {
  const p = await product(body.productCode);
  const { rows: [biz] } = await pool.query('SELECT orders_restricted_at FROM businesses WHERE id = $1', [businessId]);
  const payment = body.payment === 'invoice' ? 'invoice' : 'card';
  if (payment === 'invoice' && biz?.orders_restricted_at) throw err(403, 'Pay your overdue Itiyum invoice first, or pay by card.');
  const target = await validateTarget(businessId, p, body.target || {});
  const start = body.startDate && /^\d{4}-\d{2}-\d{2}$/.test(body.startDate) && body.startDate >= today() ? body.startDate : today();
  const priced = await price(p, { quantity: body.quantity, budget: body.budget, target });
  const quantity = priced.quantity || 1;
  const end = endDateFor(p, start, quantity);
  await checkSlots(p, target, start, end);
  const bid = p.pricing_model === 'cpc' ? Math.max(p.price, round2(body.bid || p.price)) : null;
  const creative = {
    headline: typeof body.creative?.headline === 'string' ? body.creative.headline.trim().slice(0, 80) : null,
    body: typeof body.creative?.body === 'string' ? body.creative.body.trim().slice(0, 240) : null
  };
  if (['push_campaign', 'email_campaign'].includes(p.code) && (!creative.headline || !creative.body)) {
    throw err(400, 'Write a headline and a message for your campaign');
  }

  const credits = p.pricing_model === 'cpc' ? 0 : Math.min(await creditsAvailable(businessId), priced.total);
  const due = round2(priced.total - credits);
  const { rows } = await pool.query(`
    INSERT INTO venue_promotions (business_id, product_code, status, start_date, end_date, quantity, target, creative, price_total,
      credits_applied, payment_mode, bid_cpc, budget, daily_cap, recipients, created_by)
    VALUES ($1,$2,'pending_payment',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
  [businessId, p.code, start, end, quantity, JSON.stringify(target), JSON.stringify(creative), priced.total, credits,
    due === 0 ? 'credits' : payment, bid, p.pricing_model === 'cpc' ? priced.total : null,
    body.dailyCap ? round2(body.dailyCap) : null, priced.recipients, userId]);
  const promo = rows[0];
  if (credits > 0) {
    await pool.query(`
      INSERT INTO ad_credit_usage (business_id, period, used) VALUES ($1, $2, $3)
      ON CONFLICT (business_id, period) DO UPDATE SET used = ad_credit_usage.used + EXCLUDED.used`, [businessId, period(), credits]);
  }
  if (due === 0) return { promotion: await activate(promo.id) };
  if (payment === 'invoice') {
    await billing.addCharge({ businessId, kind: 'advertising', amount: due, description: `${p.name} (${describe(promo)})`,
      sourceType: 'promotion', sourceId: promo.id, key: `promo:${promo.id}:initial` });
    return { promotion: await activate(promo.id) };
  }
  const started = await orchestrator.start({
    purpose: 'ad_purchase', purposeId: promo.id, businessId, userId, email, amount: due, provider: 'paystack',
    returnTo: body.returnTo === 'app' ? 'app' : 'web', webReturnPath: '/business/promotions', metadata: { product: p.code }
  });
  await pool.query('UPDATE venue_promotions SET payment_intent_id = $2 WHERE id = $1', [promo.id, started.intent.id]);
  return { promotion: promo, paymentUrl: started.checkoutUrl, reference: started.intent.reference };
}

function describe(promo) {
  const t = promo.target || {};
  const where = [t.city, t.category, t.keywords?.join(', ')].filter(Boolean).join(' · ');
  return `${promo.start_date instanceof Date ? promo.start_date.toISOString().slice(0, 10) : String(promo.start_date).slice(0, 10)}${where ? ` · ${where}` : ''}`;
}

/** Paid (or covered): schedule or start it; campaigns are sent now. */
async function activate(id) {
  const { rows } = await pool.query(`
    UPDATE venue_promotions SET status = CASE WHEN start_date <= CURRENT_DATE THEN 'active' ELSE 'scheduled' END, updated_at = NOW()
    WHERE id = $1 AND status = 'pending_payment' RETURNING *`, [id]);
  const promo = rows[0];
  if (promo?.status === 'active' && ['push_campaign', 'email_campaign'].includes(promo.product_code)) await sendCampaign(promo);
  if (promo && ['campaign_management'].includes(promo.product_code)) {
    await pool.query(`
      INSERT INTO support_tickets (user_id, business_id, subject, message, category, priority)
      SELECT owner_id, id, 'Managed campaigns started', 'Itiyum will contact you to plan your monthly promotions.', 'general', 'priority'
      FROM businesses WHERE id = $1`, [promo.business_id]).catch(() => {});
  }
  return (await pool.query('SELECT * FROM venue_promotions WHERE id = $1', [id])).rows[0];
}

orchestrator.onPurpose('ad_purchase', {
  async succeeded(intent) {
    await ledger.post({ key: `ad-sale:${intent.reference}`, kind: 'advertising', businessId: intent.business_id, sourceType: 'promotion',
      sourceId: intent.purpose_id, description: `Advertising paid by card (${intent.reference})`,
      lines: [{ account: 'clearing:paystack', debit: parseFloat(intent.amount) }, { account: 'revenue:advertising', credit: parseFloat(intent.amount) }] });
    await activate(intent.purpose_id);
  },
  async failed(intent) {
    await pool.query(`UPDATE venue_promotions SET status = 'cancelled', review_note = 'Payment failed', updated_at = NOW() WHERE id = $1 AND status = 'pending_payment'`, [intent.purpose_id]);
  }
});

// ------------------------------------------------------------------ campaigns

function unsubscribeToken(userId) {
  const sig = crypto.createHmac('sha256', process.env.JWT_SECRET || 'itiyum').update(`unsub:${userId}`).digest('hex').slice(0, 32);
  return `${userId}.${sig}`;
}
function verifyUnsubscribe(token) {
  const [userId, sig] = String(token || '').split('.');
  if (!userId || !sig) return null;
  const expected = unsubscribeToken(userId).split('.')[1];
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig.padEnd(32).slice(0, 32))) ? userId : null;
}

/** Push or email campaign to opted-in diners in the target city. */
async function sendCampaign(promo) {
  if (promo.sent_at) return 0;
  const claim = await pool.query(`UPDATE venue_promotions SET sent_at = NOW() WHERE id = $1 AND sent_at IS NULL RETURNING id`, [promo.id]);
  if (!claim.rows[0]) return 0;
  const { rows: [biz] } = await pool.query('SELECT business_name FROM businesses WHERE id = $1', [promo.business_id]);
  const city = promo.target?.city || null;
  const c = promo.creative || {};
  let sent = 0;
  if (promo.product_code === 'push_campaign') {
    // Notifications rows are pushed by the push worker; 'promotion' only reaches opted-in diners.
    const r = await pool.query(`
      INSERT INTO notifications (user_id, tenant_id, type, title, message, data)
      SELECT DISTINCT u.id, u.tenant_id, 'promotion', $2, $3, jsonb_build_object('action_url', '/restaurants/' || $4::text, 'promotion_id', $5::text)
      FROM users u JOIN notification_settings ns ON ns.user_id = u.id AND ns.push_marketing = true
      WHERE u.account_status = 'active' AND ($1::text IS NULL OR LOWER(u.city) = LOWER($1))`,
    [city, `${biz.business_name}: ${c.headline}`.slice(0, 120), c.body, promo.business_id, promo.id]);
    sent = r.rowCount;
  } else {
    const { rows: people } = await pool.query(`
      SELECT u.id, u.email, u.first_name FROM users u JOIN notification_settings ns ON ns.user_id = u.id AND ns.email_marketing = true
      WHERE u.account_status = 'active' AND ($1::text IS NULL OR LOWER(u.city) = LOWER($1)) LIMIT 50000`, [city]);
    const api = orchestrator.apiBase();
    for (const p of people) {
      const unsub = `${api}/promotions/unsubscribe/${unsubscribeToken(p.id)}`;
      const ok = await sendMail({
        to: p.email, subject: `${biz.business_name}: ${c.headline}`,
        headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
        html: `<p>Hi ${p.first_name || ''},</p><p>${String(c.body).replace(/[<>&]/g, '')}</p><p><a href="${orchestrator.webBase()}/restaurants/${promo.business_id}">See ${biz.business_name} on Itiyum</a></p><p style="color:#666;font-size:12px">You get offers because you opted in on Itiyum. <a href="${unsub}">Unsubscribe</a></p>`,
        text: `${c.body}\n\n${orchestrator.webBase()}/restaurants/${promo.business_id}\n\nUnsubscribe: ${unsub}`
      });
      if (ok?.ok) sent++;
    }
  }
  await pool.query(`UPDATE venue_promotions SET recipients = $2, status = 'completed', updated_at = NOW() WHERE id = $1`, [promo.id, sent]);
  return sent;
}

// ------------------------------------------------------------------ serving

const LIVE = `p.status = 'active' AND p.start_date <= CURRENT_DATE AND (p.end_date IS NULL OR p.end_date >= CURRENT_DATE)`;
const VENUE_COLS = `b.id, b.business_name, b.city, b.address, b.logo_url, b.background_image, b.average_rating, b.total_reviews, b.cuisine_types, b.price_range`;

async function impressions(ids) {
  if (ids.length) await pool.query('UPDATE venue_promotions SET impressions = impressions + 1 WHERE id = ANY($1::uuid[])', [ids]).catch(() => {});
}

async function featuredRestaurants({ city = null, limit = 6 } = {}) {
  const { rows } = await pool.query(`
    SELECT DISTINCT ON (b.id) p.id AS promotion_id, ${VENUE_COLS}
    FROM venue_promotions p JOIN businesses b ON b.id = p.business_id AND COALESCE(b.account_status, 'active') = 'active'
    WHERE ${LIVE} AND p.product_code IN ('featured_restaurant', 'geo_targeting')
      AND ($1::text IS NULL OR LOWER(p.target->>'city') = LOWER($1))
    ORDER BY b.id, random() LIMIT $2`, [city, limit]);
  await impressions(rows.map((r) => r.promotion_id));
  return rows;
}

async function homepage({ limit = 8 } = {}) {
  const { rows } = await pool.query(`
    SELECT p.id AS promotion_id, p.creative, ${VENUE_COLS}
    FROM venue_promotions p JOIN businesses b ON b.id = p.business_id AND COALESCE(b.account_status, 'active') = 'active'
    WHERE ${LIVE} AND p.product_code = 'homepage_feature' ORDER BY random() LIMIT $1`, [limit]);
  await impressions(rows.map((r) => r.promotion_id));
  return rows;
}

async function featuredDishes({ city = null, limit = 8 } = {}) {
  const { rows } = await pool.query(`
    SELECT p.id AS promotion_id, m.id AS menu_item_id, m.title, m.description, m.price, m.background_image, b.id AS business_id, b.business_name, b.city
    FROM venue_promotions p JOIN menus m ON m.id = (p.target->>'menu_item_id')::uuid AND m.is_active
    JOIN businesses b ON b.id = p.business_id AND COALESCE(b.account_status, 'active') = 'active'
    WHERE ${LIVE} AND p.product_code = 'featured_dish' AND ($1::text IS NULL OR LOWER(b.city) = LOWER($1) OR b.city IS NULL)
    ORDER BY random() LIMIT $2`, [city, limit]);
  await impressions(rows.map((r) => r.promotion_id));
  return rows.map((r) => ({ ...r, price: parseFloat(r.price) }));
}

/** Sponsored results for a search (keywords) or a category browse. At most 2, clearly labelled. */
async function sponsored({ query = '', category = null, city = null } = {}) {
  const words = String(query).toLowerCase().split(/[^a-z0-9À-ɏ]+/).filter((w) => w.length >= 2).slice(0, 8);
  const { rows } = await pool.query(`
    SELECT p.id AS promotion_id, p.product_code, p.bid_cpc, ${VENUE_COLS}
    FROM venue_promotions p JOIN businesses b ON b.id = p.business_id AND COALESCE(b.account_status, 'active') = 'active'
    WHERE ${LIVE} AND (
      (p.product_code = 'sponsored_search' AND p.spent < p.budget
        AND (p.daily_cap IS NULL OR (SELECT COALESCE(SUM(charged), 0) FROM venue_promotion_clicks pc WHERE pc.promotion_id = p.id AND pc.day = CURRENT_DATE) < p.daily_cap)
        AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(p.target->'keywords') k WHERE k = ANY($1::text[])))
      OR (p.product_code = 'sponsored_category' AND $2::text IS NOT NULL AND p.target->>'category' = LOWER($2)))
      AND ($3::text IS NULL OR p.target->>'city' IS NULL OR LOWER(p.target->>'city') = LOWER($3))
    ORDER BY (p.product_code = 'sponsored_category') DESC, p.bid_cpc DESC NULLS LAST, random() LIMIT 2`,
  [words, category, city]);
  await impressions(rows.map((r) => r.promotion_id));
  return rows.map((r) => ({ ...r, sponsored: true }));
}

/** A click on a promotion. Sponsored search is charged once per visitor per day. */
async function click(promotionId, visitorKey) {
  const { rows } = await pool.query('SELECT * FROM venue_promotions WHERE id = $1', [promotionId]);
  const p = rows[0];
  if (!p) return null;
  await pool.query('UPDATE venue_promotions SET clicks = clicks + 1 WHERE id = $1', [p.id]);
  if (p.product_code === 'sponsored_search' && p.status === 'active') {
    const hash = crypto.createHash('sha256').update(`${visitorKey}:${p.id}`).digest('hex');
    const charge = round2(Math.min(parseFloat(p.bid_cpc), parseFloat(p.budget) - parseFloat(p.spent)));
    if (charge > 0) {
      const ins = await pool.query(`INSERT INTO venue_promotion_clicks (promotion_id, visitor_hash, charged) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING promotion_id`, [p.id, hash, charge]);
      if (ins.rows[0]) {
        const upd = await pool.query(`
          UPDATE venue_promotions SET spent = spent + $2, status = CASE WHEN spent + $2 >= budget THEN 'completed' ELSE status END, updated_at = NOW()
          WHERE id = $1 RETURNING spent, budget`, [p.id, charge]);
        void upd;
      }
    }
  }
  return { businessId: p.business_id, url: `/restaurants/${p.business_id}` };
}

// ------------------------------------------------------------------ lifecycle

/** Daily: start scheduled promotions, finish expired ones, bill monthly services. */
async function runDaily() {
  const started = await pool.query(`UPDATE venue_promotions SET status = 'active', updated_at = NOW() WHERE status = 'scheduled' AND start_date <= CURRENT_DATE RETURNING *`);
  for (const p of started.rows) if (['push_campaign', 'email_campaign'].includes(p.product_code)) await sendCampaign(p);
  const ended = await pool.query(`UPDATE venue_promotions SET status = 'completed', updated_at = NOW() WHERE status = 'active' AND end_date IS NOT NULL AND end_date < CURRENT_DATE RETURNING id`);
  // Monthly services renew onto the invoice each month after the first.
  const monthly = await pool.query(`
    SELECT p.*, ap.name, ap.price FROM venue_promotions p JOIN ad_products ap ON ap.code = p.product_code
    WHERE p.status = 'active' AND ap.pricing_model = 'per_month' AND p.start_date < date_trunc('month', NOW())`);
  let renewed = 0;
  for (const p of monthly.rows) {
    const item = await billing.addCharge({ businessId: p.business_id, kind: 'advertising', amount: parseFloat(p.price),
      description: `${p.name}, ${period()}`, sourceType: 'promotion', sourceId: p.id, key: `promo:${p.id}:${period()}` });
    if (item) renewed++;
  }
  return { started: started.rowCount, ended: ended.rowCount, renewed };
}

/** Cancel: sponsored search returns its unspent budget (card refund or invoice credit). */
async function cancel(id, businessId, actorId) {
  const { rows } = await pool.query('SELECT * FROM venue_promotions WHERE id = $1 AND business_id = $2', [id, businessId]);
  const p = rows[0];
  if (!p) throw err(404, 'Promotion not found');
  if (['cancelled', 'completed', 'rejected'].includes(p.status)) throw err(409, 'This promotion has already ended');
  await pool.query(`UPDATE venue_promotions SET status = 'cancelled', updated_at = NOW() WHERE id = $1`, [p.id]);
  let returned = 0;
  if (p.product_code === 'sponsored_search' && p.status !== 'pending_payment') {
    returned = round2(parseFloat(p.budget) - parseFloat(p.spent));
    if (returned > 0) {
      if (p.payment_mode === 'card' && p.payment_intent_id) await orchestrator.refund(p.payment_intent_id, { amount: returned, reason: 'Unspent sponsored search budget', actorId });
      else if (p.payment_mode === 'invoice') {
        await billing.addCharge({ businessId, kind: 'advertising', amount: -returned, description: 'Unspent sponsored search budget returned',
          sourceType: 'promotion', sourceId: p.id, key: `promo:${p.id}:unspent` });
      }
    }
  }
  return { cancelled: true, returned };
}

orchestrator.onPurpose('ad_purchase', {
  async refunded(intent, { refund }) {
    await ledger.post({ key: `ad-refund:${refund.id}`, kind: 'advertising_refund', businessId: intent.business_id, sourceType: 'promotion',
      sourceId: intent.purpose_id, description: `Advertising refund (${intent.reference})`,
      lines: [{ account: 'revenue:advertising', debit: parseFloat(refund.amount) }, { account: 'clearing:paystack', credit: parseFloat(refund.amount) }] });
  }
});

module.exports = {
  products, product, quote, create, activate, creditsAvailable, audience, featuredRestaurants, homepage, featuredDishes,
  sponsored, click, runDaily, cancel, sendCampaign, unsubscribeToken, verifyUnsubscribe
};
