/**
 * Authenticated encryption (AES-256-GCM) for secrets stored in the database,
 * such as third-party OAuth tokens.
 *
 * Key: INTEGRATIONS_ENCRYPTION_KEY (64 hex chars or base64 for 32 bytes).
 * Without it, a key is derived from JWT_SECRET with HKDF so encryption is still on,
 * but a dedicated key is strongly recommended: rotating JWT_SECRET would otherwise
 * make stored tokens unreadable (they would simply need reconnecting).
 *
 * Stored format: { "enc": "v1", "iv": b64, "tag": b64, "data": b64 }
 * Legacy plaintext objects are still readable and get re-encrypted on next write.
 */
const crypto = require('crypto');

let cachedKey = null;
let warned = false;

function getKey() {
  if (cachedKey) return cachedKey;
  const raw = process.env.INTEGRATIONS_ENCRYPTION_KEY;
  if (raw) {
    const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
    if (key.length !== 32) throw new Error('INTEGRATIONS_ENCRYPTION_KEY must encode exactly 32 bytes');
    cachedKey = key;
    return key;
  }
  if (!process.env.JWT_SECRET) throw new Error('No encryption key available');
  if (!warned) {
    warned = true;
    console.warn('⚠️  INTEGRATIONS_ENCRYPTION_KEY not set; deriving the integration encryption key from JWT_SECRET.');
  }
  cachedKey = Buffer.from(crypto.hkdfSync('sha256', process.env.JWT_SECRET, 'itiyum', 'integration-credentials:v1', 32));
  return cachedKey;
}

function isEncrypted(value) {
  return !!value && typeof value === 'object' && value.enc === 'v1' && value.iv && value.tag && value.data;
}

function encryptJson(obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  return {
    enc: 'v1',
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64')
  };
}

function decryptJson(value) {
  if (value === null || value === undefined) return value;
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (!isEncrypted(parsed)) return parsed; // legacy plaintext
  const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), Buffer.from(parsed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
  const out = Buffer.concat([decipher.update(Buffer.from(parsed.data, 'base64')), decipher.final()]);
  return JSON.parse(out.toString('utf8'));
}

module.exports = { encryptJson, decryptJson, isEncrypted };
