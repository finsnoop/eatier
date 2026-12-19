/**
 * Loyalty Program (Basic plan and above): a digital stamp card per venue.
 * A diner earns one visit stamp for every completed booking or order; every
 * `visits_required` stamps unlock a reward the venue redeems at the till.
 * Stamps are idempotent per source (a booking/order can only stamp once).
 */
const pool = require('../config/database');
const { businessHasFeature } = require('./subscriptionService');
const { createNotification } = require('../utils/notificationHelper');

async function getProgram(businessId) {
  const { rows } = await pool.query('SELECT * FROM loyalty_programs WHERE business_id = $1', [businessId]);
  return rows[0] || null;
}

/** Award a visit stamp. Silently does nothing when not applicable. */
async function recordVisit({ businessId, userId, sourceType, sourceId }) {
  if (!businessId || !userId) return null;
  try {
    const program = await getProgram(businessId);
    if (!program || !program.is_active) return null;
    if (!(await businessHasFeature(businessId, 'loyaltyProgram'))) return null;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const ev = await client.query(
        `INSERT INTO loyalty_events (business_id, user_id, kind, source_type, source_id)
         VALUES ($1, $2, 'visit', $3, $4) ON CONFLICT DO NOTHING RETURNING id`,
        [businessId, userId, sourceType, sourceId || null]);
      if (!ev.rowCount) { await client.query('ROLLBACK'); return null; }
      const m = await client.query(
        `INSERT INTO loyalty_members (business_id, user_id, visits, last_visit_at)
         VALUES ($1, $2, 1, NOW())
         ON CONFLICT (business_id, user_id) DO UPDATE SET visits = loyalty_members.visits + 1, last_visit_at = NOW()
         RETURNING *`, [businessId, userId]);
      let member = m.rows[0];
      let rewarded = false;
      if (member.visits % program.visits_required === 0) {
        const r = await client.query(
          'UPDATE loyalty_members SET rewards_available = rewards_available + 1 WHERE id = $1 RETURNING *', [member.id]);
        member = r.rows[0];
        await client.query(
          `INSERT INTO loyalty_events (business_id, user_id, kind, source_type) VALUES ($1, $2, 'reward', $3)`,
          [businessId, userId, sourceType]);
        rewarded = true;
      }
      await client.query('COMMIT');
      if (rewarded) {
        const u = await pool.query('SELECT tenant_id FROM users WHERE id = $1', [userId]);
        const b = await pool.query('SELECT business_name, slug FROM businesses WHERE id = $1', [businessId]);
        createNotification({
          userId, tenantId: u.rows[0]?.tenant_id, type: 'loyalty_reward',
          title: 'You unlocked a reward',
          message: `${b.rows[0]?.business_name || 'A restaurant'}: ${program.reward_description}. Show this at your next visit.`,
          actionUrl: '/user/loyalty', resolveRoute: false
        }).catch(() => {});
      }
      return { member, rewarded };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  } catch (e) {
    console.error('Loyalty stamp failed:', e.message);
    return null;
  }
}

module.exports = { getProgram, recordVisit };
