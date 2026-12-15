import { Tiktoken } from "./js-tiktoken-lite.mjs";
import o200kBase from "./o200k_base.mjs";

export function createTokenizer() {
  const encoder = new Tiktoken(o200kBase);

  return {
    countTokens(text) {
      return encoder.encode(text, [], []).length;
    }
  };
}
