const totalNode = document.getElementById("totalTokens");
const userNode = document.getElementById("userTokens");
const assistantNode = document.getElementById("assistantTokens");
const statusNode = document.getElementById("statusLine");
const badgeToggle = document.getElementById("badgeToggle");

function formatCount(value) {
  return new Intl.NumberFormat().format(value || 0);
}

function setStats(stats) {
  totalNode.textContent = formatCount(stats?.totalTokens);
  userNode.textContent = formatCount(stats?.userTokens);
  assistantNode.textContent = formatCount(stats?.assistantTokens);
}

function setStatus(text) {
  statusNode.textContent = text;
}

function getActiveChatTab() {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab?.id || !tab.url) {
        resolve(null);
        return;
      }

      const supported =
        tab.url.startsWith("https://chatgpt.com/") ||
        tab.url.startsWith("https://chat.openai.com/");
      resolve(supported ? tab : null);
    });
  });
}

function sendToTab(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      resolve(response);
    });
  });
}

async function refreshPopup() {
  const tab = await getActiveChatTab();
  if (!tab) {
    setStats(null);
    badgeToggle.checked = true;
    badgeToggle.disabled = true;
    setStatus("Open a ChatGPT conversation tab to read token totals.");
    return;
  }

  badgeToggle.disabled = false;

  try {
    const stats = await sendToTab(tab.id, { type: "refreshStats" });
    badgeToggle.checked = Boolean(stats?.badgeVisible);
    setStats(stats);
    setStatus(`${formatCount(stats?.messageCount)} visible messages counted with ${stats?.mode || "tokenizer"}.`);
  } catch (error) {
    setStats(null);
    setStatus("Reload the ChatGPT tab once so the content script can attach.");
  }
}

badgeToggle.addEventListener("change", async () => {
  chrome.storage.sync.set({ badgeVisible: badgeToggle.checked });

  const tab = await getActiveChatTab();
  if (!tab) {
    return;
  }

  try {
    await sendToTab(tab.id, {
      type: "setVisibility",
      visible: badgeToggle.checked
    });
  } catch (_error) {
    setStatus("Visibility was saved. Reload ChatGPT if the badge does not update yet.");
  }
});

void refreshPopup();
