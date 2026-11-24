// The panel now floats inside the YouTube page. The toolbar icon toggles it
// (open ↔ minimized). Turn off the old "open side panel on click" behaviour,
// otherwise Chrome keeps opening the side panel and onClicked never fires.
const init = () =>
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});

chrome.runtime.onInstalled.addListener(init);
chrome.runtime.onStartup.addListener(init);
init();

chrome.action.onClicked.addListener(async (tab) => {
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'toggleOverlay' });
  } catch {
    // Not a YouTube tab, or the tab was open before the extension loaded (needs a reload).
  }
});
