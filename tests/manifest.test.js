const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const packageLock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));

test("manifest and package versions match", () => {
  assert.equal(manifest.version, packageJson.version);
  assert.equal(packageLock.version, packageJson.version);
  assert.equal(packageLock.packages[""].version, packageJson.version);
});

test("all content script files exist in load order", () => {
  assert.deepEqual(manifest.content_scripts[0].js, [
    "conversation-pages.js",
    "refresh-policy.js",
    "refresh-controller.js",
    "token-counting.js",
    "dashboard.js",
    "content.js"
  ]);

  for (const file of manifest.content_scripts[0].js) {
    assert.equal(fs.existsSync(path.join(root, file)), true, `Missing ${file}`);
  }
  assert.equal(manifest.background.type, "module");
  assert.equal(fs.existsSync(path.join(root, manifest.background.service_worker)), true);
});

test("the counter never uses the virtualized DOM as a conversation fallback", () => {
  const contentSource = fs.readFileSync(path.join(root, "content.js"), "utf8");
  assert.equal(contentSource.includes('source: "dom"'), false);
  assert.equal(contentSource.includes("data-message-author-role"), false);
});

test("the initial backend request uses the same large batch as pagination", () => {
  const contentSource = fs.readFileSync(path.join(root, "content.js"), "utf8");
  assert.match(contentSource, /const BACKEND_PAGE_TURNS = 1000;/);
  assert.match(contentSource, /const BACKEND_FALLBACK_PAGE_TURNS = 100;/);
  assert.match(contentSource, /num_turns: String\(pageTurns\)/);
  assert.match(contentSource, /BACKEND_PAGE_SIZE_REJECTION_STATUSES\.has\(error\?\.status\)/);
  assert.match(contentSource, /return fetchConversationBatch\(pagingTargetPath/);
});
