const { chromium } = require("playwright-core");
const path = require("node:path"), assert = require("node:assert/strict");
(async () => {
    const browser = await chromium.launch({ channel: "msedge" });
    try {
        const p = await browser.newPage({ serviceWorkers: "block" });
        p.setDefaultTimeout(6000);
        const user = { id: "owner", role: "business_owner", firstName: "Sample", lastName: "Owner", email: "owner@example.invalid", account_status: "active" };
        await p.addInitScript(user => { localStorage.setItem("itiyum_user", JSON.stringify(user)); localStorage.setItem("itiyum_token", "local-preview-only"); }, user);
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
        console.log("Owner dashboard and menu checks passed");
    }
    finally {
        await browser.close();
    }
})();
