const assert = require("node:assert/strict");
const test = require("node:test");
const policy = require("../refresh-policy.js");
const { createRefreshController } = require("../refresh-controller.js");

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function empty() {
  return { ready: false, totalTokens: 0, messageCount: 0, source: "loading", debug: { fallbacks: [] } };
}

function complete(totalTokens) {
  return { ready: true, totalTokens, messageCount: 2, source: "backend-api", debug: { partial: false, fallbacks: [] } };
}

function harness(loader, options = {}) {
  let id = "A";
  let time = 1_000_000;
  let nextTimer = 0;
  const timers = new Map();
  const updates = [];
  const calls = [];
  const controller = createRefreshController({
    policy,
    getConversationId: () => id,
    createEmptyStats: empty,
    loadStats: (requestedId, context) => {
      calls.push({ id: requestedId, signal: context.signal });
      return loader(requestedId, context);
    },
    onStats: (stats) => updates.push(stats),
    now: () => time,
    setTimer: (callback, delay) => {
      const handle = ++nextTimer;
      timers.set(handle, { callback, at: time + delay });
      return handle;
    },
    clearTimer: (handle) => timers.delete(handle),
    ...options
  });
  async function flush() {
    for (let index = 0; index < 15; index += 1) await Promise.resolve();
  }
  async function advance(delay) {
    const end = time + delay;
    while (true) {
      const next = Array.from(timers.entries()).filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      time = next[1].at;
      timers.delete(next[0]);
      next[1].callback();
      await flush();
    }
    time = end;
    await flush();
  }
  return { controller, updates, calls, flush, advance, navigate: (next) => { id = next; } };
}

test("navigation cancels an unfinished load and rejects its late result", async () => {
  const old = deferred();
  const app = harness((id) => id === "A" ? old.promise : complete(222));
  const first = app.controller.refresh();
  await app.flush();
  app.navigate("B");
  app.controller.checkNavigation();
  assert.equal(app.controller.getStats().conversationId, "B");
  assert.equal(app.controller.getStats().totalTokens, 0);
  assert.equal(app.calls[0].signal.aborted, true);
  await app.advance(0);
  assert.equal(app.controller.getStats().totalTokens, 222);
  old.resolve(complete(111));
  await first;
  assert.equal(app.controller.getStats().totalTokens, 222);
  app.controller.dispose();
});

test("URL-only SPA navigation and the new-chat page clear the previous badge", async () => {
  const app = harness((id) => complete(id === "A" ? 111 : 222));
  await app.controller.refresh();
  app.navigate("B");
  app.controller.checkNavigation();
  assert.equal(app.controller.getStats().totalTokens, 0);
  await app.advance(0);
  assert.equal(app.controller.getStats().totalTokens, 222);
  app.navigate(null);
  app.controller.checkNavigation();
  assert.equal(app.controller.getStats().totalTokens, 0);
  assert.equal(app.controller.getStats().source, "no-conversation");
  await app.advance(60_000);
  assert.equal(app.calls.length, 2);
  app.controller.dispose();
});

test("a hung load leaves loading after the deadline and can refresh again", async () => {
  let hung = true;
  const app = harness(() => hung ? new Promise(() => {}) : complete(333), { loadTimeoutMs: 10_000 });
  const initial = app.controller.refresh();
  await app.flush();
  await app.advance(10_000);
  await initial;
  assert.equal(app.controller.getStats().source, "unavailable");
  assert.match(app.controller.getStats().debug.fallbacks[0], /timed out/);
  assert.equal(app.calls[0].signal.aborted, true);
  hung = false;
  await app.controller.refresh({ force: true });
  assert.equal(app.controller.getStats().totalTokens, 333);
  app.controller.dispose();
});

test("concurrent refreshes share the pending result", async () => {
  const pending = deferred();
  const app = harness(() => pending.promise);
  const first = app.controller.refresh();
  await app.flush();
  const second = app.controller.refresh({ force: true });
  pending.resolve(complete(444));
  assert.equal((await first).totalTokens, 444);
  assert.equal((await second).totalTokens, 444);
  assert.equal(app.calls.length, 1);
  app.controller.dispose();
});

test("429 cooldown prevents manual refreshes and does not leak one chat's cache into another", async () => {
  let limited = false;
  const app = harness(() => limited ? {
    ...empty(), source: "unavailable", debug: { fallbacks: ["backend-api: 429 Too Many Requests"] }
  } : complete(555));
  await app.controller.refresh();
  await app.advance(5_000);
  limited = true;
  await app.controller.refresh({ force: true });
  assert.equal(app.controller.getStats().totalTokens, 555);
  assert.equal(app.controller.getStats().source, "backend-cache");
  app.navigate("B");
  app.controller.checkNavigation();
  await app.advance(0);
  assert.equal(app.controller.getStats().totalTokens, 0);
  assert.equal(app.controller.getStats().conversationId, "B");
  await app.controller.refresh({ force: true });
  await app.advance(119_999);
  assert.equal(app.calls.length, 2);
  limited = false;
  await app.advance(1);
  assert.equal(app.calls.length, 3);
  assert.equal(app.calls[2].id, "B");
  app.controller.dispose();
});

test("many DOM notifications keep automatic backend loads one minute apart", async () => {
  const app = harness(() => complete(666));
  await app.controller.refresh();
  for (let index = 0; index < 100; index += 1) app.controller.schedule();
  await app.advance(59_999);
  assert.equal(app.calls.length, 1);
  await app.advance(1);
  assert.equal(app.calls.length, 2);
  app.controller.dispose();
});

test("a failed refresh keeps only the cache for the requested conversation", async () => {
  let fail = false;
  const app = harness((id) => fail ? Promise.reject(new Error("Network down")) : complete(id === "A" ? 10 : 20));
  await app.controller.refresh();
  app.navigate("B");
  await app.controller.refresh();
  app.navigate("A");
  app.controller.checkNavigation();
  assert.equal(app.controller.getStats().totalTokens, 10);
  await app.advance(5_000);
  fail = true;
  await app.controller.refresh({ force: true });
  assert.equal(app.controller.getStats().totalTokens, 10);
  assert.match(app.controller.getStats().debug.fallbacks[0], /Network down/);
  app.controller.dispose();
});
