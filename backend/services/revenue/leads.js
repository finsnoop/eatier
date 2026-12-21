/**
 * Lead generation (management proposal slide 3): diners and companies post an event,
 * catering, group-booking or private-chef request; Itiyum offers it to up to three
 * matching venues. A venue pays the lead fee only when it accepts the lead, and only then
 * sees the contact details (the requester consented to share them with matched venues).
 */
const pool = require('../../config/database');
const billing = require('../finance/billing');
const settings = require('../finance/settings');

const MAX_MATCHES = 3;
const KINDS = ['event', 'catering', 'group_booking', 'private_chef'];
const err = (status, message, code) => Object.assign(new Error(message), { status, code });

function clean(body, userId) {
  const s = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
  const lead = {
    kind: KINDS.includes(body.kind) ? body.kind : null,
    contact_name: s(body.contactName, 160), contact_email: s(body.contactEmail, 255), contact_phone: s(body.contactPhone, 40),
    city: s(body.city, 120), event_date: /^\d{4}-\d{2}-\d{2}$/.test(body.eventDate || '') ? body.eventDate : null,
    guests: Number.isInteger(+body.guests) && +body.guests > 0 ? Math.min(+body.guests, 5000) : null,
    budget: +body.budget > 0 ? Math.round(+body.budget * 100) / 100 : null,
    cuisine: s(body.cuisine, 80), details: s(body.details, 2000), user_id: userId || null
  };
  if (!lead.kind) throw err(400, 'Choose what you need: event, catering, group booking or private chef');
  if (!lead.contact_name || !lead.contact_email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(lead.contact_email)) throw err(400, 'Add your name and a valid email');
  if (!lead.city) throw err(400, 'Add the city');
  if (body.consentShare !== true) throw err(400, 'Agree to share your request with up to three matching venues');
  if (lead.event_date && lead.event_date < new Date().toISOString().slice(0, 10)) throw err(400, 'The date has already passed');
  return lead;
}

/** Venues in the city that can serve this request, best rated first. Chefs for private_chef. */
async function match(lead) {
  const { rows } = await pool.query(`
    SELECT b.id, b.owner_id FROM businesses b
    WHERE COALESCE(b.account_status, 'active') = 'active' AND LOWER(b.city) = LOWER($1)
      AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM unnest(COALESCE(b.cuisine_types, ARRAY[]::text[])) c WHERE LOWER(c) LIKE '%' || LOWER($2) || '%'))
      AND (($3 = 'private_chef') = (LOWER(COALESCE(b.business_type, '')) LIKE '%chef%'))
      AND b.orders_restricted_at IS NULL
    ORDER BY b.average_rating DESC NULLS LAST, b.total_reviews DESC NULLS LAST LIMIT $4`, [lead.city, lead.cuisine, lead.kind, MAX_MATCHES]);
  if (rows.length || !lead.cuisine) return rows;
  return match({ ...lead, cuisine: null }); // widen: any cuisine in the city
}

