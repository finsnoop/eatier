/**
 * Canonical ad-space registry.
 *
 * This is the single source of truth that ties the three things which previously
 * drifted apart:
 *
 *   1. what a buyer can select when creating a campaign (ad_placements rows)
 *   2. what the serving API resolves a request to (ad_placements.position)
 *   3. what the page actually renders (an ad component's `placement` input)
 *
 * The bug this exists to prevent: `sidebar_left` and `sidebar_right` were two
 * separate components, but the API collapsed both onto the single
 * `ad_placements.position = 'sidebar'`. Both columns therefore returned the
 * identical ad set and both started on index 0, so the same ad appeared on the
 * left and the right at the same time - and a buyer had no way to choose which
 * column they had paid for.
 *
 * Every space declared here must have:
 *   - a matching ad_placements row (see backend/scripts/migrations/)
 *   - a component that renders it with this exact `placement` key
 *
 * Run `node scripts/verify-ad-spaces.mjs` to check the three stay in sync.
 */

export type AdSpaceColor = 'blue' | 'premium';

export interface AdSpaceDefinition {
  /** The `placement` key an ad component passes to the serving API. */
  key: string;
  /** ad_placements.position this key resolves to. */
  position: string;
  /**
   * Additional legacy positions this space also matches, for campaigns that have not
   * been migrated yet. Never add a position here that another space claims - that is
   * how the two sidebar columns ended up serving identical ads.
   */
  legacyPositions?: string[];
  /** ad_placements.page_location, or 'any' when the space is site-wide. */
  pageLocation: 'any' | string;
  /** Buyer-facing label. */
  label: string;
  /** Buyer-facing description shown in the campaign form. */
  description: string;
  /**
   * Buyer-facing statement of WHERE this space appears, shown on the public /grow page.
   * Deliberately plain language: ad_placements.page_location holds internal values like
   * 'all_pages' and 'specialists', which mean nothing to an advertiser and were being
   * printed verbatim ("300x250px all_pages") on the very page that sells the inventory.
   */
  appearsOn: string;
  /** Sold creative size (ad_placements.width x height). */
  width: number;
  height: number;
  /** Milliseconds each ad stays on screen (ad_placements.rotation_interval_ms). */
  rotationIntervalMs: number;
  /** Visual treatment, so the two sidebar columns stay visibly distinct. */
  color: AdSpaceColor;
  /** The component selector that renders this space. */
  renderer: string;
}

export const AD_SPACES: AdSpaceDefinition[] = [
  {
    key: 'sidebar_left',
    position: 'sidebar_left',
    // Legacy generic 'sidebar' rows are matched here so a campaign sold before the
    // left/right split still delivers instead of disappearing. Deliberately NOT on
    // sidebar_right, so such a campaign can never render in both columns at once.
    legacyPositions: ['sidebar'],
    pageLocation: 'any',
    label: 'Sidebar Left',
    description:
      'Left sidebar column (300x250). Standard unit, rotates every 5 seconds. Best for repeat local awareness.',
    appearsOn: 'Left column on supported desktop pages',
    width: 300,
    height: 250,
    rotationIntervalMs: 5000,
    color: 'blue',
    renderer: 'app-left-sidebar-ad'
  },

  {
    key: 'sidebar_right',
    position: 'sidebar_right',
    pageLocation: 'any',
    label: 'Sidebar Right',
    description:
      'Right sidebar column (300x600). Premium tall unit, rotates every 15 seconds so visitors have time to read it. Highest sidebar visibility.',
    appearsOn: 'Right column on supported desktop pages',
    width: 300,
    height: 600,
    rotationIntervalMs: 15000,
    color: 'premium',
    renderer: 'app-right-sidebar-ad'
  },

  {
    key: 'header_banner',
    position: 'header',
    pageLocation: 'any',
    label: 'Header Banner',
    description: 'Full width below the main navigation. Use 1456 x 180 px artwork. It scales proportionally with the page.',
    appearsOn: 'Above content on pages with site navigation',
    width: 1456,
    height: 180,
    rotationIntervalMs: 10000,
    color: 'blue',
    renderer: 'app-header-ad'
  },

  {
    key: 'footer_banner',
    position: 'footer',
    pageLocation: 'any',
    label: 'Footer Banner',
    description: 'Displayed after the main content.',
    appearsOn: 'Above the footer on pages with site navigation',
    width: 728,
    height: 90,
    rotationIntervalMs: 10000,
    color: 'premium',
    renderer: 'app-footer-ad'
  },

  {
    key: 'homepage_banner',
    position: 'hero',
    pageLocation: 'homepage',
    label: 'Homepage Banner',
    description: 'Large hero banner on the homepage (1200x400).',
    appearsOn: 'Homepage only, in the large hero',
    width: 1200,
    height: 400,
    rotationIntervalMs: 10000,
    color: 'premium',
    renderer: 'app-about'
  },

  {
    key: 'inline_content',
    position: 'inline',
    // 'all_pages', NOT 'any': every listing space below shares the 'inline' position
    // and is separated only by page_location, so an unfiltered space here would also
    // match the listing rows and serve a listing advert in the site-wide inline slot.
    pageLocation: 'all_pages',
    label: 'Inline Content',
    description: 'In-content unit that appears in the flow of a page (600x200).',
    appearsOn: 'Inside the About page',
    width: 600,
    height: 200,
    rotationIntervalMs: 10000,
    color: 'blue',
    renderer: 'app-inline-ad'
  },

  {
    key: 'community_feed',
    position: 'feed',
    pageLocation: 'community',
    label: 'Community Feed',
    description: 'Native unit inside the community feed (500x300).',
    appearsOn: 'Inside the community feed',
    width: 500,
    height: 300,
    rotationIntervalMs: 10000,
    color: 'blue',
    renderer: 'app-inline-ad'
  },

  {
    key: 'restaurant_list_banner',
    position: 'inline',
    pageLocation: 'restaurant_list',
    label: 'Restaurant List Banner',
    description: 'Banner shown across the restaurant listing pages (468x60).',
    appearsOn: 'Restaurant listing pages',
    width: 468,
    height: 60,
    rotationIntervalMs: 8000,
    color: 'blue',
    renderer: 'app-banner-ad'
  },

  {
    key: 'specialist_list_banner',
    position: 'inline',
    pageLocation: 'specialists',
    label: 'Specialist List Banner',
    description: 'Banner shown across the specialist listing pages (468x60).',
    appearsOn: 'Specialist listing pages',
    width: 468,
    height: 60,
    rotationIntervalMs: 8000,
    color: 'blue',
    renderer: 'app-banner-ad'
  },

  {
    key: 'blog_list',
    position: 'inline',
    pageLocation: 'blog',
    label: 'Blog List',
    description: 'Banner in the blog listing (468x60).',
    appearsOn: 'Blog listing pages',
    width: 468,
    height: 60,
    rotationIntervalMs: 10000,
    color: 'blue',
    renderer: 'app-inline-ad'
  },

  {
    key: 'grow_page',
    position: 'inline',
    pageLocation: 'grow_page',
    label: 'Grow Page',
    description: 'Banner on the business "Grow" page (468x60).',
    appearsOn: "The business 'Grow' page",
    width: 468,
    height: 60,
    rotationIntervalMs: 10000,
    color: 'premium',
    renderer: 'app-inline-ad'
  }
];

