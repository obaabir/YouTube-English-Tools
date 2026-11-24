// Isolated-world content script on youtube.com.
// Loads the current video's captions and streams them + playback time to the side panel.
(() => {
  'use strict';
  const C = globalThis.YTETCaptions;
  const ports = new Set();
  const seenCaptionUrls = new Map(); // videoId -> [urls the player itself loaded]
  let state = { status: 'idle', videoId: null, title: '', track: null, cues: [], message: '' };
  let loadToken = 0;
  let stale = true;

  // ---------- messaging helpers ----------
  const post = (msg) => ports.forEach((p) => { try { p.postMessage(msg); } catch {} });
  function setState(patch) {
    state = { ...state, ...patch };
    post({ type: 'state', state });
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const currentVideoId = () =>
    location.pathname === '/watch' ? new URL(location.href).searchParams.get('v') : null;

  // ---------- bridge (MAIN world) ----------
  let reqId = 0;
  const pending = new Map();
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'ytet-bridge') return;
    const d = e.data;
    if (d.type === 'playerData' && pending.has(d.id)) {
      pending.get(d.id)(d.data);
      pending.delete(d.id);
    } else if (d.type === 'timedtext') {
      onPlayerCaptionUrl(d.url);
    }
  });
  function getPlayerData() {
    return new Promise((resolve) => {
      const id = ++reqId;
      pending.set(id, resolve);
      window.postMessage({ source: 'ytet-content', type: 'getPlayerData', id }, '*');
      setTimeout(() => { if (pending.delete(id)) resolve(null); }, 1500);
    });
  }

  // Only YouTube's own caption endpoint is ever fetched (the page could post a fake URL otherwise).
  function isCaptionUrl(url) {
    try {
      const u = new URL(url, location.origin);
      return u.protocol === 'https:' && /^(www\.)?youtube\.com$/.test(u.hostname) && u.pathname === '/api/timedtext';
    } catch {
      return false;
    }
  }

  function onPlayerCaptionUrl(url) {
    if (typeof url !== 'string' || url.length > 4000 || !isCaptionUrl(url)) return;
    let vid;
    try { vid = new URL(url, location.origin).searchParams.get('v'); } catch { return; }
    if (!vid || !/^[\w-]{6,20}$/.test(vid)) return;
    const list = seenCaptionUrls.get(vid) || [];
    if (!list.includes(url)) list.push(url);
    seenCaptionUrls.set(vid, list);
    // Captions were waiting on the player (user turned on CC) → try again now.
    if (vid === state.videoId && state.status === 'needs_cc' && ports.size) load();
  }

  // Best caption URL the player itself requested for this video (ads have other ids).
  function playerUrlFor(videoId) {
    const list = (seenCaptionUrls.get(videoId) || []).map((u) => new URL(u, location.origin));
    const score = (u) => (u.searchParams.has('pot') ? 2 : 0) + (u.searchParams.has('tlang') ? 0 : 1);
    list.sort((a, b) => score(b) - score(a));
    return list[0] ? list[0].toString() : null;
  }

  async function fetchCues(url) {
    if (!isCaptionUrl(url)) throw new Error('Unexpected caption address');
    const u = new URL(url, location.origin);
    u.searchParams.set('fmt', 'json3');
    const res = await fetch(u.toString(), { credentials: 'include' });
    if (!res.ok) throw new Error(`Caption request failed (HTTP ${res.status})`);
    return C.parseCaptions(await res.text());
  }

  // ---------- main loader ----------
  async function load() {
    const token = ++loadToken;
    stale = false;
    const vid = currentVideoId();
    if (!vid) {
      setState({ status: 'not_watch', videoId: null, title: '', track: null, cues: [], message: '' });
      return;
    }
    setState({ status: 'loading', videoId: vid, title: '', track: null, cues: [], message: '' });

    // After SPA navigation the player can take a moment to switch to the new video.
    let data = null;
    for (let i = 0; i < 12; i++) {
      data = await getPlayerData();
      if (token !== loadToken) return;
      if (data && data.videoId === vid) break;
      await sleep(500);
    }
    if (!data || data.videoId !== vid) {
      setState({ status: 'error', message: 'Could not read the YouTube player. Try reloading the page.' });
      return;
    }
    const base = { title: data.title };
    if (!data.tracks.length) {
      setState({ ...base, status: 'no_captions', message: 'No captions available for this video.' });
      return;
    }
    const track = C.pickTrack(data.tracks);
    const trackInfo = { name: track.name, lang: track.lang, kind: track.kind };

    try {
      // 1) The track URL from the player response.
      let cues = await fetchCues(track.baseUrl);
      // 2) If YouTube returned nothing, reuse the caption file the player itself loaded.
      if (!cues.length) {
        const own = playerUrlFor(vid);
        if (own) cues = await fetchCues(own);
      }
      if (token !== loadToken) return;
      if (!cues.length) {
        setState({
          ...base, track: trackInfo, status: 'needs_cc',
          message: 'YouTube only sends captions after subtitles (CC) are turned on. Click “Turn on CC” below (or press C on the video). If an ad is playing, wait until it ends. Still nothing? Reload the YouTube page.'
        });
        return;
      }
      setState({ ...base, track: trackInfo, status: 'ready', cues, message: '' });
    } catch (err) {
      if (token !== loadToken) return;
      setState({ ...base, status: 'error', message: `Could not load captions: ${err.message}` });
    }
  }

  // ---------- playback time ----------
  const mainVideo = () =>
    document.querySelector('#movie_player video.html5-main-video') || document.querySelector('#movie_player video');
  const sendTime = (e) => {
    if (!ports.size) return;
    const v = mainVideo();
    if (!v || (e && e.target !== v)) return;
    post({ type: 'time', t: v.currentTime, paused: v.paused });
  };
  ['timeupdate', 'seeked', 'play', 'pause'].forEach((ev) => document.addEventListener(ev, sendTime, true));

  // ---------- "Turn on CC" button in the panel ----------
  // Presses the player's own CC button, the same as the user clicking it.
  // If CC is already on, switch it off and on again so the player loads the captions.
  async function enableCC() {
    const btn = document.querySelector('#movie_player .ytp-subtitles-button');
    if (!btn) return;
    if (btn.getAttribute('aria-pressed') === 'true') {
      btn.click();
      await sleep(400);
    }
    btn.click();
    // The player's caption request is picked up by onPlayerCaptionUrl → load().
    await sleep(4000);
    if (state.status === 'needs_cc' && ports.size) load();
  }

  // ---------- audio backup ----------
  // Switched on by the panel's 🎧 toggle (used for videos without captions, or censored "[ __ ]" lines).
  // Records the sound of the playing video element itself in ~20 s WebM/Opus clips and hands
  // each clip to the panel. Nothing is downloaded; ads, pauses and seeks are skipped.
  const CHUNK_MS = 20000;
  const audio = { on: false, rec: null, meta: null, timer: null, stream: null, streamEl: null };
  const isAd = () => {
    const p = document.getElementById('movie_player');
    return !!(p && p.classList.contains('ad-showing'));
  };
  function audioStream(v) {
    if (audio.streamEl !== v || !audio.stream || !audio.stream.active) {
      audio.stream = v.captureStream ? v.captureStream() : null;
      audio.streamEl = v;
    }
    return audio.stream;
  }
  const blobToBase64 = (blob) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
  function startChunk() {
    const v = mainVideo();
    if (!audio.on || audio.rec || !v || v.paused || v.ended || isAd() || !ports.size) return;
    let track;
    try {
      const s = audioStream(v);
      track = s && s.getAudioTracks().find((t) => t.readyState === 'live');
    } catch {
      track = null;
    }
    // The audio track can appear a moment after playback starts (fresh page, after an ad, new video):
    // retry for ~15 s before giving up. Capture comes from the video itself, so speakers vs
    // headphones (or none) makes no difference.
    if (!track && typeof MediaRecorder !== 'undefined' && (audio.noTrack || 0) < 10) {
      audio.noTrack = (audio.noTrack || 0) + 1;
      audio.stream = null; // ask the video for a fresh stream next time
      clearTimeout(audio.retry);
      audio.retry = setTimeout(startChunk, 1500);
      return;
    }
    if (!track || typeof MediaRecorder === 'undefined') {
      audio.noTrack = 0;
      post({ type: 'audioError', message: 'This video\'s sound cannot be captured.' });
      audio.on = false;
      return;
    }
    const parts = [];
    let rec;
    try {
      rec = new MediaRecorder(new MediaStream([track]), { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 32000 });
    } catch {
      post({ type: 'audioError', message: 'Audio recording is not supported here.' });
      audio.on = false;
      return;
    }
    const meta = { t0: v.currentTime, t1: v.currentTime, wall0: performance.now(), discard: false, videoId: state.videoId };
    rec.ondataavailable = (e) => { if (e.data && e.data.size) parts.push(e.data); };
    rec.onstop = async () => {
      const secs = (performance.now() - meta.wall0) / 1000;
      if (!meta.discard && secs >= 2 && meta.t1 > meta.t0 && meta.videoId === state.videoId) {
        try {
          const data = await blobToBase64(new Blob(parts, { type: 'audio/webm' }));
          post({ type: 'audioChunk', videoId: meta.videoId, t0: meta.t0, t1: meta.t1, secs, mime: 'audio/webm', data });
        } catch {}
      }
      startChunk(); // continue with the next clip if still playing
    };
    audio.noTrack = 0;
    audio.rec = rec;
    audio.meta = meta;
    rec.start();
    audio.timer = setTimeout(() => stopChunk(false), CHUNK_MS);
  }
  function stopChunk(discard) {
    clearTimeout(audio.timer);
    const rec = audio.rec;
    if (!rec) return;
    const v = mainVideo();
    audio.meta.t1 = v ? v.currentTime : audio.meta.t0;
    audio.meta.discard = discard || isAd();
    audio.rec = null;
    try { rec.stop(); } catch {}
  }
  function setAudio(on) {
    audio.on = !!on;
    if (!audio.on) { clearTimeout(audio.retry); audio.noTrack = 0; }
    if (audio.on) startChunk(); else stopChunk(false);
  }
  document.addEventListener('play', (e) => { if (e.target === mainVideo()) startChunk(); }, true);
  document.addEventListener('pause', (e) => { if (e.target === mainVideo()) stopChunk(false); }, true);
  document.addEventListener('ended', (e) => { if (e.target === mainVideo()) stopChunk(false); }, true);
  document.addEventListener('seeking', (e) => { if (e.target === mainVideo()) stopChunk(true); }, true);
  document.addEventListener('seeked', (e) => { if (e.target === mainVideo()) startChunk(); }, true);

  // ---------- navigation (YouTube is a single-page app) ----------
  document.addEventListener('yt-navigate-finish', () => {
    stopChunk(true);
    if (ports.size) load(); else stale = true;
  });

  // ---------- side panel connection ----------
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'ytet-panel') return;
    ports.add(port);
    port.onDisconnect.addListener(() => ports.delete(port));
    port.onMessage.addListener((msg) => {
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'seek') {
        const v = mainVideo();
        if (v && Number.isFinite(msg.t) && msg.t >= 0) v.currentTime = msg.t;
      } else if (msg.type === 'reload') {
        load();
      } else if (msg.type === 'enableCC') {
        enableCC();
      } else if (msg.type === 'audio') {
        setAudio(msg.on === true);
      }
    });
    port.onDisconnect.addListener(() => { if (!ports.size) setAudio(false); });
    if (stale || state.videoId !== currentVideoId() || state.status === 'error') load();
    else port.postMessage({ type: 'state', state });
    sendTime();
  });
})();
