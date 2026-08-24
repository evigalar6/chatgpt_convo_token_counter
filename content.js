const ROOT_ID = "tc-root";
const BADGE_ID = "tc-badge";
const SETTINGS_KEY = "badgeVisible";
const TOKENS_PER_MESSAGE = 3;
const TOKENS_FOR_REPLY_PRIMER = 3;
const BACKEND_PAGE_TURNS = 1000;
const BACKEND_FALLBACK_PAGE_TURNS = 100;
const BACKEND_PAGE_SIZE_REJECTION_STATUSES = new Set([400, 413, 422]);
const AUTO_REFRESH_INTERVAL_MS = 60_000;
const MANUAL_REFRESH_INTERVAL_MS = 5_000;
const MUTATION_DEBOUNCE_MS = 3_000;
const RATE_LIMIT_BACKOFF_MS = 120_000;
const HIDDEN_METADATA_KEYS = [
  "is_visually_hidden_from_conversation",
  "is_user_system_message",
  "is_contextual_answers_system_message"
];
const conversationPages = globalThis.__chatgptConversationPages;
const refreshPolicy = globalThis.__tokenCounterRefreshPolicy;

let updateInProgress = false;
let pendingUpdate = false;
let pendingForceUpdate = false;
let updateTimer = null;
let rateLimitedUntil = 0;
let currentStats = createEmptyStats();
let settings = { badgeVisible: true };
let badgeNodes;
const turnCache = new Map();
const lastBackendAttempt = new Map();
const completeStatsCache = new Map();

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
    source: "loading",
    debug: createEmptyDebug(),
    lastUpdated: null
  };
}