/**
 * Legacy / duplicate request keys. Each is a second spelling of a canonical space above,
 * NOT separate inventory, so they must never get their own entry - two entries for one
 * physical space is exactly how the sidebar columns ended up sharing a position and
 * serving identical ads. The server-side registry (backend/services/adSpaceRegistry.js)
 * applies the identical alias map.
 */
export const AD_SPACE_ALIASES: Record<string, string> = {
  sidebar_ad: 'sidebar_left',
  restaurant_list: 'restaurant_list_banner',
  specialist_list: 'specialist_list_banner',
  blog_list_banner: 'blog_list',
  grow_page_banner: 'grow_page'
};

const BY_KEY = new Map(AD_SPACES.map(space => [space.key, space]));

/** Resolve a request key, following aliases, to its canonical space. */
export function getAdSpace(key: string): AdSpaceDefinition | undefined {
  const canonical = AD_SPACE_ALIASES[key] ?? key;
  return BY_KEY.get(canonical);
}

export function isKnownAdSpace(key: string): boolean {
  return getAdSpace(key) !== undefined;
}

/**
 * Resolve an `ad_placements` row to the space it represents.
 *
 * Matching on `position` alone is NOT enough: `inline_content`, `restaurant_list_banner`,
 * `specialist_list_banner`, `blog_list` and `grow_page` all share position 'inline' and
 * are told apart only by `page_location`. That is precisely how the two sidebar columns
 * came to serve identical ads, so position-only matching is not safe here either - it
 * would collapse all five inline spaces onto whichever was declared first.
 *
 * Order of resolution:
 *   1. exact (position, page_location) pair - the same pair the serving API filters on
 *   2. a site-wide space ('any') claiming that position, which is how the sidebar
 *      columns and the header/footer banners match: their rows are labelled
 *      'all_pages' while the registry declares them site-wide
 *   3. a position with exactly one candidate space, so an unfamiliar page_location on an
 *      otherwise unambiguous position still resolves
 */
export function getAdSpaceByPlacement(
  position: string | undefined | null,
  pageLocation?: string | undefined | null
): AdSpaceDefinition | undefined {
  if (!position) return undefined;

  const loc = pageLocation ?? '';
  const exact = AD_SPACES.find(s => s.position === position && s.pageLocation === loc);
  if (exact) return exact;

  const siteWide = AD_SPACES.find(s => s.position === position && s.pageLocation === 'any');
  if (siteWide) return siteWide;

  const byPosition = AD_SPACES.filter(s => s.position === position);
  return byPosition.length === 1 ? byPosition[0] : undefined;
}

/** Every canonical key plus every accepted alias. */
export function knownAdSpaceKeys(): string[] {
  return [...BY_KEY.keys(), ...Object.keys(AD_SPACE_ALIASES)];
}

/**
 * The position the serving API should filter on for a given placement key.
 * Unknown keys are passed through unchanged so the API can reject them with a clear
 * 400 rather than silently serving an advert bought for a different space.
 */
export function resolveAdSpacePosition(key: string): string {
  return getAdSpace(key)?.position ?? key;
}
