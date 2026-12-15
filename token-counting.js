(function (globalScope) {
  const TOKENS_PER_MESSAGE = 3;
  const TOKENS_FOR_REPLY_PRIMER = 3;

  function countWords(text) {
    return (text.match(/[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/gu) || []).length;
  }

  async function countConversation(turns, {
    countTexts,
    cache = new Map(),
    signal,
    onProgress = () => {},
    batchSize = 32,
    batchCharacters = 100_000
  }) {
    if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError("Invalid batch size");
    const active = new Set(turns.map(({ text }) => text));
    // Encoding depends on text alone. Attribute each occurrence to its role below.
    for (const key of cache.keys()) {
      if (!active.has(key)) cache.delete(key);
    }
    const missing = [...active].filter((text) => !cache.has(text));
    let offset = 0;
    while (offset < missing.length) {
      if (signal?.aborted) throw signal.reason || new Error("Counting cancelled");
      const batch = [];
      let characters = 0;
      while (offset + batch.length < missing.length && batch.length < batchSize) {
        const text = missing[offset + batch.length];
        if (batch.length && characters + text.length > batchCharacters) break;
        batch.push(text);
        characters += text.length;
      }
      onProgress(offset, missing.length);
      const counts = await countTexts(batch, signal);
      if (signal?.aborted) throw signal.reason || new Error("Counting cancelled");
      if (!Array.isArray(counts) || counts.length !== batch.length || counts.some((value) => !Number.isSafeInteger(value) || value < 0)) {
        throw new Error("Tokenizer returned invalid token counts");
      }
      batch.forEach((text, index) => {
        cache.set(text, {
          totalTokens: counts[index] + TOKENS_PER_MESSAGE,
          wordCount: countWords(text)
        });
      });
      offset += batch.length;
      onProgress(offset, missing.length);
    }

    const stats = {
      totalTokens: 0, userTokens: 0, assistantTokens: 0,
      totalWords: 0, userWords: 0, assistantWords: 0, messageCount: turns.length
    };
    for (const { role, text } of turns) {
      const counted = cache.get(text);
      stats.totalTokens += counted.totalTokens;
      stats.totalWords += counted.wordCount;
      stats[`${role}Tokens`] += counted.totalTokens;
      stats[`${role}Words`] += counted.wordCount;
    }
    if (turns.length) stats.totalTokens += TOKENS_FOR_REPLY_PRIMER;
    return stats;
  }

  const api = { countConversation };
  globalScope.__tokenCounterCounting = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
