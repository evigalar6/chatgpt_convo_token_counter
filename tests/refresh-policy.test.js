const assert = require("node:assert/strict");
const test = require("node:test");

const policy = require("../refresh-policy.js");

test("automatic and manual refreshes have separate minimum intervals", () => {
  const common = {
    lastAttempt: 1_000,
    rateLimitedUntil: 0,
    autoIntervalMs: 60_000,
    manualIntervalMs: 5_000
  };

  assert.equal(policy.getNextAllowedAt({ ...common, force: false }), 61_000);
  assert.equal(policy.getNextAllowedAt({ ...common, force: true }), 6_000);
});

test("rate-limit backoff always takes precedence", () => {
  assert.equal(
    policy.getNextAllowedAt({
      lastAttempt: 1_000,
      rateLimitedUntil: 150_000,
      force: true,
      autoIntervalMs: 60_000,
      manualIntervalMs: 5_000
    }),
    150_000
  );
});

test("recognizes backend failures and HTTP 429 specifically", () => {
  const debug = {
    fallbacks: ["backend-api: 429 Too Many Requests", "page-state: unavailable"]
  };

  assert.equal(policy.hasBackendFailure(debug), true);
  assert.equal(policy.hasRateLimitFailure(debug), true);
  assert.equal(
    policy.hasRateLimitFailure({ fallbacks: ["backend-api: 500 Server Error"] }),
    false
  );
});
