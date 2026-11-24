// Runs before first paint: switch the panel into overlay (in-page, glass) mode.
(() => {
  const p = new URLSearchParams(location.search);
  if (p.has('overlay')) {
    document.documentElement.classList.add('overlay');
    document.documentElement.dataset.theme = p.get('theme') === 'dark' ? 'dark' : 'light';
  }
  // 'yt' = YouTube watch page (transcript), 'web' = any other site (Prompt first, no transcript).
  if (p.get('site') === 'web') document.documentElement.dataset.site = 'web';
})();
