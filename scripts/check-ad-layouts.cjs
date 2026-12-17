// Run with playwright-core and Edge against the local frontend. No billing requests leave the browser.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

const sizes = {
  sidebar_left: [300, 250], sidebar_right: [300, 600],
  header_banner: [1456, 180], footer_banner: [728, 90],
  homepage_banner: [1200, 400], inline_content: [600, 200], community_feed: [500, 300],
  restaurant_list_banner: [468, 60], specialist_list_banner: [468, 60],
  blog_list: [468, 60], grow_page: [468, 60]
};

async function verify(browser) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(30000);
  const origin = new URL('/', process.env.ITIYUM_BASE_URL || 'http://127.0.0.1:4200').href;
  let empty = false;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) return route.abort();
    const key = url.pathname.split('/ads-public/placements/')[1];
    if (key) {
      const ad = { id: key, title: key, description: 'Local sizing check', cta_url: origin };
      return route.fulfill({ json: { ads: empty ? [] : [ad] } });
    }
    if (url.pathname.includes('/ads-public/')) return route.fulfill({ json: { success: true } });
    return route.continue();
  });

  for (const width of [390, 820, 1440, 2100]) {
    await page.setViewportSize({ width, height: 950 });
    const live = new Set();
    const samples = new Set();
    for (const path of ['grow', 'about', 'restaurants', 'specialists', 'blog', 'community']) {
      await page.goto(origin + path, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForSelector('app-inline-ad app-creative, app-banner-ad app-creative');
      if (path === 'about') {
        await page.getByLabel('Next slide').click();
        await page.waitForSelector('[data-placement="homepage_banner"]');
      }
      if (path === 'grow') {
        await page.locator('.placement-row details').evaluateAll(rows => rows.forEach(row => row.open = true));
      }
      const frames = await page.locator('article[data-placement]:visible').evaluateAll(elements =>
        elements.map(el => {
          const rect = el.getBoundingClientRect();
          return { key: el.dataset.placement, preview: !!el.closest('details'), left: rect.left, w: rect.width, h: rect.height };
        })
      );
      assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth), path + ' overflow');
      for (const { key, preview, w, h, left } of frames) {
        const [x, y] = sizes[key];
        const header = key === 'header_banner';
        if (header && !preview) assert.deepEqual([left, w], [0, width], 'Full-width header');
        assert.ok(w > 0 && (header || w <= x) && Math.abs(h - w * y / x) < 0.05, key + ' ratio at ' + width);
        if (!header && width === 2100) assert.deepEqual([w, h], [x, y], key + ' full size');
        (preview ? samples : live).add(key);
      }
    }
    assert.deepEqual(samples, new Set(Object.keys(sizes)));
    assert.deepEqual(live, new Set(Object.keys(sizes).filter(key => width > 1200 || !key.startsWith('sidebar_'))));
    console.log(width, 'passed');
  }

  empty = true;
  await page.goto(origin + 'grow', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('app-header-ad .empty-state', { state: 'attached' });
  assert.equal(await page.locator('article[data-placement]:visible').count(), 0);
  // Check the DOM during rapid transitions, before exit animations could finish.
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 930 });
    for (const route of ['about', 'grow', 'community', 'blog']) {
      await page.goto(origin + route, { waitUntil: 'domcontentloaded', timeout: 60000 });
      const hero = page.locator(route === 'about' ? '.hero' : '.page-intro');
      await hero.locator('.rotation, .carousel-playback').click();
      for (const delay of [110, 130, 350]) {
        await hero.locator('[aria-label="Next slide"], .intro-arrow.right').click();
        await page.waitForTimeout(delay);
        assert.equal(await hero.locator('h1').count(), 1, route + ' duplicate heading');
        assert.equal(await hero.locator('.kicker, .intro-label').count(), 1, route + ' duplicate label');
      }
    }
  }
}

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try { await verify(browser); } finally { await browser.close(); }
})();
