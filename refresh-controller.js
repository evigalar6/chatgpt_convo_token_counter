(function (globalScope) {
  function createRefreshController({
    getConversationId,
    loadStats,
    onStats,
    createEmptyStats,
    policy = globalScope.__tokenCounterRefreshPolicy,
    autoIntervalMs = 60_000,
    manualIntervalMs = 5_000,
    backoffMs = 120_000,
    loadTimeoutMs = 60_000,
    debounceMs = 3_000,
    now = () => Date.now(),
    setTimer = (callback, delay) => globalScope.setTimeout(callback, delay),
    clearTimer = (timer) => globalScope.clearTimeout(timer)
  }) {
    const cache = new Map();
    const lastAttempt = new Map();
    let conversationId;
    let stats = createEmptyStats();
    let activeLoad = null;
    let timer = null;
    let timerDue = Infinity;
    let timerForce = false;
    let rateLimitedUntil = 0;
    let disposed = false;

    function publish(nextStats) {
      stats = { ...nextStats, conversationId };
      onStats(stats);
      return stats;
    }

    function clearScheduled() {
      if (timer !== null) clearTimer(timer);
      timer = null;
      timerDue = Infinity;
      timerForce = false;
    }

    function syncNavigation() {
      const nextId = getConversationId();
      if (nextId === conversationId) return false;

      conversationId = nextId;
      clearScheduled();
      if (activeLoad) {
        activeLoad.abortController.abort(new Error("Conversation changed"));
        activeLoad = null;
      }
      const cached = cache.get(conversationId);
      publish(cached ? {
        ...cached,
        source: "backend-cache",
        mode: "cached backend · waiting to refresh",
        debug: { ...cached.debug, source: "backend-cache" }
      } : {
        ...createEmptyStats(),
        source: conversationId ? "loading" : "no-conversation",
        mode: conversationId ? "loading conversation" : "open a saved conversation"
      });
      return true;
    }

    function schedule({ force = false, delay = debounceMs } = {}) {
      if (disposed) return;
      const changed = syncNavigation();
      if (!conversationId) return;
      const safeDelay = Math.max(0, Math.min(changed ? 0 : delay, 2_147_483_647));
      const due = now() + safeDelay;
      timerForce ||= force;
      if (timer !== null && timerDue <= due) return;
      if (timer !== null) clearTimer(timer);
      timerDue = due;
      timer = setTimer(() => {
        const forceUpdate = timerForce;
        timer = null;
        timerDue = Infinity;
        timerForce = false;
        void refresh({ force: forceUpdate });
      }, safeDelay);
    }

    function checkNavigation() {
      if (!disposed && syncNavigation() && conversationId) {
        schedule({ delay: 0 });
      }
    }

    async function refresh({ force = false } = {}) {
      if (disposed) return stats;
      syncNavigation();
      if (!conversationId) return stats;
      if (activeLoad) {
        activeLoad.dirty = true;
        activeLoad.forcePending ||= force;
        return activeLoad.promise;
      }

      const requestedId = conversationId;
      const nextAllowedAt = policy.getNextAllowedAt({
        lastAttempt: lastAttempt.get(requestedId) || 0,
        rateLimitedUntil,
        force,
        autoIntervalMs,
        manualIntervalMs
      });
      if (now() < nextAllowedAt) {
        const cached = cache.get(requestedId);
        const base = cached || stats;
        publish({
          ...base,
          ...(cached ? { source: "backend-cache", debug: { ...cached.debug, source: "backend-cache" } } : {}),
          mode: now() < rateLimitedUntil
            ? cached ? "cached backend · rate-limit cooldown" : "rate-limit cooldown · retry pending"
            : cached ? "cached backend · waiting to refresh" : "waiting to refresh"
        });
        schedule({ force, delay: nextAllowedAt - now() });
        return stats;
      }

      clearScheduled();
      lastAttempt.set(requestedId, now());
      publish({ ...stats, mode: "loading conversation" });
      const abortController = new AbortController();
      const job = { abortController, dirty: false, forcePending: false, promise: null };
      activeLoad = job;
      const abortPromise = new Promise((_, reject) => {
        abortController.signal.addEventListener("abort", () => {
          reject(abortController.signal.reason || new Error("Loading cancelled"));
        }, { once: true });
      });
      const timeout = setTimer(() => {
        abortController.abort(new Error("Conversation loading timed out; try Refresh again"));
      }, loadTimeoutMs);
      const isCurrent = () => !disposed && activeLoad === job && requestedId === getConversationId();

      job.promise = Promise.race([
        Promise.resolve().then(() => loadStats(requestedId, {
          signal: abortController.signal,
          onProgress: (mode) => {
            if (isCurrent()) publish({ ...stats, mode });
          }
        })),
        abortPromise
      ]).then((nextStats) => {
        const rateLimited = policy.hasRateLimitFailure(nextStats.debug);
        if (rateLimited) rateLimitedUntil = now() + backoffMs;
        if (!isCurrent()) return stats;

        if (nextStats.source === "backend-api" && nextStats.ready && !nextStats.debug?.partial) {
          cache.set(requestedId, nextStats);
          publish(nextStats);
        } else if (cache.has(requestedId)) {
          const cached = cache.get(requestedId);
          publish({
            ...cached,
            source: "backend-cache",
            mode: rateLimited ? "cached backend · rate-limit cooldown" : "cached backend · refresh failed",
            debug: { ...cached.debug, source: "backend-cache", fallbacks: nextStats.debug?.fallbacks || [] }
          });
        } else {
          publish(nextStats);
        }
        if (rateLimited || policy.hasBackendFailure(nextStats.debug)) {
          schedule({ delay: rateLimited ? backoffMs : autoIntervalMs });
        }
        return stats;
      }).catch((error) => {
        if (!isCurrent()) return stats;
        const cached = cache.get(requestedId);
        const base = cached || createEmptyStats();
        publish({
          ...base,
          source: cached ? "backend-cache" : "unavailable",
          mode: cached ? "cached backend · refresh failed" : "full conversation unavailable · retry pending",
          debug: {
            ...base.debug,
            source: cached ? "backend-cache" : "unavailable",
            partial: !cached,
            fallbacks: [`refresh: ${error.message}`]
          }
        });
        schedule({ delay: autoIntervalMs });
        return stats;
      }).finally(() => {
        clearTimer(timeout);
        if (activeLoad === job) {
          activeLoad = null;
          if (job.dirty) schedule({ force: job.forcePending });
        }
      });
      return job.promise;
    }

    function dispose() {
      disposed = true;
      clearScheduled();
      activeLoad?.abortController.abort(new Error("Counter stopped"));
      activeLoad = null;
    }

    return { refresh, schedule, checkNavigation, dispose, getStats: () => stats };
  }

  const api = { createRefreshController };
  globalScope.__tokenCounterRefreshController = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
