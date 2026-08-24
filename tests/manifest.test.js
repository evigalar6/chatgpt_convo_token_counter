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
    "content.js"
  ]);

  for (const file of manifest.content_scripts[0].js) {
    assert.equal(fs.existsSync(path.join(root, file)), true, `Missing ${file}`);
  }
});
