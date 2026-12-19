/**
 * Multi-location support: an owner may run several venues under one login.
 * The dashboard sends the venue it is working on in the `X-Business-Id` header;
 * owner lookups use activeBusinessOrder() so that venue is picked first (ownership
 * is still enforced by the surrounding WHERE owner_id/tenant_id clause), falling
 * back to the owner's first venue.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function activeBusinessId(req) {
  const raw = req && req.headers ? req.headers['x-business-id'] : null;
  return typeof raw === 'string' && UUID_RE.test(raw.trim()) ? raw.trim().toLowerCase() : null;
}

// Safe to interpolate: the id is validated against a strict UUID pattern.
function activeBusinessOrder(req, alias = '') {
  const col = alias ? `${alias}.` : '';
  const id = activeBusinessId(req);
  return id
    ? `ORDER BY (${col}id = '${id}') DESC, ${col}created_at ASC`
    : `ORDER BY ${col}created_at ASC`;
}

module.exports = { activeBusinessId, activeBusinessOrder, UUID_RE };
