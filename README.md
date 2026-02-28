# ChatGPT Token Counter

Chrome extension that adds a compact token dashboard to the top-right corner of the ChatGPT conversation screen and a popup to toggle it on or off.

## Current behavior

- Runs on `chatgpt.com` and `chat.openai.com`
- Counts tokens for the full visible conversation
- Breaks totals out into overall, user, and assistant token counts
- Uses the `o200k_base` tokenizer for OpenAI-style counting, which works well for English and Ukrainian
- Includes a popup toggle for showing or hiding the badge

## Counting model

The extension counts visible user and assistant messages with `o200k_base` and adds standard chat message overhead (`3` tokens per message plus `3` reply primer tokens). This is much closer to OpenAI-style counting than a character heuristic, but it still cannot see hidden system prompts, tools, attachments, or server-side context that ChatGPT may include.

## Load in Chrome

1. Open `chrome://extensions`
2. Enable Developer mode
3. Click `Load unpacked`
4. Select this folder: `/Users/evigalar/token_counter`

## Main files

- `manifest.json`: MV3 manifest and popup wiring
- `content.js`: DOM observation, caching, counting, badge rendering
- `content.css`: on-page badge styling
- `popup.html`, `popup.css`, `popup.js`: extension popup UI
- `vendor/`: local tokenizer runtime files
