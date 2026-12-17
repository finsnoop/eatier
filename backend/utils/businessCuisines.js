/**
 * Helpers for writing business cuisines to the relational catalog.
 *
 * Added with migration 050. `businesses.cuisine_types` used to be a free-text
 * TEXT[] that nothing ever wrote, so every owner-created business had no cuisine
 * and the /restaurants cuisine filter matched nothing. The relational table
 * `business_cuisines` is now the source of truth, and `businesses.cuisine_types`
 * is kept in sync by a database trigger.
 */

/**
 * Normalise arbitrary owner input (array, comma-separated string, JSON string)
 * into a de-duplicated array of catalog slugs.
 */
function normaliseCuisineInput(input) {
  let list = [];

  if (Array.isArray(input)) {
    list = input;
  } else if (typeof input === 'string' && input.trim() !== '') {
    const trimmed = input.trim();
    // Accept a JSON array as well as "a, b, c".
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = trimmed.split(',');
      }
    } else {
      list = trimmed.split(',');
    }
  }

  return [...new Set(
    list
      .map((c) => String(c).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''))
      .filter((c) => c.length > 0)
  )];
}

/**
 * Resolve slugs to catalog rows.
 *
 * Lookup is by slug first, then by display name, so an owner submitting
 * "Italian" or "Pad Thai" both resolve. Returns the matched rows plus the
 * slugs that matched nothing so the caller can report them instead of
 * silently discarding owner input.
 */
async function resolveCuisines(pool, slugs) {
  if (!slugs.length) return { rows: [], unknown: [] };

  const result = await pool.query(
    `SELECT id, slug, name, region, sort_order
       FROM cuisines
      WHERE is_active = true
        AND (slug = ANY($1::text[]) OR lower(name) = ANY($2::text[]))`,
    [slugs, slugs.map(s => s.replace(/_/g, ' '))]
  );

  const found = new Map();
  for (const row of result.rows) {
    // Prefer a slug match, but a name match is still a valid resolution.
    if (!found.has(row.slug) || row.slug === row.slug.toLowerCase()) {
      found.set(row.slug, row);
    }
  }

  // Index by lowercased name too, so "pad thai" resolves the "pad_thai" row.
  for (const row of result.rows) {
    const nameKey = row.name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    if (!found.has(nameKey)) found.set(nameKey, row);
  }

  const rows = [];
  const unknown = [];
  const seen = new Set();
  for (const slug of slugs) {
    const row = found.get(slug);
    if (!row) { unknown.push(slug); continue; }
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    rows.push(row);
  }
  return { rows, unknown };
}

/**
 * Replace a business's cuisines.
 *
 * @param {string} businessId
 * @param {*} cuisineInput  array | comma-separated string | JSON array string
 * @param {object} opts     { primarySlug?: string }  - which one is the headline cuisine
 * @returns {{ slugs: string[], unknown: string[] }}
 */
async function setBusinessCuisines(pool, businessId, cuisineInput, opts = {}) {
  const slugs = normaliseCuisineInput(cuisineInput);
  const { rows, unknown } = await resolveCuisines(pool, slugs);

  // Replace wholesale - the request body is the desired state.
  await pool.query('DELETE FROM business_cuisines WHERE business_id = $1', [businessId]);

  let primaryId = null;
  if (opts.primarySlug) {
    const wanted = normaliseCuisineInput(opts.primarySlug)[0];
    primaryId = rows.find(r => r.slug === wanted)?.id ?? null;
  }
  if (!primaryId && rows.length) primaryId = rows[0].id;

  for (const row of rows) {
    // The partial unique index allows only one primary per business, so set it
    // last (and only for one row).
    const isPrimary = row.id === primaryId;
    await pool.query(
      `INSERT INTO business_cuisines (business_id, cuisine_id, is_primary)
       VALUES ($1, $2, $3)
       ON CONFLICT (business_id, cuisine_id) DO UPDATE SET is_primary = EXCLUDED.is_primary`,
      [businessId, row.id, isPrimary]
    );
  }

  // Return catalog objects, not bare slugs, so the POST/PUT responses have the
    // same `cuisines: [{ slug, name }]` shape as the list and detail endpoints.
    // `slugs` is kept for callers that only need the slug strings.
    return {
      slugs: rows.map(r => r.slug),
      cuisines: rows.map(r => ({ slug: r.slug, name: r.name })),
      unknown
    };
}

/**
 * Re-classify a business's price tier from its menu.
 * Owners never set price_range directly - see migration 050.
 */
async function refreshPriceClassification(pool, businessId) {
  await pool.query('SELECT refresh_business_price_classification($1)', [businessId]);
}

module.exports = {
  normaliseCuisineInput,
  resolveCuisines,
  setBusinessCuisines,
  refreshPriceClassification
};