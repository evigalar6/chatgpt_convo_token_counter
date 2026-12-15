# ChatGPT Token Counter

Orbit shows the token and word counts for your active ChatGPT branch in a floating badge and a matching Chrome popup.

<p align="center">
  <img src="docs/Orbit-badge.png" width="250" alt="Orbit floating badge with a satellite and a token split by speaker">
  <img src="docs/Orbit-popup.png" width="318" alt="Orbit popup with the floating badge switch">
</p>

Both screenshots use a synthetic 1,000-message conversation.

## Current behavior

- Runs on `chatgpt.com` and `chat.openai.com`
- Counts tokens for the selected conversation branch, including every paginated page
- Breaks totals out into overall, user, and assistant token counts
- Uses the `o200k_base` tokenizer for OpenAI-style counting, which works well for English and Ukrainian
- Includes a popup toggle for showing or hiding the badge
- Follows normal and project-chat navigation, clearing the old badge as soon as a different chat is detected
- Counts in the extension's background worker so long conversations keep the ChatGPT tab responsive

## Counting model

The extension fetches the current conversation JSON from ChatGPT's `backend-api` using the active session token, follows the `current_node` parent chain, and loads older pages until none remain. Regenerated or edited alternatives that are not ancestors of the selected branch are excluded because they are stored as sibling history rather than active conversation context. If the backend is unavailable, the extension can use matching page state as a partial fallback. It never estimates a full-conversation count from the virtualized visible DOM.

It counts real user and assistant text turns with `o200k_base` and adds standard chat message overhead (`3` tokens per message plus `3` reply primer tokens). The badge's **messages** value is the number of countable user/assistant turns, not the number of raw API objects. This is much closer to OpenAI-style counting than a character heuristic, but it still cannot see hidden system prompts, tools, attachments, compaction, or other server-side context that ChatGPT may include.

Automatic backend refreshes are debounced and limited to one per conversation per minute. The initial request and every older-history page ask for up to 1000 turns; if ChatGPT rejects that batch size with HTTP 400, 413, or 422, the current load retries with 100 turns. It never retries a 429 this way. Complete results are cached, full mappings skip pagination entirely, and HTTP 429 responses trigger a two-minute cooldown. Page-state fallbacks are labeled **partial** and never overwrite a cached complete backend result. If neither backend nor page state is available, the badge reports that the full conversation is unavailable instead of showing a misleading DOM count.

Navigation cancels the previous load. Cached totals belong to their conversation ID, and late responses cannot overwrite the badge for a different chat. The extension checks the current URL once per second locally; this does not send a network request. Opening a new-chat page clears the totals until the chat has a saved conversation ID. Loads have a 60-second deadline, with progress such as **loading session**, **loading older messages**, or **counting messages** instead of an indefinite **loading** status.

## Load in Chrome

1. Download this repository with **Code → Download ZIP**, or clone it with Git.
2. Extract the ZIP into a permanent folder. No build or dependency installation is needed.
3. Open `chrome://extensions` and enable **Developer mode**.
4. Select **Load unpacked**, then choose the extracted folder containing `manifest.json`.
5. Open or reload your ChatGPT conversation tab. This also works for conversations inside projects.

## Use

Press **−** to keep just the total on screen and **+** to expand it. An asterisk beside a compact count means it is pending, partial or cached. Expand the panel for the exact status and open **Diagnostics** for the data source and any errors.

The mint and pink segments compare user and assistant tokens. The split excludes the three reply primer tokens included in the total. It does not measure remaining context capacity.

The floating badge shows the total, user and assistant token counts, word counts, and the number of countable text messages. Its status line identifies the current loading stage or data source. Automatic updates can take up to a minute after a message changes; opening the extension popup requests a refresh, limited to once every five seconds. Use the popup's **Floating badge** toggle to show or hide the badge.

Switch chats normally; the badge follows the current URL and never intentionally carries one chat's totals into another. Complete cached totals may appear immediately when returning to a previously loaded chat. Counts remain an estimate of visible text history, not a measurement of ChatGPT's actual server-side context window.

## Update an existing installation

1. Replace the files in the folder you originally loaded with the latest repository files, or remove the old installation and load the new folder.
2. At `chrome://extensions`, click **Reload** on **ChatGPT Token Counter**.
3. Reload every open ChatGPT tab once. This is required so the updated content script connects to the new background worker.

## Troubleshooting

- **Stuck on loading or seeing old chat totals:** install the latest version, reload the extension, then reload the ChatGPT tab. The badge follows navigation and cancels obsolete requests.
- **Rate-limit cooldown / HTTP 429:** wait for the cooldown. Reopening the popup does not bypass it.
- **Full conversation unavailable:** the backend could not be read and no page-state data matched this chat. Open **Diagnostics** to see the error; the extension does not substitute a visible-DOM estimate.
- **Tokenizer unavailable:** reload the extension first, then the ChatGPT tab. The background worker must be available for counting.
- **Open a saved conversation:** the current page has no conversation ID yet. Open an existing chat or send the first message in a new one.

The in-memory text cache reuses identical strings across both speakers and drops inactive entries on recount. Switching conversations clears the text cache while retaining aggregate results for quick navigation. All tokenization runs locally with the bundled tokenizer. No conversation text is sent to an outside token-counting service.

## Development checks

With Node.js installed, run `npm run check` (or run `node --test` directly). These tests cover selected-branch pagination, navigation races, cancellation, deadlines, caches, request throttling, rate limiting, and the bundled tokenizer.

For a real extension smoke test, install Playwright with `npm install --no-save --package-lock=false playwright`, install its browser with `npx playwright install chromium`, then run `npm run test:browser`. The test uses an isolated temporary profile and intercepted fixture responses, including a 1000-message conversation; it does not access your signed-in ChatGPT account. Set `CHROME_PATH` to a Chrome for Testing executable if needed. `PLAYWRIGHT_MODULE_PATH` can point to an existing Playwright installation.

## Main files

- `manifest.json`: MV3 manifest and popup wiring
- `content.js`: conversation loading, parsing, caching, counting and messaging
- `refresh-controller.js`, `refresh-policy.js`: navigation, cancellation, deadlines, and backend refresh limits
- `background.mjs`, `token-counting.js`: batched background tokenization and cached totals
- `dashboard.js`, `content.css`: shared panel rendering, pixel art and controls
- `popup.html`, `popup.css`, `popup.js`: extension popup UI
- `vendor/`: local tokenizer runtime files
- `scripts/browser-smoke.cjs`: real-extension browser regression checks
