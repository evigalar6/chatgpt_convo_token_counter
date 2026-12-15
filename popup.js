const dashboard = globalThis.__orbitDashboard.create();
document.querySelector("main").append(dashboard.root);
dashboard.root.querySelector("#tc-badge").insertAdjacentHTML("beforeend", `
  <label>Floating badge <input type="checkbox" role="switch" id="badgeToggle" disabled></label>`);
const toggle = document.getElementById("badgeToggle");
const statusNode = dashboard.root.querySelector("[data-tc-mode]");
dashboard.render();

async function refreshPopup() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !/^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(tab.url)) {
      statusNode.textContent = "Open a ChatGPT tab to see conversation totals.";
      return;
    }
    const request = type => chrome.tabs.sendMessage(tab.id, { type });
    const snapshot = await request("getStats");
    dashboard.render(snapshot);
    toggle.checked = snapshot.badgeVisible;
    toggle.disabled = false;
    dashboard.render(await request("refreshStats"));
  } catch {
    statusNode.textContent = "Reload the ChatGPT tab to reconnect the counter.";
  }
}

toggle.addEventListener("change", async () => {
  toggle.disabled = true;
  try {
    // Every open tab already observes sync storage changes.
    await chrome.storage.sync.set({ badgeVisible: toggle.checked });
  } catch {
    toggle.checked = !toggle.checked;
    statusNode.textContent = "Could not save badge visibility. Try again.";
  } finally {
    toggle.disabled = false;
  }
});

void refreshPopup();
