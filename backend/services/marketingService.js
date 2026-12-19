/**
 * Email Marketing (Professional plan and above), POPIA-aligned:
 *  - only diners who ticked an explicit opt-in (booking/checkout) are contactable
 *  - every email carries a one-click unsubscribe link and List-Unsubscribe header
 *  - monthly send limits per plan (limits.email_monthly_limit, default below)
 */
const pool = require('../config/database');
const { sendMail, generateEmailWrapper } = require('./emailService');

const DEFAULT_MONTHLY_LIMIT = { professional: 5000, enterprise: 50000 };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function monthlyLimit(limits) {
  const f = limits?.features || {};
  if (Number.isInteger(f.emailMonthlyLimit)) return f.emailMonthlyLimit;
  return f.apiAccess ? DEFAULT_MONTHLY_LIMIT.enterprise : DEFAULT_MONTHLY_LIMIT.professional;
}

/** Record an explicit opt-in. Ignores invalid input; never throws. */
async function recordConsent({ businessId, email, userId = null, name = null, source = 'booking' }) {
  try {
    const e = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!businessId || !EMAIL_RE.test(e) || e.length > 254) return false;
    await pool.query(
      `INSERT INTO marketing_consents (business_id, email, user_id, name, source)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (business_id, email) DO UPDATE
         SET unsubscribed_at = NULL, consented_at = NOW(),
             user_id = COALESCE(EXCLUDED.user_id, marketing_consents.user_id),
             name = COALESCE(EXCLUDED.name, marketing_consents.name), source = EXCLUDED.source`,
      [businessId, e, userId, name ? String(name).slice(0, 200) : null, source]);
    return true;
  } catch (err) {
    console.error('Marketing consent failed:', err.message);
    return false;
  }
}

async function sentThisMonth(businessIds) {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(sent_count), 0)::int AS n FROM email_campaigns
     WHERE business_id = ANY($1::uuid[]) AND sent_at >= date_trunc('month', NOW())`, [businessIds]);
  return rows[0].n;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderBody(body, businessName, unsubscribeUrl) {
  const paragraphs = escapeHtml(body).split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px;line-height:1.6">${p.replace(/\n/g, '<br>')}</p>`).join('');
  const footer = `<p style="margin-top:24px;font-size:12px;color:#6b7280">You are receiving this because you opted in to news from ${escapeHtml(businessName)} on Itiyum.
    <a href="${unsubscribeUrl}" style="color:#6b7280">Unsubscribe</a></p>`;
  try {
    return generateEmailWrapper(`${paragraphs}${footer}`, escapeHtml(businessName));
  } catch {
    return `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto">${paragraphs}${footer}</div>`;
  }
}

/**
 * Send a campaign to every subscribed address of a venue. Runs in the background
 * after the caller has accepted the request; updates email_campaigns as it goes.
 */
async function sendCampaign(campaignId) {
  const { rows } = await pool.query(
    `SELECT c.*, b.business_name FROM email_campaigns c JOIN businesses b ON b.id = c.business_id WHERE c.id = $1`, [campaignId]);
  const c = rows[0];
  if (!c) return;
  const apiBase = (process.env.API_BASE_URL || `${process.env.FRONTEND_URL || 'https://itiyum.com'}/api`).replace(/\/$/, '');
  const subs = await pool.query(
    `SELECT email, unsubscribe_token FROM marketing_consents
     WHERE business_id = $1 AND unsubscribed_at IS NULL ORDER BY consented_at LIMIT $2`, [c.business_id, c.recipients || 0]);
  let sent = 0;
  let failed = 0;
  for (const s of subs.rows) {
    const unsubscribeUrl = `${apiBase}/marketing/unsubscribe/${s.unsubscribe_token}`;
    const r = await sendMail({
      to: s.email,
      subject: c.subject,
      html: renderBody(c.body, c.business_name, unsubscribeUrl),
      text: `${c.body}\n\n—\nUnsubscribe: ${unsubscribeUrl}`,
      headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
    });
    if (r.ok) sent += 1; else failed += 1;
  }
  await pool.query(
    `UPDATE email_campaigns SET status = $2, sent_count = $3, failed_count = $4, sent_at = NOW() WHERE id = $1`,
    [campaignId, sent > 0 || subs.rows.length === 0 ? 'sent' : 'failed', sent, failed]);
}

module.exports = { recordConsent, sendCampaign, monthlyLimit, sentThisMonth, EMAIL_RE, DEFAULT_MONTHLY_LIMIT };
