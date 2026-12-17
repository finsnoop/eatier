const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const crypto = require('crypto');
const { authenticateToken } = require('../middleware/auth');
const { requireFeature } = require('../middleware/featureGuard');

/**
 * GET /api/api-access/me
 * PUBLIC API endpoint - authenticate via `x-api-key` header (Enterprise API access).
 * Returns the caller's public business/profile data.
 */
router.get('/me', async (req, res) => {
  try {
    const apiKey = req.headers['x-api-key'];
    if (!apiKey) {
      return res.status(401).json({ error: 'Missing x-api-key header' });
    }

    const keyResult = await pool.query(`
      SELECT ak.user_id, ak.api_key, u.email, u.first_name, u.last_name,
             u.tenant_id, u.account_status
      FROM api_keys ak
      JOIN users u ON u.id = ak.user_id
      WHERE ak.api_key = $1
    `, [apiKey]);

    if (keyResult.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid API key' });
    }

    const user = keyResult.rows[0];

    // Update last_used_at (fire-and-forget)
    pool.query('UPDATE api_keys SET last_used_at = NOW() WHERE user_id = $1', [user.user_id]).catch(() => {});

    const businessResult = await pool.query(
      'SELECT id, business_name, business_type, email, phone, city, country, average_rating FROM businesses WHERE owner_id = $1 AND account_status != \'deleted\' LIMIT 3',
      [user.user_id]
    );

    res.json({
      api: 'itiyum/v1',
      user: {
        id: user.user_id,
        email: user.email,
        name: `${user.first_name || ''} ${user.last_name || ''}`.trim() || 'User',
        accountStatus: user.account_status
      },
      businesses: businessResult.rows
    });
  } catch (error) {
    console.error('API access /me error:', error);
    res.status(500).json({ error: 'Failed to serve API response' });
  }
});

/**
 * GET /api/api-access/key  (Enterprise feature)
 * Returns (or lazily creates) the caller's API key.
 */
router.get('/key', authenticateToken, requireFeature('apiAccess'), async (req, res) => {
  try {
    const userId = req.user.userId;

    const existing = await pool.query('SELECT api_key, created_at FROM api_keys WHERE user_id = $1', [userId]);
    if (existing.rows.length > 0) {
      return res.json({ apiKey: existing.rows[0].api_key, createdAt: existing.rows[0].created_at });
    }

    const apiKey = `itiyum_${crypto.randomBytes(24).toString('hex')}`;
    await pool.query('INSERT INTO api_keys (user_id, api_key) VALUES ($1, $2)', [userId, apiKey]);

    res.json({ apiKey, createdAt: new Date() });
  } catch (error) {
    console.error('Error fetching API key:', error);
    res.status(500).json({ error: 'Failed to create API key' });
  }
});

/**
 * POST /api/api-access/key/rotate  (Enterprise feature)
 * Regenerates the caller's API key.
 */
router.post('/key/rotate', authenticateToken, requireFeature('apiAccess'), async (req, res) => {
  try {
    const userId = req.user.userId;
    const apiKey = `itiyum_${crypto.randomBytes(24).toString('hex')}`;
    await pool.query(`
      INSERT INTO api_keys (user_id, api_key) VALUES ($1, $2)
      ON CONFLICT (user_id) DO UPDATE SET api_key = $2, created_at = NOW(), last_used_at = NULL
    `, [userId, apiKey]);

    res.json({ apiKey });
  } catch (error) {
    console.error('Error rotating API key:', error);
    res.status(500).json({ error: 'Failed to rotate API key' });
  }
});

module.exports = router;