async function create(body, userId) {
  const lead = clean(body, userId);
  const { rows } = await pool.query(`
    INSERT INTO leads (kind, user_id, contact_name, contact_email, contact_phone, city, event_date, guests, budget, cuisine, details, consent_share)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true) RETURNING *`,
  [lead.kind, lead.user_id, lead.contact_name, lead.contact_email, lead.contact_phone, lead.city, lead.event_date, lead.guests,
    lead.budget, lead.cuisine, lead.details]);
  const saved = rows[0];
  const venues = await match(lead);
  const fee = (await settings.getAll()).lead_fee;
  for (const v of venues) {
    await pool.query('INSERT INTO lead_matches (lead_id, business_id, fee) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [saved.id, v.id, fee]);
    await pool.query(`
      INSERT INTO notifications (user_id, tenant_id, type, title, message, data)
      SELECT u.id, u.tenant_id, 'lead_offer', 'New request near you', $2, jsonb_build_object('action_url', '/business/leads', 'lead_id', $3::text)
      FROM users u WHERE u.id = $1`,
    [v.owner_id, `${label(lead.kind)}${lead.guests ? ` for ${lead.guests}` : ''}${lead.event_date ? ` on ${lead.event_date}` : ''} in ${lead.city}.`, saved.id]).catch(() => {});
  }
  if (venues.length) await pool.query(`UPDATE leads SET status = 'matched' WHERE id = $1`, [saved.id]);
  return { id: saved.id, matched: venues.length };
}

const label = (k) => ({ event: 'Event', catering: 'Catering', group_booking: 'Group booking', private_chef: 'Private chef' }[k] || 'Request');

/** Leads offered to a venue. Contact details only after acceptance. */
async function forBusiness(businessId) {
  const { rows } = await pool.query(`
    SELECT l.id, l.kind, l.city, l.event_date, l.guests, l.budget, l.cuisine, l.details, l.created_at, m.status, m.fee, m.responded_at,
      CASE WHEN m.status = 'accepted' THEN l.contact_name END AS contact_name,
      CASE WHEN m.status = 'accepted' THEN l.contact_email END AS contact_email,
      CASE WHEN m.status = 'accepted' THEN l.contact_phone END AS contact_phone
    FROM lead_matches m JOIN leads l ON l.id = m.lead_id
    WHERE m.business_id = $1 AND l.status <> 'spam' ORDER BY l.created_at DESC LIMIT 200`, [businessId]);
  return rows.map((r) => ({ ...r, fee: r.fee == null ? null : parseFloat(r.fee), budget: r.budget == null ? null : parseFloat(r.budget) }));
}

async function respond(leadId, businessId, accept) {
  const { rows } = await pool.query(`
    UPDATE lead_matches m SET status = $3, responded_at = NOW()
    FROM leads l WHERE l.id = m.lead_id AND m.lead_id = $1 AND m.business_id = $2 AND m.status = 'offered' AND l.status <> 'spam'
    RETURNING m.*, l.kind, l.city`, [leadId, businessId, accept ? 'accepted' : 'declined']);
  const m = rows[0];
  if (!m) throw err(409, 'This request is no longer open');
  if (accept && parseFloat(m.fee) > 0) {
    await billing.addCharge({ businessId, kind: 'lead_fee', amount: parseFloat(m.fee), description: `${label(m.kind)} lead, ${m.city}`,
      sourceType: 'lead', sourceId: leadId, key: `lead:${leadId}:${businessId}` });
  }
  return (await forBusiness(businessId)).find((l) => l.id === leadId);
}

/** Offers not answered in 7 days expire; admin can mark spam (reverses any fee charged). */
async function expire() {
  const r = await pool.query(`UPDATE lead_matches SET status = 'expired' WHERE status = 'offered' AND created_at < NOW() - INTERVAL '7 days'`);
  return r.rowCount;
}

async function markSpam(leadId) {
  const { rows } = await pool.query(`UPDATE leads SET status = 'spam' WHERE id = $1 RETURNING id`, [leadId]);
  if (!rows[0]) throw err(404, 'Lead not found');
  const { rows: accepted } = await pool.query(`SELECT business_id, fee FROM lead_matches WHERE lead_id = $1 AND status = 'accepted'`, [leadId]);
  for (const a of accepted) {
    await billing.addCharge({ businessId: a.business_id, kind: 'lead_fee', amount: -parseFloat(a.fee), description: 'Lead fee credited (request was not genuine)',
      sourceType: 'lead', sourceId: leadId, key: `lead:${leadId}:${a.business_id}:spam` });
  }
  return { credited: accepted.length };
}

async function list({ status = null, limit = 100 } = {}) {
  const { rows } = await pool.query(`
    SELECT l.*, (SELECT json_agg(json_build_object('business_id', m.business_id, 'business_name', b.business_name, 'status', m.status, 'fee', m.fee))
                 FROM lead_matches m JOIN businesses b ON b.id = m.business_id WHERE m.lead_id = l.id) AS matches
    FROM leads l WHERE ($1::text IS NULL OR l.status = $1) ORDER BY l.created_at DESC LIMIT $2`, [status, Math.min(limit, 500)]);
  return rows;
}

module.exports = { KINDS, create, match, forBusiness, respond, expire, markSpam, list };
