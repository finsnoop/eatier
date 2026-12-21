/** Encrypt a small object for a TEXT column (AES-256-GCM via utils/secretBox) and back. */
const { encryptJson, decryptJson } = require('../../utils/secretBox');

const seal = (obj) => JSON.stringify(encryptJson(obj));
function open(text) {
  if (!text) return null;
  try { return decryptJson(typeof text === 'string' ? JSON.parse(text) : text); } catch (_) { return null; }
}

module.exports = { seal, open };
