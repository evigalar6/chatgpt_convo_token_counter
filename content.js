const ROOT_ID = "tc-root";
const BADGE_ID = "tc-badge";
const SETTINGS_KEY = "badgeVisible";
const MESSAGE_SELECTOR = '[data-message-author-role="user"], [data-message-author-role="assistant"]';
const TOKENS_PER_MESSAGE = 3;
const TOKENS_FOR_REPLY_PRIMER = 3;

let updateScheduled = false;
let currentStats = createEmptyStats();
let settings = { badgeVisible: true };
let badgeNodes;
const messageCache = new WeakMap();

const tokenizerPromise = import(chrome.runtime.getURL("vendor/tokenizer.mjs"))
  .then((module) => module.createTokenizer())
  .catch((error) => {
    console.error("ChatGPT Token Counter tokenizer failed to load", error);
    return null;
  });

function createEmptyStats() {
  return {
    ready: false,
    totalTokens: 0,
    userTokens: 0,
    assistantTokens: 0,
    totalWords: 0,
    userWords: 0,
    assistantWords: 0,
    messageCount: 0,
    mode: "loading",
    lastUpdated: null
  };
}

function ensureBadge() {
  if (document.getElementById(ROOT_ID)) {
    return;
  }

  const root = document.createElement("div");
  root.id = ROOT_ID;
  root.innerHTML = `
    <div id="${BADGE_ID}">
      <div class="tc-head">
        <div class="tc-brand">
          <div class="tc-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 12h16"></path>
              <path d="M8 8h8"></path>
              <path d="M8 16h5"></path>
            </svg>
          </div>
          <div>
            <span class="tc-label">OpenAI-style</span>
            <span class="tc-title">Chat Tokens</span>
          </div>
        </div>
        <div class="tc-total">
          <span class="tc-value" data-tc-total>0</span>
          <span class="tc-meta" data-tc-mode>loading</span>
          <span class="tc-submeta" data-tc-total-words>0 words</span>
        </div>
      </div>
      <div class="tc-grid">
        <div class="tc-stat">
          <span class="tc-stat-label">User</span>
          <span class="tc-stat-value" data-tc-user>0</span>
          <span class="tc-stat-meta" data-tc-user-words>0 words</span>
        </div>
        <div class="tc-stat">
          <span class="tc-stat-label">Assistant</span>
          <span class="tc-stat-value" data-tc-assistant>0</span>
          <span class="tc-stat-meta" data-tc-assistant-words>0 words</span>
        </div>
      </div>
      <div class="tc-footer">
        <span data-tc-messages>0 messages</span>
        <span data-tc-status>waiting</span>
      </div>
    </div>
  `;

  document.documentElement.appendChild(root);
  badgeNodes = {
    root,
    badge: root.querySelector(`#${BADGE_ID}`),
    total: root.querySelector("[data-tc-total]"),
    user: root.querySelector("[data-tc-user]"),
    assistant: root.querySelector("[data-tc-assistant]"),
    mode: root.querySelector("[data-tc-mode]"),
    totalWords: root.querySelector("[data-tc-total-words]"),
    userWords: root.querySelector("[data-tc-user-words]"),
    assistantWords: root.querySelector("[data-tc-assistant-words]"),
    messages: root.querySelector("[data-tc-messages]"),
    status: root.querySelector("[data-tc-status]")
  };

  syncTheme();
  applyVisibility();
}

function syncTheme() {
  if (!badgeNodes?.badge) {
    return;
  }

  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const documentDark =
    document.documentElement.classList.contains("dark") ||
    document.body?.classList.contains("dark");
  badgeNodes.badge.classList.toggle("tc-dark", prefersDark || documentDark);
}

function applyVisibility() {
  if (!badgeNodes?.root) {
    return;
  }

  badgeNodes.root.classList.toggle("tc-hidden", !settings.badgeVisible);
}