function createEmptyDebug() {
  return {
    source: "loading",
    turnsExported: 0,
    mappingNodes: 0,
    messagesArrayLength: 0,
    paginationPages: 0,
    candidate: null,
    contentTypes: "none",
    partial: false,
    currentNode: null,
    fallbacks: []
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
          <div>
            <span class="tc-label">OpenAI-style</span>
            <span class="tc-title">Chat Tokens</span>
          </div>
        </div>
        <div class="tc-total">
          <span class="tc-value" data-tc-total>0</span>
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
        <span class="tc-footer-mode" data-tc-mode>loading tokenizer</span>
      </div>
      <div class="tc-debug" data-tc-debug>Debug source: loading</div>
    </div>
  `;

  document.documentElement.appendChild(root);
  badgeNodes = {
    root,
    badge: root.querySelector(`#${BADGE_ID}`),
    total: root.querySelector("[data-tc-total]"),
    user: root.querySelector("[data-tc-user]"),
    assistant: root.querySelector("[data-tc-assistant]"),
    totalWords: root.querySelector("[data-tc-total-words]"),
    userWords: root.querySelector("[data-tc-user-words]"),
    assistantWords: root.querySelector("[data-tc-assistant-words]"),
    mode: root.querySelector("[data-tc-mode]"),
    messages: root.querySelector("[data-tc-messages]"),
    debug: root.querySelector("[data-tc-debug]")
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

function getConversationId() {
  const match = window.location.pathname.match(/\/(?:c|chat)\/([^/?#]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    credentials: "include",
    cache: "no-store",
    ...options,
    headers: {
      Accept: "application/json",
      ...(options.headers || {})
    }
  });

  if (!response.ok) {
    const error = new Error(`${response.status} ${response.statusText}`);
    error.status = response.status;
    throw error;
  }

  return response.json();
}

function getCookieValue(name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = document.cookie.match(new RegExp(`(?:^|; )${escapedName}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : "";
}

async function getAuthContext() {
  const session = await fetchJson(`${window.location.origin}/api/auth/session`);
  const accessToken = session?.accessToken || session?.access_token || null;
  const accountId =
    session?.account?.id ||
    session?.accountId ||
    session?.account_id ||
    getCookieValue("_account") ||
    "";
  return { accessToken, accountId };
}

async function getBackendConversation() {
  const conversationId = getConversationId();
  if (!conversationId) {
    throw new Error("No conversation id in URL");
  }

  const { accessToken, accountId } = await getAuthContext();
  if (!accessToken) {
    throw new Error("No session access token");
  }

  const targetPath = `/backend-api/conversation/${conversationId}`;
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    "OAI-Language": navigator.language || "en-US",
    "x-openai-target-path": targetPath,
    "x-openai-target-route": "/backend-api/conversation/{conversation_id}"
  };
  if (accountId) {
    headers["chatgpt-account-id"] = accountId;
  }
  const deviceId = getCookieValue("oai-did");
  if (deviceId) {
    headers["oai-device-id"] = deviceId;
  }

  let pageTurns = BACKEND_PAGE_TURNS;
  async function fetchConversationBatch(path, batchHeaders, beforeMessageId = null) {
    const query = new URLSearchParams({
      include_has_versions: "true",
      num_turns: String(pageTurns)
    });
    if (beforeMessageId) {
      query.set("before", beforeMessageId);
    }

    try {
      return await fetchJson(`${window.location.origin}${path}?${query}`, {
        headers: batchHeaders
      });
    } catch (error) {
      if (
        pageTurns !== BACKEND_FALLBACK_PAGE_TURNS &&
        BACKEND_PAGE_SIZE_REJECTION_STATUSES.has(error?.status)
      ) {
        pageTurns = BACKEND_FALLBACK_PAGE_TURNS;
        return fetchConversationBatch(path, batchHeaders, beforeMessageId);
      }
      throw error;
    }
  }

  const initialConversation = await fetchConversationBatch(targetPath, headers);
  const pagingTargetPath = `/backend-api/conversations/${conversationId}/messages`;
  const result = await conversationPages.collectConversationPages({
    initialConversation,
    fetchPage: (beforeMessageId) => {
      const pagingHeaders = {
        ...headers,
        "x-openai-target-path": pagingTargetPath,
        "x-openai-target-route": "/backend-api/conversations/{conversation_id}/messages"
      };
      return fetchConversationBatch(pagingTargetPath, pagingHeaders, beforeMessageId);
    }
  });

  return {
    ...result.conversation,
    __tokenCounterPaginationPages: result.pagesFetched
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isHiddenMessage(message, node) {
  const metadata = {
    ...(isPlainObject(node?.metadata) ? node.metadata : {}),
    ...(isPlainObject(message?.metadata) ? message.metadata : {})
  };

  return HIDDEN_METADATA_KEYS.some((key) => metadata[key] === true || metadata[key] === "true");
}

function extractMessageRole(message) {
  const role = message?.author?.role || message?.role || message?.sender?.role;
  return role === "user" || role === "assistant" ? role : null;
}

function extractTextPart(part) {
  if (typeof part === "string") {
    return part;
  }

  if (!isPlainObject(part)) {
    return "";
  }

  if (typeof part.text === "string") {
    return part.text;
  }

  if (typeof part.content === "string") {
    return part.content;
  }

  if (Array.isArray(part.parts)) {
    return part.parts.map(extractTextPart).filter(Boolean).join("\n");
  }

  return "";
}

function extractMessageText(message) {
  const content = message?.content;

  if (typeof content === "string") {
    return normalizeText(content);
  }

  if (!isPlainObject(content)) {
    return "";
  }

  const parts = Array.isArray(content.parts) ? content.parts : null;
  if (parts) {
    return normalizeText(parts.map(extractTextPart).filter(Boolean).join("\n"));
  }

  if (typeof content.text === "string") {
    return normalizeText(content.text);
  }

  if (typeof content.content === "string") {
    return normalizeText(content.content);
  }

  return "";
}

function toTurn(entry) {
  const node = isPlainObject(entry) && isPlainObject(entry.message) ? entry : null;
  const message = node ? node.message : entry;
  const role = extractMessageRole(message);

  if (!role || isHiddenMessage(message, node)) {
    return null;
  }

  const text = extractMessageText(message);
  if (!text) {
    return null;
  }

  return {
    id: message?.id || node?.id || null,
    role,
    text,
    contentType: String(message?.content?.content_type || "unknown"),
    createTime: message?.create_time || message?.createTime || null
  };
}

function summarizeContentTypes(turns) {
  const counts = new Map();
  for (const turn of turns) {
    const key = turn.contentType || "unknown";
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([type, count]) => `${type}=${count}`)
    .join(", ");
}

function normalizeTurns(entries) {
  const turns = [];
  const seen = new Set();

  for (const entry of entries || []) {
    const turn = toTurn(entry);
    if (!turn) {
      continue;
    }

    const key = turn.id || `${turn.role}\n${turn.text}`;
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    turns.push(turn);
  }

  return turns;
}

function getMappingNodes(data) {
  return isPlainObject(data?.mapping) ? data.mapping : null;
}

function getMappingPath(data) {
  const mapping = getMappingNodes(data);
  let currentNode = data?.current_node;

  if (!mapping || !currentNode) {
    return [];
  }

  const path = [];
  const visited = new Set();

  while (currentNode && mapping[currentNode] && !visited.has(currentNode)) {
    visited.add(currentNode);
    const node = mapping[currentNode];
    path.push(node);
    currentNode = node?.parent;
  }

  return path.reverse();
}

function addCandidate(candidates, label, entries) {
  const turns = normalizeTurns(entries);
  if (!turns.length) {
    return;
  }

  const textLength = turns.reduce((total, turn) => total + turn.text.length, 0);
  candidates.push({
    label,
    turns,
    score: turns.length * 100000 + textLength
  });
}

function findConversationObjects(value, results = [], visited = new Set()) {
  if (!value || typeof value !== "object" || visited.has(value) || results.length > 20) {
    return results;
  }

  visited.add(value);

  if (
    isPlainObject(value) &&
    (isPlainObject(value.mapping) || Array.isArray(value.messages) || Array.isArray(value.linear_conversation))
  ) {
    results.push(value);
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      findConversationObjects(item, results, visited);
    }
    return results;
  }

  for (const item of Object.values(value)) {
    findConversationObjects(item, results, visited);
  }

  return results;
}

function parseJsonScript(text) {
  try {
    return JSON.parse(text);
  } catch (_error) {
    return null;
  }
}

function getPageStateConversations() {
  const conversations = [];
  const scripts = Array.from(document.querySelectorAll('script[type="application/json"], script#__NEXT_DATA__'));

  for (const script of scripts) {
    const data = parseJsonScript(script.textContent || "");
    if (data) {
      conversations.push(...findConversationObjects(data));
    }
  }

  return conversations;
}

function extractCandidatesFromConversation(data, source) {
  const candidates = [];

  addCandidate(candidates, `${source}:messages`, data?.messages);
  addCandidate(candidates, `${source}:linear_conversation`, data?.linear_conversation);
  addCandidate(candidates, `${source}:mapping_path`, getMappingPath(data));

  return candidates;
}

function chooseBestCandidate(candidates) {
  return candidates.sort((a, b) => b.score - a.score)[0] || null;
}

async function getBackendTurns(debug) {
  const conversation = await getBackendConversation();
  const candidates = extractCandidatesFromConversation(conversation, "backend-api");
  const best = chooseBestCandidate(candidates);

  debug.mappingNodes = Object.keys(conversation?.mapping || {}).length;
  debug.messagesArrayLength = Array.isArray(conversation?.messages) ? conversation.messages.length : 0;
  debug.paginationPages = conversation?.__tokenCounterPaginationPages || 0;
  debug.currentNode = conversation?.current_node || null;

  if (!best) {
    throw new Error("Backend conversation had no user/assistant turns");
  }

  return {
    source: "backend-api",
    turns: best.turns,
    debug: {
      ...debug,
      source: "backend-api",
      turnsExported: best.turns.length,
      candidate: best.label,
      contentTypes: summarizeContentTypes(best.turns)
    }
  };
}

function getPageStateTurns(debug) {
  const candidates = [];
  const conversations = getPageStateConversations();

  for (const conversation of conversations) {
    candidates.push(...extractCandidatesFromConversation(conversation, "page-state"));
  }

  const best = chooseBestCandidate(candidates);
  if (!best) {
    throw new Error("Page state had no user/assistant turns");
  }

  const conversation = conversations[0] || {};
  return {
    source: "page-state",
    turns: best.turns,
    debug: {
      ...debug,
      source: "page-state",
      turnsExported: best.turns.length,
      mappingNodes: Object.keys(conversation?.mapping || {}).length,
      messagesArrayLength: Array.isArray(conversation?.messages) ? conversation.messages.length : 0,
      currentNode: conversation?.current_node || null,
      candidate: best.label,
      contentTypes: summarizeContentTypes(best.turns),
      partial: true
    }
  };
}

async function collectConversationTurns() {
  const debug = createEmptyDebug();

  try {
    return await getBackendTurns(debug);
  } catch (error) {
    debug.fallbacks.push(`backend-api: ${error.message}`);
  }

  try {
    return getPageStateTurns(debug);
  } catch (error) {
    debug.fallbacks.push(`page-state: ${error.message}`);
  }

  return {
    source: "unavailable",
    turns: [],
    debug: {
      ...debug,
      source: "unavailable",
      turnsExported: 0,
      contentTypes: "none",
      partial: true
    }
  };
}

async function collectStats() {
  const tokenizer = await tokenizerPromise;
  if (!tokenizer) {
    return {
      ...createEmptyStats(),
      mode: "tokenizer unavailable"
    };
  }
  const conversation = await collectConversationTurns();

  const stats = {
    ready: conversation.source !== "unavailable",
    totalTokens: 0,
    userTokens: 0,
    assistantTokens: 0,
    totalWords: 0,
    userWords: 0,
    assistantWords: 0,
    messageCount: 0,
    mode:
      conversation.source === "backend-api"
        ? "backend-api · o200k_base"
        : conversation.source === "unavailable"
          ? "full conversation unavailable · retrying"
        : `${conversation.source} partial · o200k_base`,
    source: conversation.source,
    debug: conversation.debug,
    lastUpdated: Date.now()
  };

  for (const turn of conversation.turns) {
    const { role, text } = turn;
    const signature = `${role}\n${text}`;
    let cached = turnCache.get(signature);

    if (!cached) {
      const contentTokens = text ? tokenizer.countTokens(text) : 0;
      const wordCount = countWords(text);
      cached = {
        signature,
        role,
        totalTokens: contentTokens + TOKENS_PER_MESSAGE,
        wordCount
      };
      turnCache.set(signature, cached);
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
  badgeNodes.totalWords.textContent = `${formatCount(currentStats.totalWords)} words`;
  badgeNodes.userWords.textContent = `${formatCount(currentStats.userWords)} words`;
  badgeNodes.assistantWords.textContent = `${formatCount(currentStats.assistantWords)} words`;
  badgeNodes.messages.textContent = `${formatCount(currentStats.messageCount)} messages`;
  badgeNodes.mode.textContent = currentStats.mode || "loading tokenizer";
  badgeNodes.debug.textContent = currentStats.debug
    ? `Debug source: ${currentStats.debug.source} · Active turns: ${currentStats.debug.turnsExported} · Raw messages: ${currentStats.debug.messagesArrayLength} · Pages: ${currentStats.debug.paginationPages} · ${currentStats.debug.partial ? "PARTIAL" : "complete"} · Fallbacks: ${currentStats.debug.fallbacks?.length ? currentStats.debug.fallbacks.length : "none"}`
    : "Debug source: loading";
  badgeNodes.badge.title = currentStats.debug
    ? [
        `Debug source: ${currentStats.debug.source}`,
        `Active-branch turns: ${currentStats.debug.turnsExported}`,
        `Mapping nodes: ${currentStats.debug.mappingNodes}`,
        `Raw messages: ${currentStats.debug.messagesArrayLength}`,
        `Pagination pages: ${currentStats.debug.paginationPages}`,
        `Candidate: ${currentStats.debug.candidate || "none"}`,
        `Content types: ${currentStats.debug.contentTypes || "none"}`,
        `Completeness: ${currentStats.debug.partial ? "partial" : "complete"}`,
        `Current node: ${currentStats.debug.currentNode || "none"}`,
        `Fallbacks: ${currentStats.debug.fallbacks?.length ? currentStats.debug.fallbacks.join(" | ") : "none"}`
      ].join("\n")
    : "";
}

async function updateStats({ force = false } = {}) {
  if (updateInProgress) {
    pendingUpdate = true;
    pendingForceUpdate ||= force;
    return currentStats;
  }

  const requestedConversationId = getConversationId();
  if (!requestedConversationId) {
    return currentStats;
  }

  const now = Date.now();
  const lastAttempt = lastBackendAttempt.get(requestedConversationId) || 0;
  const nextAllowedAt = refreshPolicy.getNextAllowedAt({
    lastAttempt,
    rateLimitedUntil,
    force,
    autoIntervalMs: AUTO_REFRESH_INTERVAL_MS,
    manualIntervalMs: MANUAL_REFRESH_INTERVAL_MS
  });
  if (now < nextAllowedAt) {
    const cached = completeStatsCache.get(requestedConversationId);
    if (cached) {
      currentStats = {
        ...cached,
        source: "backend-cache",
        mode:
          now < rateLimitedUntil
            ? "cached backend · rate-limit cooldown"
            : "cached backend · waiting to refresh",
        debug: {
          ...cached.debug,
          source: "backend-cache"
        }
      };
      renderStats();
    }
    scheduleUpdate({ force, delay: nextAllowedAt - now });
    return currentStats;
  }

  updateInProgress = true;
  lastBackendAttempt.set(requestedConversationId, now);

  try {
    const nextStats = await collectStats();
    if (requestedConversationId === getConversationId()) {
      const backendFailed = refreshPolicy.hasBackendFailure(nextStats.debug);
      const rateLimited = refreshPolicy.hasRateLimitFailure(nextStats.debug);
      if (rateLimited) {
        rateLimitedUntil = Date.now() + RATE_LIMIT_BACKOFF_MS;
      }

      const cached = completeStatsCache.get(requestedConversationId);
      if (nextStats.source === "backend-api") {
        completeStatsCache.set(requestedConversationId, nextStats);
        currentStats = nextStats;
      } else if (backendFailed && cached) {
        currentStats = {
          ...cached,
          source: "backend-cache",
          mode: rateLimited
            ? "cached backend · rate-limit cooldown"
            : "cached backend · backend retry pending",
          debug: {
            ...cached.debug,
            source: "backend-cache",
            fallbacks: nextStats.debug.fallbacks
          }
        };
      } else {
        currentStats = nextStats;
      }
      renderStats();
      if (rateLimited) {
        scheduleUpdate({ delay: RATE_LIMIT_BACKOFF_MS });
      } else if (backendFailed) {
        scheduleUpdate({ delay: AUTO_REFRESH_INTERVAL_MS });
      }
    } else {
      pendingUpdate = true;
    }
  } finally {
    updateInProgress = false;

    if (pendingUpdate) {
      pendingUpdate = false;
      const forcePending = pendingForceUpdate;
      pendingForceUpdate = false;
      scheduleUpdate({ force: forcePending });
    }
  }

  return currentStats;
}

function scheduleUpdate({ force = false, delay = MUTATION_DEBOUNCE_MS } = {}) {
  pendingForceUpdate ||= force;
  if (updateTimer) {
    if (!force) {
      return;
    }
    window.clearTimeout(updateTimer);
    updateTimer = null;
  }

  const safeDelay = Math.max(0, Math.min(delay, 2_147_483_647));
  updateTimer = window.setTimeout(() => {
    updateTimer = null;
    const forceUpdate = pendingForceUpdate;
    pendingForceUpdate = false;
    void updateStats({ force: forceUpdate });
  }, safeDelay);
}

function scheduleNavigationUpdate() {
  if (!getConversationId()) {
    return;
  }
  scheduleUpdate({ force: true, delay: 0 });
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
      void updateStats({ force: true }).then(() => {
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

  const observer = new MutationObserver((mutations) => {
    const root = document.getElementById(ROOT_ID);
    const hasConversationMutation = mutations.some(
      (mutation) => !root || !root.contains(mutation.target)
    );
    if (hasConversationMutation) {
      scheduleUpdate();
    }
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true
  });

  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", syncTheme);
  window.addEventListener("popstate", scheduleNavigationUpdate);
  if (!window.__tokenCounterHistoryPatched) {
    window.__tokenCounterHistoryPatched = true;
    for (const methodName of ["pushState", "replaceState"]) {
      const original = history[methodName];
      history[methodName] = function tokenCounterHistoryMethod(...args) {
        const result = original.apply(this, args);
        scheduleNavigationUpdate();
        return result;
      };
    }
  }
  window.addEventListener("load", scheduleUpdate);
  document.addEventListener("visibilitychange", scheduleUpdate);

  scheduleUpdate({ force: true, delay: 0 });
}

void installObservers();
