const { chromium } = require("playwright-core");
const path = require("node:path"), assert = require("node:assert/strict");
(async () => {
    const browser = await chromium.launch({ channel: "msedge" });
    try {
        const p = await browser.newPage({ serviceWorkers: "block" });
        p.setDefaultTimeout(6000);
        const user = { id: "owner", role: "business_owner", firstName: "Sample", lastName: "Owner", email: "owner@example.invalid", account_status: "active" };
        await p.addInitScript(user => { localStorage.setItem("itiyum_user", JSON.stringify(user)); localStorage.setItem("itiyum_token", "local-preview-only"); }, user);
        const overrides = new Map();
        let menuResponse;
        let state = "missing", writes = 0, dependent = 0;
        const root = path.resolve("dist/itiyum/browser");
        await p.route("**/*", async (r) => {
            const u = new URL(r.request().url());
            if (!["localhost", "127.0.0.1"].includes(u.hostname))
                return r.abort();
            if (!u.pathname.startsWith("/api/")) {
                const f = path.resolve(root, r.request().isNavigationRequest() ? "index.html" : u.pathname.slice(1));
                if (!f.startsWith(root + path.sep))
                    return r.abort();
                return r.fulfill({ path: f }).catch(() => r.abort());
            }
            const override = overrides.get(r.request().method() + ' ' + u.pathname);
            if (override) return r.fulfill({ ...override, headers: { 'Access-Control-Allow-Origin': 'http://127.0.0.1', 'Access-Control-Allow-Credentials': 'true' } });
            if (menuResponse && u.pathname.endsWith("/business-owner/menu")) {
                return r.fulfill({ ...menuResponse, headers: { "Access-Control-Allow-Origin": "http://127.0.0.1", "Access-Control-Allow-Credentials": "true" } });
            }
            let json = { user, bookings: [], reviews: [], notifications: [], pagination: { total: 0 }, total: 0 };
            if (u.pathname.endsWith("/my-business")) {
                if (r.request().method() === "POST") {
                    writes++;
                    state = "linked";
                    json = { id: "sample" };
                }
                else {
                    assert.equal(u.searchParams.get("overview"), "1");
                    json = state === "linked" ? { business: { business_name: "Sunday Table" } } :
                        { business: null, ownerAccount: { suggestedName: "Sunday Table", phone: "0123456789", needsReview: state === "review" } };
                }
            }
            else if (/business-owner\/(reviews|bookings)/.test(u.pathname))
                dependent++;
            return r.fulfill({ json, headers: { "Access-Control-Allow-Origin": "http://127.0.0.1", "Access-Control-Allow-Credentials": "true" } });
        });
        const url = "http://127.0.0.1/dashboard/business/overview";
        await p.goto(url);
        await p.waitForSelector(".details-toggle");
        for (const width of [390, 820, 1440]) {
            await p.setViewportSize({ width, height: 850 });
            assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        }
        assert.equal(await p.locator(".business-setup form").count(), 0);
        await p.click(".details-toggle");
        assert.equal(await p.inputValue("input[name=name]"), "Sunday Table");
        assert.equal(await p.inputValue("input[name=phone]"), "0123456789");
        assert.equal(writes + dependent, 0);
        await p.fill("input[name=country]", "South Africa");
        await p.click(".business-setup button[type=submit]");
        await p.getByText("Sunday Table", { exact: true }).waitFor();
        assert.equal(writes, 1);
        state = "review";
        await p.reload();
        await p.getByText("Ownership review required", { exact: true }).waitFor();
        assert.equal(await p.locator(".details-toggle").count(), 0);
        state = "linked";
        await p.click(".business-setup button");
        await p.getByText("Sunday Table", { exact: true }).waitFor();
        assert.equal(writes, 1);
        const menuUrl = url.replace("overview", "menu");
        await p.setViewportSize({ width: 390, height: 850 });
        for (const [status, json, heading] of [
            [404, { error: "Business not found" }, "No restaurant profile found"],
            [403, {}, "Menu access is restricted"],
            [200, {}, "Your menu is temporarily unavailable"],
            [500, {}, "Your menu is temporarily unavailable"]
        ]) {
            menuResponse = { status, json };
            await p.goto(menuUrl);
            await p.getByRole("heading", { name: heading }).waitFor();
            assert.equal(await p.locator(".menu-management-container .btn-primary").getByText(/add/i).count(), 0);
            if (status === 404) {
                await p.getByText("Open business overview").click();
                await p.waitForURL(url);
            }
        }
        menuResponse = { status: 200, json: { menu: [] } };
        await p.getByText("Reload menu").click();
        await p.getByText("Your menu is empty").waitFor();
        await p.getByRole("button", { name: "Add your first menu item" }).click();
        await p.locator(".modal-title").waitFor();
        const missing = { status: 404, json: { code: 'BUSINESS_PROFILE_MISSING' } };
        for (const page of ['bookings', 'reviews']) {
            const key = 'GET /api/business-owner/' + page;
            overrides.set(key, missing);
            await p.goto(url.replace('overview', page));
            await p.getByText('Open business overview').waitFor();
            assert.equal(await p.getByText('No ' + page + ' yet').count(), 0);
            overrides.set(key, { status: 503, json: { error: 'PRIVATE_DIAGNOSTIC' } });
            await p.reload();
            await p.getByText('Try again', { exact: true }).waitFor();
            assert.equal(await p.getByText('PRIVATE_DIAGNOSTIC').count(), 0);
            overrides.set(key, { json: { [page]: [], total: 0, pagination: { hasMore: false } } });
            await p.getByText('Try again', { exact: true }).click();
            await p.getByText('No ' + page + ' yet').waitFor();
        }
        overrides.set('GET /api/business-owner/my-business', missing);
        for (const page of ['profile','digital-card','analytics','insights','accounts']) {
            await p.goto(url.replace('overview', page));
            await p.locator('app-request-issue a').waitFor();
        }
        overrides.clear();
        const inbox = 'GET /api/notifications';
        const note = { id: '123', title: 'Reservation update', read: false, timestamp: new Date().toISOString() };
        overrides.set(inbox, { status: 500, json: {} });
        await p.goto(url.replace('overview', 'notifications'));
        await p.locator('app-request-issue button').waitFor();
        overrides.set(inbox, { json: [note] });
        await p.locator('app-request-issue button').click();
        await p.getByText(note.title).waitFor();
        const read = 'PATCH /api/notifications/123/read';
        overrides.set(read, { status: 500, json: {} });
        const readResult = p.waitForResponse(r => r.url().endsWith('/123/read') && r.status() === 500);
        await p.getByTitle('Mark as read').click();
        await readResult;
        await p.locator('.notification-card.unread').waitFor();
        overrides.set(read, { json: { success: true } });
        await p.getByTitle('Mark as read').click();
        await p.locator('.notification-card:not(.unread)').waitFor();
        overrides.set(inbox, { json: { notifications: [note] } });
        await p.reload();
        await p.getByText(note.title).waitFor();
        console.log('Owner dashboard, menu, booking, review, profile and notification checks passed');
    }
    finally {
        await browser.close();
    }
})();
