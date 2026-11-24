# English Tools (Chrome extension, MV3)

Learn English anywhere. On **any website**, select text and click the small red English Tools icon to get the
meaning, an example and the Bangla translation (plus idioms / phrasal verbs with a Gemini key).
On **YouTube** you also get the synced, clickable transcript, multi-line selection and the audio backup.

## Load it in Chrome
1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and select the `extension/` folder.
3. Pin the extension and **reload any YouTube tabs that were already open**.
4. Open a video (`youtube.com/watch?v=…`). A floating frosted-glass panel appears over the recommendations column
   (`position: fixed`; the video and page layout are never resized).
   - **Drag** it by its title bar; the position is remembered. **Pin** locks the position.
   - **—** minimizes it to a round logo icon in the top-right corner; click the icon to restore it at its last position.
   - **✕** hides it until the next video, or until you click the toolbar icon.
5. Word meanings and Bangla translation work **without any key**. For idiom / phrasal-verb extraction in sentences:
   ⚙ → paste a free Gemini key → **Save** → **Test connection**.

## Using it on any website
- **Select text** (2+ characters) → a small round logo icon appears next to it. Nothing happens until you **click it**
  (normal selecting and copying are never affected). Clicking opens the panel on the **P (Prompt)** tab and explains it.
- **P tab:** paste or type text and press **Enter** (Shift+Enter = new line) or **Explain**. Results stack up as cards
  (this session's history). Words and sentences can be saved.
- **Toolbar icon:** opens the panel on the current page (or minimizes it). On non-YouTube pages, × removes the panel.
- **V tab:** all saved words from every site, each with a small source tag (YouTube, Wikipedia, bbc.com, …).
- Limits: the icon is not shown inside embedded frames, and on pages that block selecting text — paste into P instead.

## How to use (YouTube)
- The **current line** is shown large at the top, and the full transcript scrolls below with the active line highlighted.
  Moving the mouse over either one pauses the auto-update/auto-scroll so you can read and select.
- **Click a line** (or its timestamp) to jump the video there.
- **Select text** → **Look up**.
  1–3 words = word/phrase card (meaning, example, Bangla).
  4+ words = sentence card (simple meaning, Bangla, and its phrasal verbs, idioms and vocabulary).
- **Save** adds an item to the **Vocabulary** tab (search, delete, **Export CSV**; UTF-8, opens in Excel with Bangla intact).

## How captions are read
Only the active YouTube tab's own captions are used. Nothing else is scraped.
1. `content/bridge.js` runs in the page and reads the caption track list from the YouTube player
   (`movie_player.getPlayerResponse()`). It picks English manual captions first, then English auto-generated, then any other track.
2. `content/content.js` fetches that track (`fmt=json3`) from youtube.com and parses it with `lib/captions.js`.
3. YouTube often returns an **empty** file for that direct request now. In that case the extension reuses the
   caption file **the player itself downloaded** (seen via the page's resource-timing list, filtered to the current video id so ad captions are ignored).
   If the player hasn't loaded captions yet, the panel asks you to **turn on CC once**. The transcript then appears automatically.
   The extension does not generate tokens or get around any protection. It reads what the player already fetched for you.
4. Playback time is sent to the panel over a port (`timeupdate`). Seeking sets `video.currentTime`.

## Lookups
- **Words / short phrases (no key):** meaning + example from the Free Dictionary API (dictionaryapi.dev),
  Bangla from MyMemory (mymemory.translated.net, anonymous limit ~5000 characters/day).
  If the dictionary has no entry and a Gemini key is set, the AI explains it instead.
- **Sentences:** without a key → Bangla translation (MyMemory) and a note that a key enables idiom extraction.
  With a key → AI meaning, Bangla, and the phrasal verbs / idioms / vocabulary list.
- The selected text is sent to these services to look it up.

## AI provider (only needed for idiom extraction)
- Default: **Google Gemini (free tier)**, model `gemini-3.5-flash-lite`. Get a free key at https://aistudio.google.com/apikey.
  The free tier has rate limits; if you see "Rate limit", wait a minute.
- **Anthropic (Claude)** (paid): model `claude-opus-5-5` with low effort, or `claude-haiku-5-5` (cheaper).
- Also available: **OpenAI-compatible** (OpenAI or another service via Base URL; the model name is required).
- To add a provider, create a module in `extension/lib/providers/` and register it in `index.js`.
- Every lookup is cached in `chrome.storage.local` (by normalized word/sentence), so the same lookup is never requested twice.
  You can clear the cache in Settings.
- Errors are shown clearly: no API key, rejected key, rate limit, network failure/timeout, unreadable reply, model refusal.

## Your data
The API key, vocabulary list and cache are stored **only in this browser profile** (`chrome.storage.local`).
They are not synced and are deleted if you remove the extension. Export to CSV to keep a copy.

## Coming soon (UI stubs only, disabled)
Loop/replay a sentence · Bangla under each line · highlight advanced words · pronunciation (TTS) · daily review quiz.

## Files
```
extension/
  manifest.json            MV3 manifest
  background.js            opens the side panel on icon click
  content/bridge.js        page (MAIN world): player caption list + player-loaded caption URLs
  content/content.js       loads/parses captions, sends time, handles seek, "Turn on CC"
  content/overlay.js       floating glass panel (any site): T/V/P bar, drag, pin, minimize, close, round icon
  content/selection.js     tiny all-sites script: selection → logo icon → hand text to the panel
  lib/providers/free.js    Free Dictionary + MyMemory (no key)
  icons/logo.svg           logo (toolbar PNGs are rendered from it)
  lib/captions.js          json3/XML parsing, track choice, active-cue search
  lib/util.js              cache keys, selection type, JSON extraction, validation, CSV
  lib/storage.js           settings, cache, vocabulary (chrome.storage.local)
  lib/lookup.js            prompts; cache → provider → validate
  lib/providers/           anthropic.js, openai.js, errors.js, index.js (registry)
  lib/base.css             shared styles (light/dark)
  sidepanel/               panel UI
  options/                 settings page
  icons/
tests/
  unit.test.mjs            node --test tests/unit.test.mjs
  harness.html             panel UI with a mocked chrome API (python -m http.server 8765 → /tests/harness.html)
```

## Security
- **API key:** read only by the background service worker (`lib/lookup-service.js`), which makes every
  network call (Gemini / Claude / OpenAI-compatible, Free Dictionary, MyMemory). The panel and settings
  pages talk to it over a runtime port; content scripts and YouTube's page never see the key.
  The background accepts ports only from this extension's own pages.
- **CSP:** `script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'` — no inline or remote scripts,
  no `eval` / `new Function` anywhere.
- **Sanitizing:** text sent to APIs is stripped of HTML/control characters and capped at 500 characters;
  API responses are cleaned the same way and are only ever displayed with `textContent`.
  CSV export guards against spreadsheet formula injection.
- **Permissions:** `storage` + YouTube + Gemini + Free Dictionary + MyMemory. Claude, OpenAI and custom
  Base URLs are *optional* and only requested when you choose them in Settings.
- **Web-accessible resources:** only `sidepanel/sidepanel.html` and `icons/logo.svg`, on youtube.com only.
- **Caption fetching:** only `https://www.youtube.com/api/timedtext` URLs are ever fetched.
- **Rate limit:** max 10 lookups/minute and 100/hour (cached answers don't count).

## Audio backup (only when needed)
YouTube's auto-generated captions censor swear words as `[ __ ]` (and sometimes drop them), and some
videos have no captions at all. The audio backup fixes that, using a Google Gemini key:
- **Censored captions** → only the lines containing `[ __ ]` are re-heard from the audio and replaced with
  the exact spoken words (🎧 mark; the tooltip shows what YouTube's caption said).
- **No captions** → the transcript is built from the audio while the video plays (new lines about every 20 s).
- It is **off** otherwise, and switches itself off once every censored line is fixed.
- How: the content script records the sound of the playing `<video>` element (`captureStream` +
  `MediaRecorder`, ~20 s WebM/Opus clips, ~80 KB). Nothing is downloaded; ads, pauses and seeks are skipped.
  The background sends each clip to Gemini (`generateContent`, inline `audio/webm`).
- Gemini is told to write every word verbatim (no censoring) and to write `[unclear]` instead of guessing.
- Results are cached per video. Own limit: 6 clips/minute, 150/hour. Turn it off in Settings → Audio backup.
- Limits: works only while the video plays; words YouTube dropped without a `[ __ ]` mark can't be detected
  in caption mode; DRM-protected videos (e.g. purchased movies) can't be captured.
