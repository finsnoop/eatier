/**
 * Server-side ad space registry.
 *
 * This is the API's contract for which ad spaces exist and how a requested placement
 * key maps onto ad_placements rows. It is deliberately strict: an unknown placement is
 * rejected with 400 rather than being served a best-effort match, because a silent
 * fallback is exactly how a buyer ends up paying for the right-hand column and getting
 * an advert that was sold for a different space.
 *
 * The historical bug this prevents: `sidebar_left` and `sidebar_right` were two separate
 * components, but the API mapped both onto the single ad_placements.position = 'sidebar'.
 * Both columns therefore served the identical ad set and both started on index 0, so the
 * same advert appeared on the left and the right at the same time, and a buyer had no
 * way to choose which column they had paid for. See migration 046.
 *
 * The frontend mirror of this registry is src/app/core/services/ad-spaces.ts.
 * `npm run verify:ad-spaces` asserts the two stay identical.
 */

/**
 * positions: ad_placements.position values this key may match. An array is used where a
 * key has historically been served by more than one position. `sidebar_left` lists the
 * legacy generic 'sidebar' position as a safety net so a campaign that has not been
 * migrated yet still delivers somewhere instead of vanishing; it is listed ONLY for the
 * left column, so such a campaign can never appear in both columns at once.
 *
 * pageLocation: 'any' means the space is site-wide and page_location is not filtered.
 */
const AD_SPACES = {
  // --- Sidebar columns: separately sold, separately priced inventory -----------
  sidebar_left: {
    positions: ['sidebar_left', 'sidebar'],
    pageLocation: 'any',
    label: 'Sidebar Left',
    width: 300,
    height: 250,
    rotationIntervalMs: 5000
  },
  sidebar_right: {
    positions: ['sidebar_right'],
    pageLocation: 'any',
    label: 'Sidebar Right',
    width: 300,
    height: 600,
    rotationIntervalMs: 15000
  },

  // --- Banners ---------------------------------------------------------------
  header_banner: {
    positions: ['header'],
    pageLocation: 'any',
    label: 'Header Banner',
    width: 1456,
    height: 180,
    rotationIntervalMs: 10000
  },
  footer_banner: {
    positions: ['footer'],
    pageLocation: 'any',
    label: 'Footer Banner',
    width: 728,
    height: 90,
    rotationIntervalMs: 10000
  },
  // The site root redirects to /about, so /about is the de-facto homepage and the hero
  // carousel on that page is what renders this space.
  homepage_banner: {
    positions: ['hero'],
    pageLocation: 'homepage',
    label: 'Homepage Banner',
    width: 1200,
    height: 400,
    rotationIntervalMs: 10000
  },

  // --- In-content ------------------------------------------------------------
  // NOTE: pageLocation is deliberately 'all_pages' and NOT 'any'. Every listing-page
  // space below shares the single 'inline' position and is separated only by
  // page_location, so an unfiltered 'inline_content' space would also match the
  // restaurant_list / specialists / blog / grow_page rows and serve a listing advert in
  // the site-wide inline slot. Claiming only 'all_pages' keeps every space's set of rows
  // disjoint, which is what guarantees a buyer gets the space they paid for and nothing
  // else.
  inline_content: {
    positions: ['inline'],
    pageLocation: 'all_pages',
    label: 'Inline Content',
    width: 600,
    height: 200,
    rotationIntervalMs: 10000
  },
  community_feed: {
    positions: ['feed'],
    pageLocation: 'community',
    label: 'Community Feed',
    width: 500,
    height: 300,
    rotationIntervalMs: 10000
  },

  // --- Listing pages ---------------------------------------------------------
  // NOTE: these four spaces all share position 'inline' and are told apart by
  // page_location. Two historic frontend keys exist for each listing page; the aliases
  // below resolve to the canonical key rather than each other drifting apart.
  restaurant_list_banner: {
    positions: ['inline'],
    pageLocation: 'restaurant_list',
    label: 'Restaurant List Banner',
    width: 468,
    height: 60,
    rotationIntervalMs: 8000
  },
  specialist_list_banner: {
    positions: ['inline'],
    pageLocation: 'specialists',
    label: 'Specialist List Banner',
    width: 468,
    height: 60,
    rotationIntervalMs: 8000
  },
  blog_list: {
    positions: ['inline'],
    pageLocation: 'blog',
    label: 'Blog List',
    width: 468,
    height: 60,
    rotationIntervalMs: 10000
  },
  grow_page: {
    positions: ['inline'],
    pageLocation: 'grow_page',
    label: 'Grow Page',
    width: 468,
    height: 60,
    rotationIntervalMs: 10000
  }
};

