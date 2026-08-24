const assert = require("node:assert/strict");
const test = require("node:test");

const pages = require("../conversation-pages.js");

function message(id, createTime, role = "user") {
  return {
    id,
    create_time: createTime,
    author: { role },
    content: { content_type: "text", parts: [id] }
  };
}

test("keeps only the selected mapping branch", () => {
  const conversation = {
    current_node: "follow-up",
    mapping: {
      root: { id: "root", parent: null, message: null },
      prompt: { id: "prompt", parent: "root", message: message("prompt", 1) },
      discarded: {
        id: "discarded",
        parent: "prompt",
        message: message("discarded", 2, "assistant")
      },
      selected: {
        id: "selected",
        parent: "prompt",
        message: message("selected", 3, "assistant")
      },
      "follow-up": {
        id: "follow-up",
        parent: "selected",
        message: message("follow-up", 4)
      }
    }
  };

  assert.deepEqual(
    pages.getActiveMappingMessages(conversation).map(({ id }) => id),
    ["prompt", "selected", "follow-up"]
  );
});

test("loads older pages and deduplicates overlapping boundaries", async () => {
  const result = await pages.collectConversationPages({
    initialConversation: { messages: [message("m3", 3), message("m4", 4)] },
    fetchPage: async (cursor) =>
      cursor === "m3"
        ? { messages: [message("m1", 1), message("m2", 2), message("m3", 3)] }
        : { messages: [] }
  });

  assert.equal(result.pagesFetched, 2);
  assert.deepEqual(result.conversation.messages.map(({ id }) => id), [
    "m1",
    "m2",
    "m3",
    "m4"
  ]);
});

test("does not paginate when the active mapping chain is already complete", async () => {
  let fetchCount = 0;
  const result = await pages.collectConversationPages({
    initialConversation: {
      current_node: "answer",
      mapping: {
        root: { id: "root", parent: null, message: null },
        prompt: { id: "prompt", parent: "root", message: message("prompt", 1) },
        answer: {
          id: "answer",
          parent: "prompt",
          message: message("answer", 2, "assistant")
        },
        discarded: {
          id: "discarded",
          parent: "prompt",
          message: message("discarded", 3, "assistant")
        }
      }
    },
    fetchPage: async () => {
      fetchCount += 1;
      return { messages: [] };
    }
  });

  assert.equal(fetchCount, 0);
  assert.equal(result.pagesFetched, 0);
  assert.deepEqual(result.conversation.messages.map(({ id }) => id), [
    "prompt",
    "answer"
  ]);
});
