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
    const unique = new Map();
    for (const { role, text } of turns) {
      const signature = `${role}\n${text}`;
      if (!cache.has(signature)) unique.set(signature, { role, text, signature });
    }
    const missing = Array.from(unique.values());
    let offset = 0;
    while (offset < missing.length) {
      if (signal?.aborted) throw signal.reason || new Error("Counting cancelled");
      const batch = [];
      let characters = 0;
      while (offset + batch.length < missing.length && batch.length < batchSize) {
        const turn = missing[offset + batch.length];
        if (batch.length && characters + turn.text.length > batchCharacters) break;
        batch.push(turn);
        characters += turn.text.length;
      }
      onProgress(offset, missing.length);
      const counts = await countTexts(batch.map(({ text }) => text), signal);
      if (signal?.aborted) throw signal.reason || new Error("Counting cancelled");
      if (!Array.isArray(counts) || counts.length !== batch.length || counts.some((value) => !Number.isSafeInteger(value) || value < 0)) {
        throw new Error("Tokenizer returned invalid token counts");
      }
      batch.forEach((turn, index) => {
        cache.set(turn.signature, {
          totalTokens: counts[index] + TOKENS_PER_MESSAGE,
          wordCount: countWords(turn.text)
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
      const counted = cache.get(`${role}\n${text}`);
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
