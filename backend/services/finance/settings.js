/**
 * Finance settings (VAT, invoicing, credit control), editable in Admin → Finance.
 * Values are cached for a minute; setSetting clears the cache.
 */
const pool = require('../../config/database');

const DEFAULTS = {
  vat_enabled: 'false',
  vat_rate: '15',
  vat_number: '',
  legal_name: 'Itiyum',
  legal_address: 'Beacon Rock, 301, 21 Lighthouse Rd, Durban, uMhlanga, 4320, South Africa',
  bank_details: '',
  invoice_day: '1',
  payment_terms_days: '7',
  overdue_restrict_days: '30',
  default_credit_limit: '5000',
  lead_fee: '35',
  group_booking_size: '10',
  delivery_margin_percent: '10',
  delivery_margin_min: '2',
  delivery_margin_max: '12'
};
const NUMERIC = new Set(['vat_rate', 'invoice_day', 'payment_terms_days', 'overdue_restrict_days', 'default_credit_limit', 'lead_fee', 'group_booking_size',
  'delivery_margin_percent', 'delivery_margin_min', 'delivery_margin_max']);
const BOOLEAN = new Set(['vat_enabled']);

let cache = null;
let cachedAt = 0;

function parse(key, value) {
  if (BOOLEAN.has(key)) return value === true || value === 'true';
  if (NUMERIC.has(key)) { const n = parseFloat(value); return Number.isFinite(n) ? n : parseFloat(DEFAULTS[key]); }
  return value == null ? '' : String(value);
}

async function getAll() {
  if (cache && Date.now() - cachedAt < 60000) return cache;
  const out = {};
  for (const [k, v] of Object.entries(DEFAULTS)) out[k] = parse(k, v);
  try {
    const { rows } = await pool.query('SELECT key, value FROM finance_settings');
    for (const r of rows) if (r.key in DEFAULTS) out[r.key] = parse(r.key, r.value);
  } catch (_) { /* table not migrated yet: defaults */ }
  cache = out;
  cachedAt = Date.now();
  return out;
}

async function get(key) {
  return (await getAll())[key];
}

/** Validate and save settings; returns the new values. */
async function setMany(values, actorId) {
  const clean = {};
  for (const [key, raw] of Object.entries(values || {})) {
    if (!(key in DEFAULTS)) continue;
    if (BOOLEAN.has(key)) clean[key] = raw === true || raw === 'true' ? 'true' : 'false';
    else if (NUMERIC.has(key)) {
      const n = parseFloat(raw);
      if (!Number.isFinite(n) || n < 0) throw Object.assign(new Error(`${key} must be a non-negative number`), { status: 400 });
      if (key === 'vat_rate' && n > 30) throw Object.assign(new Error('vat_rate looks wrong'), { status: 400 });
      if (key === 'invoice_day' && (n < 1 || n > 28)) throw Object.assign(new Error('invoice_day must be between 1 and 28'), { status: 400 });
      clean[key] = String(n);
    } else clean[key] = String(raw ?? '').slice(0, 300);
  }
  for (const [key, value] of Object.entries(clean)) {
    await pool.query(`
      INSERT INTO finance_settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [key, value, actorId || null]);
  }
  cache = null;
  return getAll();
}

function clearCache() { cache = null; }

module.exports = { getAll, get, setMany, clearCache, DEFAULTS };
