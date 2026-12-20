/**
 * Account deletion that erases personal data (POPIA, and the App Store / Google Play
 * account-deletion rules), used by DELETE /api/users/:userId (the website and the apps).
 *
 * - The user row stays so orders, bookings, payments and reviews keep their references,
 *   but its personal fields are cleared and every session is revoked.
 * - Personal data that is not a business record is deleted (devices, notifications,
 *   favourites, saved addresses, saved payment methods, carts, consents, social content...).
 * - Records restaurants and accounting must keep (orders, bookings, payments) remain,
 *   with the person's contact details removed; upcoming bookings and open orders are cancelled.
 * - A business owner's venues are taken offline.
 *
 * Runs in one transaction; each step uses a savepoint so a table that does not exist on an
 * older database cannot block the rest.
 */
const pool = require('../config/database');

const PERSONAL_USER_COLUMNS = [
  'password_hash', 'phone', 'avatar_url', 'profile_photo', 'background_photo', 'bio', 'country', 'date_of_birth',
  'gender', 'oauth_provider', 'oauth_id', 'two_factor_secret', 'two_factor_backup_codes', 'street', 'city', 'state',
  'zip_code', 'specialty_dishes', 'certifications', 'portfolio_images', 'delivery_address', 'delivery_city',
  'delivery_state', 'delivery_postal_code', 'delivery_country', 'digital_card_customization'
];

const DELETE_STEPS = [
  'DELETE FROM mobile_devices WHERE user_id = $1',
  'DELETE FROM notifications WHERE user_id = $1',
  'DELETE FROM notification_settings WHERE user_id = $1',
  'DELETE FROM user_preferences WHERE user_id = $1',
  'DELETE FROM user_sessions WHERE user_id = $1',
  'DELETE FROM user_presence WHERE user_id = $1',
  'DELETE FROM typing_indicators WHERE user_id = $1',
  'DELETE FROM password_reset_tokens WHERE user_id = $1',
  'DELETE FROM favorites WHERE user_id = $1',
  'DELETE FROM favorite_collections WHERE user_id = $1',
  'DELETE FROM user_delivery_addresses WHERE user_id = $1',
  'DELETE FROM payment_methods WHERE user_id = $1',
  'DELETE FROM shopping_carts WHERE user_id = $1',
  'DELETE FROM marketing_consents WHERE user_id = $1',
  'DELETE FROM loyalty_events WHERE user_id = $1',
  'DELETE FROM loyalty_members WHERE user_id = $1',
  'DELETE FROM chat_history WHERE user_id = $1',
  'DELETE FROM account_activity WHERE user_id = $1',
  'DELETE FROM user_activity_feed WHERE user_id = $1',
  'DELETE FROM api_keys WHERE user_id = $1',
  'DELETE FROM webhooks WHERE user_id = $1',
  // Social content the person published
  'DELETE FROM post_likes WHERE user_id = $1',
  'DELETE FROM post_comment_likes WHERE user_id = $1',
  'DELETE FROM activity_likes WHERE user_id = $1',
  'DELETE FROM community_post_likes WHERE user_id = $1',
  'DELETE FROM blog_post_likes WHERE user_id = $1',
  'DELETE FROM message_reactions WHERE user_id = $1',
  'DELETE FROM post_comments WHERE user_id = $1',
  'DELETE FROM activity_comments WHERE user_id = $1',
  'DELETE FROM community_post_comments WHERE user_id = $1',
  'DELETE FROM community_posts WHERE user_id = $1',
  'DELETE FROM user_posts WHERE user_id = $1',
  'DELETE FROM stories WHERE user_id = $1',
  'DELETE FROM user_shares WHERE user_id = $1'
];

const ANONYMISE_STEPS = [
  // Upcoming bookings and open orders cannot be honoured for a deleted account.
  `UPDATE bookings SET status = 'cancelled', cancelled_at = NOW(), cancellation_reason = 'Account deleted'
     WHERE user_id = $1 AND status IN ('pending', 'confirmed')`,
  `UPDATE orders SET status = 'cancelled' WHERE user_id = $1 AND status = 'pending'`,
  `UPDATE specialist_bookings SET status = 'cancelled' WHERE client_id = $1 AND status IN ('pending', 'confirmed')`,
  // Business records stay; the person's contact details go.
  `UPDATE bookings SET contact_name = 'Deleted user', contact_email = NULL, contact_phone = NULL,
     special_requests = NULL WHERE user_id = $1`,
  `UPDATE orders SET guest_name = NULL, guest_email = NULL, guest_phone = NULL,
     delivery_address = NULL, delivery_instructions = NULL WHERE user_id = $1`,
  `UPDATE specialist_bookings SET contact_name = 'Deleted user', contact_email = NULL, contact_phone = NULL,
     event_address = NULL WHERE client_id = $1`,
  // Analytics keep their counts without pointing at the person.
  'UPDATE page_view_events SET user_id = NULL WHERE user_id = $1',
  'UPDATE analytics_events SET user_id = NULL WHERE user_id = $1',
  'UPDATE ad_clicks SET user_id = NULL WHERE user_id = $1',
  'UPDATE ad_impressions SET user_id = NULL WHERE user_id = $1',
  // A business owner's venues go offline (they stay in the database for the records).
  `UPDATE businesses SET account_status = 'inactive', updated_at = NOW() WHERE owner_id = $1`
];

/**
 * Erase the account. Returns false when the user does not exist or is already deleted.
 */
async function deleteAccount(userId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      "SELECT id FROM users WHERE id = $1 AND account_status != 'deleted' FOR UPDATE", [userId]);
    if (!rows.length) { await client.query('ROLLBACK'); return false; }

    for (const sql of [...ANONYMISE_STEPS, ...DELETE_STEPS]) {
      await client.query('SAVEPOINT step');
      try {
        await client.query(sql, [userId]);
        await client.query('RELEASE SAVEPOINT step');
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT step');
        // Missing table or column on an older database: nothing to erase there.
        if (!['42P01', '42703'].includes(err.code)) console.error('Account deletion step failed:', err.code, err.message);
      }
    }

    await client.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS tokens_valid_after TIMESTAMP WITH TIME ZONE');
    // Clear every personal column this database has (older schemas lack some of them).
    const { rows: cols } = await client.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'users' AND is_nullable = 'YES' AND column_name = ANY($1)`,
      [PERSONAL_USER_COLUMNS]);
    const clears = cols.map((c) => `${c.column_name} = NULL`); // names come from the fixed list above
    await client.query(`
      UPDATE users SET
        ${clears.length ? clears.join(', ') + ',' : ''}
        account_status = 'deleted',
        email = 'deleted-' || id::text || '@deleted.invalid',
        first_name = 'Deleted',
        last_name = 'user',
        tokens_valid_after = NOW(),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $1`, [userId]);
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { deleteAccount };
