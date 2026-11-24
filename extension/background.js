// Background service worker (ES module).
// • Toolbar icon toggles the floating panel on YouTube.
// • The ONLY place that reads the API key and calls external APIs (see lib/lookup-service.js).
import { servePort } from './lib/lookup-service.js';

const EXT_ORIGIN = chrome.runtime.getURL('');

// Lookups: accept ports only from this extension's own pages (panel iframe, settings page).
// Content scripts and web pages are rejected: their sender.url is a website, not our origin.
chrome.runtime.onConnect.addListener((port) => {
  const s = port.sender || {};
  const trusted = port.name === 'ytet-lookup' && s.id === chrome.runtime.id &&
    typeof s.url === 'string' && s.url.startsWith(EXT_ORIGIN);
  if (!trusted) { port.disconnect(); return; }
  servePort(port);
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || !tab.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'toggleOverlay' });
  } catch {
    // Not a YouTube tab, or the tab was open before the extension loaded (needs a reload).
  }
});
