/**
 * Push-token registration for the native iOS / Android apps.
 *
 *   POST /api/devices             { platform: 'ios'|'android', token, appVersion?, environment? }
 *   POST /api/devices/unregister  { token }
 *
 * A token belongs to one device, so registering it moves it to the signed-in user
 * (the previous owner of a shared phone stops receiving pushes).
 */
const express = require('express');
const pool = require('../config/database');
const { authenticateToken } = require('../middleware/auth');

const router = express.Router();
router.use(authenticateToken);

const TOKEN_RULES = {
  ios: /^[0-9a-fA-F]{64,200}$/,              // APNs device token (hex)
  android: /^[A-Za-z0-9_:\-.]{20,512}$/      // FCM registration token
};
const MAX_DEVICES_PER_USER = 10;

router.post('/', async (req, res) => {
  const platform = String(req.body?.platform || '').toLowerCase();
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  const appVersion = typeof req.body?.appVersion === 'string' ? req.body.appVersion.slice(0, 40) : null;
  const environment = req.body?.environment === 'sandbox' ? 'sandbox' : 'production';
  if (!TOKEN_RULES[platform]) return res.status(400).json({ error: 'platform must be ios or android' });
  if (!TOKEN_RULES[platform].test(token)) return res.status(400).json({ error: 'Invalid push token' });

  try {
    await pool.query(`
      INSERT INTO mobile_devices (user_id, platform, token, app_version, environment)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (token) DO UPDATE SET
        user_id = EXCLUDED.user_id, platform = EXCLUDED.platform, app_version = EXCLUDED.app_version,
        environment = EXCLUDED.environment, last_seen_at = NOW()`,
    [req.user.id, platform, token, appVersion, environment]);
    // Keep the newest devices only; stale tokens of old phones are dropped.
    await pool.query(`
      DELETE FROM mobile_devices WHERE user_id = $1 AND id NOT IN (
        SELECT id FROM mobile_devices WHERE user_id = $1 ORDER BY last_seen_at DESC LIMIT ${MAX_DEVICES_PER_USER})`,
    [req.user.id]);
    res.status(201).json({ registered: true });
  } catch (err) {
    console.error('Device registration failed:', err.message);
    res.status(500).json({ error: 'Could not register this device for notifications' });
  }
});

router.post('/unregister', async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!token) return res.status(400).json({ error: 'token is required' });
  try {
    const { rowCount } = await pool.query('DELETE FROM mobile_devices WHERE token = $1 AND user_id = $2', [token, req.user.id]);
    res.json({ unregistered: rowCount > 0 });
  } catch (err) {
    console.error('Device unregister failed:', err.message);
    res.status(500).json({ error: 'Could not unregister this device' });
  }
});

module.exports = router;
