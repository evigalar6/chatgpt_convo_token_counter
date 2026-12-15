const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");

const root = path.resolve(__dirname, "..");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "token-counter-smoke-"));

function conversation(id, count = 2, text) {
  const mapping = { root: { id: "root", parent: null, message: null } };
  for (let index = 0; index < count; index += 1) {
    const nodeId = `m${index}`;
    mapping[nodeId] = {
      id: nodeId,
      parent: index === 0 ? "root" : `m${index - 1}`,
      message: {
        id: nodeId,
        author: { role: index % 2 ? "assistant" : "user" },
        create_time: index + 1,
        content: { content_type: "text", parts: [text ? `${index}: ${text}` : (index % 2 ? "hello world" : "hello")] }
      }
    };
  }
  mapping.discarded = {
    id: "discarded", parent: "m0",
    message: { id: "discarded", author: { role: "assistant" }, content: { parts: ["discarded alternative"] } }
  };
  return { conversation_id: id, current_node: `m${count - 1}`, mapping };
}

(async () => {
  const browser = await chromium.launchPersistentContext(profile, {
    headless: true,
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`]
  });
  const requests = [];
  const errors = [];
  let releaseSlow;
  const slow = new Promise((resolve) => { releaseSlow = resolve; });
  await browser.route("https://chatgpt.com/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/session") {
      await route.fulfill({ json: { accessToken: "fixture-token", account: { id: "fixture-account" } } });
      return;
    }
    const match = url.pathname.match(/^\/backend-api\/conversation\/([^/]+)$/);
    if (match) {
      const id = match[1];
      requests.push({ id, turns: url.searchParams.get("num_turns") });
      if (id === "slow") await slow;
      const status = id === "unavailable" ? 503 : id === "limited" ? 429 : id === "reject" && url.searchParams.get("num_turns") === "1000" ? 400 : 200;
      try {
        await route.fulfill({ status, json: status === 200
          ? conversation(id, id === "B" ? 6 : id === "large" ? 1000 : 2, id === "large" ? "hello world ".repeat(256) : null)
          : { error: "fixture failure" } });
      } catch (error) {
        if (id !== "slow") throw error;
      }
      return;
    }
    if (url.pathname.startsWith("/backend-api/")) {
      assert.fail(`Unexpected paging request for a complete mapping: ${url.pathname}`);
    }
    await route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><title>Token Counter Fixture</title></head><body><main>Fixture</main><script type="application/json">${JSON.stringify({ conversation_id: "stale-chat", messages: [{ author: { role: "user" }, content: "wrong chat" }] })}</script></body></html>` });
  });

  try {
    const worker = browser.serviceWorkers()[0] || await browser.waitForEvent("serviceworker", { timeout: 15_000 });
    assert.match(worker.url(), /background\.mjs$/);
    const page = await browser.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("https://chatgpt.com/g/g-p-fixture/c/A");
    const ready = async (messages) => {
      try {
        await page.waitForFunction((count) =>
          document.querySelector("[data-tc-mode]")?.textContent === "backend-api · o200k_base" &&
          Number(document.querySelector("[data-tc-messages]")?.textContent.replace(/[^\d]/g, "")) === count, messages);
      } catch (error) {
        console.error("Badge at failure:", await page.locator("#tc-badge").textContent(), "Requests:", requests, "Errors:", errors);
        throw error;
      }
    };
    const navigate = (id) => page.evaluate((next) => history.pushState({}, "", next ? `/g/g-p-fixture/c/${next}` : "/"), id);

    await ready(2);
    assert.equal(await page.locator("[data-tc-total]").textContent(), "12");
    assert.deepEqual(requests, [{ id: "A", turns: "1000" }]);
    console.log("PASS: real background worker and initial branch count");

    await page.getByRole("button", { name: "Collapse token counter" }).click();
    assert.equal(await page.isVisible("#tc-details"), false);
    assert.equal(await page.locator("[data-tc-total]").textContent(), "12");
    await page.getByRole("button", { name: "Expand token counter" }).click();
    assert.ok(await page.isVisible("#tc-details"));

    // No DOM mutation: navigation occurs in the page's world, separate from the content script.
    await navigate("B");
    await ready(6);
    await navigate(null);
    await page.waitForFunction(() => document.querySelector("[data-tc-mode]")?.textContent === "open a saved conversation");
    assert.equal(await page.locator("[data-tc-total]").textContent(), "0");
    console.log("PASS: URL-only SPA navigation and new-chat reset");

    await navigate("slow");
    await page.waitForFunction(() => document.querySelector("[data-tc-mode]")?.textContent === "loading conversation");
    assert.equal(await page.locator("[data-tc-total]").textContent(), "0");
    await navigate("C");
    await ready(2);
    releaseSlow();
    await page.waitForFunction(() => document.querySelector("[data-tc-messages]")?.textContent === "2 messages");
    assert.equal(await page.locator("[data-tc-total]").textContent(), "12");
    console.log("PASS: cancelled load cannot replace the next chat");

    await navigate("unavailable");
    await page.waitForFunction(() => document.querySelector("[data-tc-mode]")?.textContent.includes("unavailable"));
    assert.equal(await page.locator("[data-tc-total]").textContent(), "0");
    assert.match(await page.locator("#tc-badge").getAttribute("title"), /Page state had no user\/assistant turns/);

    await navigate("reject");
    await ready(2);
    assert.deepEqual(requests.filter(({ id }) => id === "reject").map(({ turns }) => turns), ["1000", "100"]);
    console.log("PASS: matching page-state only and 1000-to-100 fallback");

    await navigate("large");
    await page.waitForFunction(() => document.querySelector("[data-tc-mode]")?.textContent.startsWith("counting messages"));
    const frameDelay = await page.evaluate(() => new Promise((resolve) => {
      const start = performance.now();
      requestAnimationFrame(() => resolve(performance.now() - start));
    }));
    assert.ok(frameDelay < 1_000, `Counting blocked the page for ${frameDelay}ms`);
    await ready(1000);
    if (process.env.BROWSER_SMOKE_SCREENSHOT) await page.screenshot({ path: process.env.BROWSER_SMOKE_SCREENSHOT });

    await navigate("limited");
    await page.waitForFunction(() => document.querySelector("[data-tc-mode]")?.textContent.includes("unavailable"));
    assert.deepEqual(requests.filter(({ id }) => id === "limited").map(({ turns }) => turns), ["1000"]);
    assert.equal(errors.length, 0, errors.join("\n"));
    console.log(JSON.stringify({ passed: true, extensionWorker: worker.url(), requests, countingFrameDelayMs: Math.round(frameDelay) }, null, 2));
  } finally {
    releaseSlow();
    await browser.close();
    // Only remove this test's generated profile, never a real Chrome profile.
    if (path.dirname(profile) === path.resolve(os.tmpdir()) && path.basename(profile).startsWith("token-counter-smoke-")) {
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
