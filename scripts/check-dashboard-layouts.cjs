// Run against the compiled browser output with Playwright Core and Edge. No live API required.
const path = require('node:path');
const root = path.resolve('dist/itiyum/browser');
const { chromium } = require("playwright-core");
const cases = {
    normal_user: ["dashboard/user", "overview profile favorites reviews insights digital-card legacy-access accounts bookings specialist-bookings preferences orders wallet promotions social messages"],
    business_owner: ["dashboard/business", "overview profile orders notifications menu bookings reviews insights ads ads/create digital-card analytics accounts social messages"],
    food_enthusiast: ["dashboard/food-enthusiast", "overview bookings reviews profile orders specialist-bookings favorites social insights accounts legacy-access digital-card"],
    specialist: ["dashboard/specialist", "overview services portfolio availability social accounts insights profile legacy-access digital-card bookings wallet"],
    itiyum_admin: ["admin", "overview users users/1 businesses businesses/1 bookings ads analytics reports social settings blog"]
};
(async () => {
    const browser = await chromium.launch({ channel: "msedge", headless: true });
    try {
        await Promise.all(Object.entries(cases).map(async ([role, [base, links]]) => {
            const p = await browser.newPage({ deviceScaleFactor: 0.57, serviceWorkers: "block", reducedMotion: "reduce" });
            const user = { id: "sample", firstName: "Maya", lastName: "Daniels", email: "sample@example.invalid", role, account_status: "active" };
            await p.addInitScript(user => { localStorage.setItem("itiyum_user", JSON.stringify(user)); localStorage.setItem("itiyum_token", "local-preview-only"); }, user);
            await p.route("**/*", async (r) => {
                const u = new URL(r.request().url()), key = u.pathname;
                if (!["127.0.0.1", "localhost"].includes(u.hostname))
                    return r.abort();
                if (!key.startsWith("/api/")) {
                    const file = path.resolve(root, r.request().isNavigationRequest() ? 'index.html' : key.slice(1));
                    if (!file.startsWith(root + path.sep)) return r.abort();
                    return r.fulfill({ path: file }).catch(() => r.abort());
                }
                const business = { id: "sample", business_name: "The Sunday Table", created_at: "2026-12-15T12:00:00Z", account_status: "active", total_bookings: 32, total_reviews: 18, total_menu_items: 25, average_rating: 4.6 };
                const json = { user, business, subscription: null, bookings: [], reviews: [], menu: [], total: 0, notifications: [], users: [], businesses: [], messages: [], favorites: [], stats: {}, orders: [], photos: [], data: [], hours: [], services: [], tiers: [], placements: [], ads: [], campaigns: [], items: [], results: [], wallet: {}, posts: [], plans: [], pagination: { page: 1, total: 0 }, success: true };
                return r.fulfill({ json, headers: { "Access-Control-Allow-Origin": "http://127.0.0.1", "Access-Control-Allow-Credentials": "true" } });
            });
            p.setDefaultTimeout(3500);
            let n = 0;
            for (const route of [...new Set((links + " messages messages/1 ads ads/create ads/1/edit").split(" "))]) {
                const url = "http://127.0.0.1/" + base + "/" + route;
                const issues = [];
                p.removeAllListeners("pageerror");
                p.on("pageerror", e => issues.push(e.message.slice(0, 65)));
                try {
                    await p.setViewportSize({ width: 1440, height: 980 });
                    await p.goto(url, { waitUntil: "domcontentloaded" });
                    await p.waitForSelector(".workspace-content > router-outlet + *", { timeout: 5000 });
                    await p.waitForTimeout(280);
                    for (const width of [1440, 820, 390]) {
                        if (width !== 1440)
                            await p.setViewportSize({ width, height: 865 });
                        await p.waitForTimeout(100);
                        if (route === "overview" && width === 1440) {
                            await p.click(".resize");
                            await p.waitForSelector(".workspace.compact");
                            await p.click(".resize");
                        }
                        if (route === "overview" && width === 390) {
                            await p.click(".mobile-toggle");
                            await p.waitForSelector(".menu-open .rail");
                            await p.keyboard.press("Escape");
                            await p.waitForSelector(".workspace:not(.menu-open)");
                        }
                        if (route === "accounts" && role === "business_owner") {
                            const sizes = await p.locator(".account-summary .stat-value").evaluateAll(values =>
                                values.map(el => {
                                    const css = getComputedStyle(el);
                                    return { text: el.innerText.trim(), size: parseFloat(css.fontSize),
                                        wraps: el.clientHeight > parseFloat(css.lineHeight) + 1,
                                        overflow: el.scrollWidth > el.clientWidth + 1 };
                                }));
                            if (sizes.length !== 4 || sizes[1].text !== "December 2026" ||
                                sizes.some(v => v.size > 18 || v.size < 16 || v.wraps || v.overflow)) {
                                issues.push([width, sizes]);
                            }
                        }
                        const report = await p.evaluate(() => {
                            const main = document.querySelector(".workspace-content");
                            const x = document.documentElement.scrollWidth - innerWidth;
                            return [x, main.innerText.trim().length, x > 1 ? Array.from(main.querySelectorAll("*")).filter(e => e.getBoundingClientRect().right > innerWidth + 2).slice(0, 3).map(e => e.className?.baseVal || e.className || e.tagName) : []];
                        });
                        if (p.url() !== url)
                            issues.push("redirect to " + p.url());
                        if (report[0] > 1 || !report[1])
                            issues.push([width, ...report]);
                    }
                    n++;
                }
                catch (e) {
                    issues.push(p.url().slice(16) + " " + e.message.slice(0, 55));
                }
                if (issues.length)
                    process.exitCode = 1;
                if (issues.length)
                    console.log(role, route, JSON.stringify(issues).slice(0, 175));
            }
            console.log(role, n);
        }));
    }
    finally {
        await browser.close();
    }
})();
