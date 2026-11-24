// Runs before first paint: switch the panel into overlay (in-page, glass) mode.
(() => {
  const p = new URLSearchParams(location.search);
  if (p.has('overlay')) {
    document.documentElement.classList.add('overlay');
    document.documentElement.dataset.theme = p.get('theme') === 'dark' ? 'dark' : 'light';
  }
})();