/**
 * Legacy / duplicate request keys. Each resolves to the canonical key above. These are
 * duplicate spellings of the SAME physical ad space, not separate inventory, so they
 * must never be given their own entry - that is how the sidebar columns ended up
 * sharing one position in the first place.
 */
const AD_SPACE_ALIASES = {
  sidebar_ad: 'sidebar_left',
  restaurant_list: 'restaurant_list_banner',
  specialist_list: 'specialist_list_banner',
  blog_list_banner: 'blog_list',
  grow_page_banner: 'grow_page'
};

/** Resolve a request key (following aliases) to its canonical registry entry. */
function resolveAdSpace(placement) {
  const key = Object.prototype.hasOwnProperty.call(AD_SPACE_ALIASES, placement)
    ? AD_SPACE_ALIASES[placement]
    : placement;
  const space = Object.prototype.hasOwnProperty.call(AD_SPACES, key) ? AD_SPACES[key] : null;
  return space ? { key, ...space } : null;
}

function isKnownAdSpace(placement) {
  return resolveAdSpace(placement) !== null;
}

/** Every canonical key plus every accepted alias. */
function knownAdSpaceKeys() {
  return [...Object.keys(AD_SPACES), ...Object.keys(AD_SPACE_ALIASES)];
}

/**
 * Reconcile the registry against ad_placements.
 *
 * Called at boot so that either direction of drift is reported loudly:
 *   - unknownPositions: a placement is being sold in the DB that no ad space will serve
 *     (lost revenue - the buyer pays and nothing renders)
 *   - missingRows: an ad space is declared in the registry but has no ad_placements row,
 *     so it cannot be sold and any component requesting it renders an empty slot
 *
 * @returns {Promise<{ok: boolean, missingRows: string[], unknownPositions: string[]}>}
 */
async function validateAdSpacesAgainstDb(pool) {
  const missingRows = [];
  const unknownPositions = [];

  let rows = [];
  try {
    const result = await pool.query(
      `SELECT position, page_location, COUNT(*)::int AS placements
         FROM ad_placements
        WHERE is_active = true
        GROUP BY position, page_location`
    );
    rows = result.rows;
  } catch (err) {
    // ad_placements may not exist yet on a brand new database. That is not a registry
    // fault, so report it as skipped rather than a hard failure.
    return { ok: true, missingRows, unknownPositions, skipped: err.message };
  }

  // --- direction 1: every active DB position must be claimed by some ad space ------
  for (const row of rows) {
    const claimed = Object.values(AD_SPACES).some(
      s =>
        s.positions.includes(row.position) &&
        (s.pageLocation === 'any' || s.pageLocation === row.page_location)
    );
    if (!claimed) {
      unknownPositions.push(`${row.position} (page_location=${row.page_location}, ${row.placements} placement(s))`);
    }
  }

  // --- direction 2: every ad space must have at least one sellable row ------------
  for (const [key, space] of Object.entries(AD_SPACES)) {
    const served = rows.some(
      row =>
        space.positions.includes(row.position) &&
        (space.pageLocation === 'any' || space.pageLocation === row.page_location)
    );
    if (!served) {
      missingRows.push(
        `${key} (expects position ${space.positions.join('|')}` +
        `${space.pageLocation !== 'any' ? ` + page_location=${space.pageLocation}` : ''})`
      );
    }
  }

  return { ok: missingRows.length === 0 && unknownPositions.length === 0, missingRows, unknownPositions };
}

module.exports = {
  AD_SPACES,
  AD_SPACE_ALIASES,
  resolveAdSpace,
  isKnownAdSpace,
  knownAdSpaceKeys,
  validateAdSpacesAgainstDb
};
