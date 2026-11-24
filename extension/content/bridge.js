// Runs in the page's MAIN world so it can read the player's own data.
// It only reads data the YouTube player already holds for the current tab:
//   1. the caption track list from the player response
//   2. the URLs of caption files the player itself downloaded (when CC is on)
// It never generates tokens or calls any other site.
(() => {
  'use strict';
  const SRC = 'ytet-bridge';

  function getPlayerData() {
    const player = document.getElementById('movie_player');
    let resp = null;
    try { resp = player && player.getPlayerResponse ? player.getPlayerResponse() : null; } catch {}
    if (!resp) resp = window.ytInitialPlayerResponse || null;
    const details = (resp && resp.videoDetails) || {};
    const list = resp && resp.captions && resp.captions.playerCaptionsTracklistRenderer;
    const tracks = ((list && list.captionTracks) || []).map((t) => ({
      baseUrl: t.baseUrl,
      lang: t.languageCode || '',
      kind: t.kind || '',
      name: (t.name && (t.name.simpleText || (t.name.runs || []).map((r) => r.text).join(''))) || t.languageCode
    }));
    return {
      videoId: details.videoId || null,
      title: details.title || '',
      isAd: !!(player && player.classList && player.classList.contains('ad-showing')),
      tracks
    };
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'ytet-content') return;
    if (e.data.type === 'getPlayerData') {
      window.postMessage({ source: SRC, type: 'playerData', id: e.data.id, data: getPlayerData() }, '*');
    }
  });

  // Watch for caption files the player loads itself (e.g. when the user turns on CC).
  const report = (url) => {
    if (typeof url === 'string' && url.includes('/api/timedtext')) {
      window.postMessage({ source: SRC, type: 'timedtext', url }, '*');
    }
  };
  try {
    new PerformanceObserver((list) => list.getEntries().forEach((en) => report(en.name)))
      .observe({ type: 'resource', buffered: true });
  } catch {}
})();
