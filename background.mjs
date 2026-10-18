import { createTokenizer } from "./vendor/tokenizer.mjs";

let tokenizer;

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "tokenizeTexts") return false;
  try {
    if (!Array.isArray(message.texts) || message.texts.length > 32 || message.texts.some((text) => typeof text !== "string")) {
      throw new Error("Invalid tokenizer request");
    }
    tokenizer ||= createTokenizer();
    sendResponse({ counts: message.texts.map((text) => tokenizer.countTokens(text)) });
  } catch (error) {
    sendResponse({ error: error.message });
  }
  return false;
});
