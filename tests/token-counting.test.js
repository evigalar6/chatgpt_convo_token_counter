const assert = require("node:assert/strict");
const test = require("node:test");
const { countConversation } = require("../token-counting.js");

test("batched background counting preserves totals, roles, overhead and duplicate turns", async () => {
  const calls = [];
  const cache = new Map();
  const turns = [
    { role: "user", text: "one two" },
    { role: "assistant", text: "three four five" },
    { role: "user", text: "one two" }
  ];
  const options = {
    cache,
    batchSize: 1,
    countTexts: async (texts) => {
      calls.push(texts);
      return texts.map((text) => text.split(" ").length);
    }
  };
  assert.deepEqual(await countConversation(turns, options), {
    totalTokens: 19, userTokens: 10, assistantTokens: 6,
    totalWords: 7, userWords: 4, assistantWords: 3, messageCount: 3
  });
  assert.equal(calls.length, 2);
  await countConversation(turns, options);
  assert.equal(calls.length, 2);
});

test("navigation cancellation stops further tokenizer batches", async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(countConversation([
    { role: "user", text: "first" }, { role: "assistant", text: "second" }
  ], {
    batchSize: 1,
    signal: controller.signal,
    countTexts: async () => { calls += 1; controller.abort(new Error("Conversation changed")); return [1]; }
  }), /Conversation changed/);
  assert.equal(calls, 1);
});

test("a missing or invalid background response cannot publish bogus totals", async () => {
  await assert.rejects(countConversation([{ role: "user", text: "hello" }], {
    countTexts: async () => []
  }), /invalid token counts/);
});

test("an empty conversation does not contact the tokenizer", async () => {
  const stats = await countConversation([], { countTexts: () => assert.fail("Unexpected tokenizer request") });
  assert.equal(stats.totalTokens, 0);
  assert.equal(stats.messageCount, 0);
});

test("the background module uses the real bundled tokenizer", async () => {
  let listener;
  global.chrome = { runtime: { onMessage: { addListener: (handler) => { listener = handler; } } } };
  try {
    await import("../background.mjs");
    let response;
    listener({ type: "tokenizeTexts", texts: ["hello", "hello world", ""] }, {}, (result) => { response = result; });
    assert.deepEqual(response, { counts: [1, 2, 0] });
    listener({ type: "tokenizeTexts", texts: [42] }, {}, (result) => { response = result; });
    assert.match(response.error, /Invalid tokenizer request/);
    assert.equal(listener({ type: "refreshStats" }, {}, () => assert.fail("Unrelated message")), false);
  } finally {
    delete global.chrome;
  }
});

test("one encoding across roles, with no stale text after a branch change", async () => {
  const cache = new Map([["old", {}]]);
  const stats = await countConversation(["user", "assistant"].map(role => ({role, text: "Космос"})), {
    cache, countTexts: async texts => {
      assert.deepEqual(texts, ["Космос"]);
      return [3];
    }
  });
  assert.deepEqual([...cache.keys()], ["Космос"]);
  assert.equal(stats.totalTokens, 15);
  assert.equal(stats.userTokens, stats.assistantTokens);
});

test("literal special token names are ordinary chat text", async () => {
  const { createTokenizer } = await import("../vendor/tokenizer.mjs");
  assert.ok(createTokenizer().countTokens("<|endoftext|>") > 1);
});
