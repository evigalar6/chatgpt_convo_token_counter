(function (globalScope) {
  function getNextAllowedAt({
    lastAttempt = 0,
    rateLimitedUntil = 0,
    force = false,
    autoIntervalMs,
    manualIntervalMs
  }) {
    const interval = force ? manualIntervalMs : autoIntervalMs;
    return Math.max(rateLimitedUntil, lastAttempt + interval);
  }

  function hasBackendFailure(debug) {
    return Boolean(
      debug?.fallbacks?.some((message) => String(message).startsWith("backend-api:"))
    );
  }

  function hasRateLimitFailure(debug) {
    return Boolean(
      debug?.fallbacks?.some((message) => /backend-api: 429\b/.test(String(message)))
    );
  }

  const api = { getNextAllowedAt, hasBackendFailure, hasRateLimitFailure };
  globalScope.__tokenCounterRefreshPolicy = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
