#!/usr/bin/env node
/**
 * One-off: encrypt any integration credentials still stored in plaintext.
 * Safe to run repeatedly (already-encrypted rows are skipped).
 *   node scripts/encrypt-integration-credentials.js
 */
const pool = require('../config/database');
const { encryptJson, isEncrypted } = require('../utils/secretBox');

(async () => {
  let updated = 0;
  try {
    const exists = await pool.query("SELECT to_regclass('integration_connections') AS t");
    if (!exists.rows[0].t) {
      console.log('integration_connections table not found; nothing to do');
      return;
    }
    const { rows } = await pool.query('SELECT id, credentials FROM integration_connections WHERE credentials IS NOT NULL');
    for (const row of rows) {
      const value = typeof row.credentials === 'string' ? JSON.parse(row.credentials) : row.credentials;
      if (isEncrypted(value)) continue;
      await pool.query('UPDATE integration_connections SET credentials = $1 WHERE id = $2',
        [JSON.stringify(encryptJson(value)), row.id]);
      updated++;
    }
    console.log(`Encrypted ${updated} of ${rows.length} integration credential record(s)`);
  } catch (err) {
    console.error('Failed:', err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
