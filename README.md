# ChatGPT Token Counter

Chrome extension that adds a compact token dashboard to the top-right corner of the ChatGPT conversation screen and a popup to toggle it on or off.

## Current behavior

- Runs on `chatgpt.com` and `chat.openai.com`
- Counts tokens for the selected conversation branch, including every paginated page
- Breaks totals out into overall, user, and assistant token counts
- Uses the `o200k_base` tokenizer for OpenAI-style counting, which works well for English and Ukrainian
- Includes a popup toggle for showing or hiding the badge

## Counting model

The extension fetches the current conversation JSON from ChatGPT's `backend-api` using the active session token, follows the `current_node` parent chain, and loads older pages until none remain. Regenerated or edited alternatives that are not ancestors of the selected branch are excluded because they are stored as sibling history rather than active conversation context. If the backend is unavailable, the extension can use matching page state as a partial fallback. It never estimates a full-conversation count from the virtualized visible DOM.

It counts real user and assistant text turns with `o200k_base` and adds standard chat message overhead (`3` tokens per message plus `3` reply primer tokens). The badge's **messages** value is the number of countable user/assistant turns, not the number of raw API objects. This is much closer to OpenAI-style counting than a character heuristic, but it still cannot see hidden system prompts, tools, attachments, compaction, or other server-side context that ChatGPT may include.

Automatic backend refreshes are debounced and limited to one per conversation per minute. The initial request and every older-history page ask for up to 1000 turns; if ChatGPT rejects that batch size with HTTP 400, 413, or 422, the current load retries with 100 turns. It never retries a 429 this way. Complete results are cached, full mappings skip pagination entirely, and HTTP 429 responses trigger a two-minute cooldown. Page-state fallbacks are labeled **partial** and never overwrite a cached complete backend result. If neither backend nor page state is available, the badge reports that the full conversation is unavailable instead of showing a misleading DOM count.

## Load in Chrome

1. Open `chrome://extensions`
2. Enable Developer mode
3. Click `Load unpacked`
4. Select this project folder

## Main files

- `manifest.json`: MV3 manifest and popup wiring
- `content.js`: conversation loading, parsing, caching, counting, badge rendering
- `content.css`: on-page badge styling
- `popup.html`, `popup.css`, `popup.js`: extension popup UI
- `vendor/`: local tokenizer runtime files