function normalizeText(text) {
  return text.replace(/\u00a0/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

function countWords(text) {
  return (text.match(/[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/gu) || []).length;
}

function getMessageNodes() {
  return Array.from(document.querySelectorAll(MESSAGE_SELECTOR));
}

function extractRole(node) {
  const role = node.getAttribute("data-message-author-role");
  return role === "user" || role === "assistant" ? role : null;
}

async function collectStats() {
  const tokenizer = await tokenizerPromise;
  if (!tokenizer) {
    return {
      ...createEmptyStats(),
      mode: "tokenizer unavailable"
    };
  }

  const stats = {
    ready: true,
    totalTokens: 0,
    userTokens: 0,
    assistantTokens: 0,
    totalWords: 0,
    userWords: 0,
    assistantWords: 0,
    messageCount: 0,
    mode: "o200k_base",
    lastUpdated: Date.now()
  };

  const messageNodes = getMessageNodes();

  for (const node of messageNodes) {
    const role = extractRole(node);
    if (!role) {
      continue;
    }

    const text = normalizeText(node.innerText || "");
    const signature = `${role}\n${text}`;
    let cached = messageCache.get(node);

    if (!cached || cached.signature !== signature) {
      const contentTokens = text ? tokenizer.countTokens(text) : 0;
      const wordCount = countWords(text);
      cached = {
        signature,
        role,
        totalTokens: contentTokens + TOKENS_PER_MESSAGE,
        wordCount
      };
      messageCache.set(node, cached);
    }

    stats.messageCount += 1;
    stats.totalTokens += cached.totalTokens;
    stats.totalWords += cached.wordCount;

    if (role === "user") {
      stats.userTokens += cached.totalTokens;
      stats.userWords += cached.wordCount;
    } else {
      stats.assistantTokens += cached.totalTokens;
      stats.assistantWords += cached.wordCount;
    }
  }

  if (stats.messageCount > 0) {
    stats.totalTokens += TOKENS_FOR_REPLY_PRIMER;
  }

  return stats;
}

function formatCount(value) {
  return new Intl.NumberFormat().format(value);
}

function renderStats() {
  ensureBadge();
  syncTheme();
  applyVisibility();

  badgeNodes.total.textContent = formatCount(currentStats.totalTokens);
  badgeNodes.user.textContent = formatCount(currentStats.userTokens);
  badgeNodes.assistant.textContent = formatCount(currentStats.assistantTokens);
  badgeNodes.mode.textContent = currentStats.mode;
  badgeNodes.totalWords.textContent = `${formatCount(currentStats.totalWords)} words`;
  badgeNodes.userWords.textContent = `${formatCount(currentStats.userWords)} words`;
  badgeNodes.assistantWords.textContent = `${formatCount(currentStats.assistantWords)} words`;
  badgeNodes.messages.textContent = `${formatCount(currentStats.messageCount)} messages`;
  badgeNodes.status.textContent = currentStats.ready ? "live" : "loading";
}

async function updateStats() {
  updateScheduled = false;
  currentStats = await collectStats();
  renderStats();
}

function scheduleUpdate() {
  if (updateScheduled) {
    return;
  }

  updateScheduled = true;
  window.requestAnimationFrame(() => {
    void updateStats();
  });
}

function readSettings() {
  return new Promise((resolve) => {
    chrome.storage.sync.get({ [SETTINGS_KEY]: true }, (result) => {
      settings.badgeVisible = Boolean(result[SETTINGS_KEY]);
      resolve();
    });
  });
}

function installMessaging() {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "getStats") {
      sendResponse({ ...currentStats, badgeVisible: settings.badgeVisible });
      return false;
    }

    if (message?.type === "setVisibility") {
      settings.badgeVisible = Boolean(message.visible);
      applyVisibility();
      sendResponse({ ok: true, badgeVisible: settings.badgeVisible });
      return false;
    }

    if (message?.type === "refreshStats") {
      void updateStats().then(() => {
        sendResponse({ ...currentStats, badgeVisible: settings.badgeVisible });
      });
      return true;
    }

    return false;
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "sync" || !changes[SETTINGS_KEY]) {
      return;
    }

    settings.badgeVisible = Boolean(changes[SETTINGS_KEY].newValue);
    applyVisibility();
  });
}

async function installObservers() {
  ensureBadge();
  await readSettings();
  renderStats();
  installMessaging();

  const observer = new MutationObserver(scheduleUpdate);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true
  });

  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", syncTheme);
  window.addEventListener("popstate", scheduleUpdate);
  window.addEventListener("load", scheduleUpdate);
  document.addEventListener("visibilitychange", scheduleUpdate);

  scheduleUpdate();
}

void installObservers();
