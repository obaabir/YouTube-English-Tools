// The panel floats inside the YouTube page. The toolbar icon toggles it
// (open ↔ minimized). Turn off the old "open side panel on click" behaviour,
// otherwise Chrome keeps opening the side panel and onClicked never fires.
function init() {
  try {
    const p = chrome.sidePanel && chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
    if (p && p.catch) p.catch(() => {});
  } catch {
    // No side panel configured: nothing to turn off.
  }
}

chrome.runtime.onInstalled.addListener(init);
chrome.runtime.onStartup.addListener(init);
init();

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || !tab.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'toggleOverlay' });
  } catch {
    // Not a YouTube tab, or the tab was open before the extension loaded (needs a reload).
  }
});
