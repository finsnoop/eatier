/**
 * API Access (Enterprise): manage the owner's API key.
 * Keys are shown once on creation/rotation and stored only as SHA-256 hashes.
 * The API itself lives at /api/v1 (routes/api-v1.js).
 */
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const pool = require('../config/database');
const { authenticateToken } = require('../middleware/auth');
const { requireFeature } = require('../middleware/featureGuard');

const hashKey = (k) => crypto.createHash('sha256').update(k).digest('hex');

function newKey() {
  const key = `itiyum_live_${crypto.randomBytes(24).toString('hex')}`;
  return { key, prefix: key.slice(0, 16), hash: hashKey(key) };
}

// Key status (never the key itself)
router.get('/key', authenticateToken, requireFeature('apiAccess'), async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT key_prefix, created_at, last_used_at, revoked_at FROM api_keys WHERE user_id = $1', [req.user.userId]);
    const k = rows[0];
    res.json({
      hasKey: !!(k && k.key_prefix && !k.revoked_at),
      keyPrefix: k?.key_prefix || null,
      createdAt: k?.created_at || null,
      lastUsedAt: k?.last_used_at || null,
      baseUrl: `${(process.env.API_BASE_URL || `${process.env.FRONTEND_URL || 'https://itiyum.com'}/api`).replace(/\/$/, '')}/v1`
    });
  } catch (error) {
    console.error('API key status error:', error.message);
    res.status(500).json({ error: 'Failed to load API key' });
  }
});

// Create or rotate: returns the plain key ONCE
async function issue(req, res) {
  try {
    const k = newKey();
    await pool.query(
      `INSERT INTO api_keys (user_id, key_prefix, key_hash, created_at, last_used_at, revoked_at)
       VALUES ($1, $2, $3, NOW(), NULL, NULL)
       ON CONFLICT (user_id) DO UPDATE SET key_prefix = $2, key_hash = $3, created_at = NOW(), last_used_at = NULL, revoked_at = NULL`,
      [req.user.userId, k.prefix, k.hash]);
    res.status(201).json({ apiKey: k.key, keyPrefix: k.prefix, message: 'Copy this key now: it will not be shown again.' });
  } catch (error) {
    console.error('API key issue error:', error.message);
    res.status(500).json({ error: 'Failed to create API key' });
  }
}
router.post('/key', authenticateToken, requireFeature('apiAccess'), issue);
router.post('/key/rotate', authenticateToken, requireFeature('apiAccess'), issue);

// Revoking is always allowed (even after a downgrade)
router.delete('/key', authenticateToken, async (req, res) => {
  try {
    await pool.query('UPDATE api_keys SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [req.user.userId]);
    res.json({ revoked: true });
  } catch (error) {
    console.error('API key revoke error:', error.message);
    res.status(500).json({ error: 'Failed to revoke API key' });
  }
});

// Backwards-compatible probe: GET /api/api-access/me with x-api-key
router.get('/me', (req, res) => res.redirect(307, '/api/v1/me'));

module.exports = router;
module.exports.hashKey = hashKey;
