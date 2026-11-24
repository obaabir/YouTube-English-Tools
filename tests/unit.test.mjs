// Run: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  normalizeKey, classifySelection, extractJson, validateWord, validateSentence, toCsv, formatTime
} from '../extension/lib/util.js';

const require = createRequire(import.meta.url);
const C = require('../extension/lib/captions.js');

// Shape copied from a real auto-generated (asr) json3 response.
const ASR = {
  events: [
    { tStartMs: 0, dDurationMs: 192959, id: 1, wpWinPosId: 1, wsWinStyleId: 1 },
    { tStartMs: 400, dDurationMs: 3680, wWinId: 1, segs: [{ utf8: "Don't" }, { utf8: ' say,', tOffsetMs: 200 }, { utf8: ' "Sorry,', tOffsetMs: 520 }, { utf8: " I'm", tOffsetMs: 840 }, { utf8: ' late."', tOffsetMs: 960 }] },
    { tStartMs: 2350, dDurationMs: 1730, wWinId: 1, aAppend: 1, segs: [{ utf8: '\n' }] },
    { tStartMs: 2360, dDurationMs: 3680, wWinId: 1, segs: [{ utf8: '"Thanks' }, { utf8: ' for', tOffsetMs: 360 }, { utf8: ' waiting."', tOffsetMs: 480 }] },
    { tStartMs: 4080, dDurationMs: 4240, wWinId: 1, segs: [{ utf8: 'Let' }, { utf8: ' me' }, { utf8: ' look' }, { utf8: ' into' }, { utf8: ' it.' }] }
  ]
};

test('json3 (auto-generated): skips empty/newline events, fixes overlaps', () => {
  const cues = C.parseJson3(ASR);
  assert.deepEqual(cues.map((c) => c.text), [`Don't say, "Sorry, I'm late."`, '"Thanks for waiting."', 'Let me look into it.']);
  assert.equal(cues[0].start, 0.4);
  assert.equal(cues[0].end, 2.36); // clipped to next cue start
  assert.equal(cues[2].end, 8.32);
});

test('parseCaptions handles json, xml, empty', () => {
  assert.equal(C.parseCaptions('').length, 0);
  assert.equal(C.parseCaptions('   ').length, 0);
  assert.equal(C.parseCaptions(JSON.stringify(ASR)).length, 3);
  const xml = '<?xml version="1.0"?><transcript><text start="1.5" dur="2">It&#39;s &amp; done</text><text start="4" dur="1">bye &quot;now&quot;</text></transcript>';
  const cues = C.parseCaptions(xml);
  assert.deepEqual(cues.map((c) => c.text), ["It's & done", 'bye "now"']);
  assert.equal(cues[0].start, 1.5);
  const srv3 = '<timedtext><body><p t="1000" d="1500">Hello <s>world</s></p></body></timedtext>';
  assert.equal(C.parseCaptions(srv3)[0].text, 'Hello world');
});

test('pickTrack prefers English manual, then English auto', () => {
  const t = [{ lang: 'bn', kind: '' }, { lang: 'en', kind: 'asr' }, { lang: 'en-GB', kind: '' }];
  assert.equal(C.pickTrack(t).lang, 'en-GB');
  assert.equal(C.pickTrack(t.slice(0, 2)).lang, 'en');
  assert.equal(C.pickTrack([{ lang: 'fr', kind: 'asr' }]).lang, 'fr');
  assert.equal(C.pickTrack([]), null);
});

test('cueIndexAt finds the active cue', () => {
  const cues = C.parseJson3(ASR);
  assert.equal(C.cueIndexAt(cues, 0.1), -1);
  assert.equal(C.cueIndexAt(cues, 1), 0);
  assert.equal(C.cueIndexAt(cues, 2.36), 1);
  assert.equal(C.cueIndexAt(cues, 5), 2);
  assert.equal(C.cueIndexAt(cues, 50), -1); // long after last cue
});

test('classifySelection: 1–3 words = word, 4+ = sentence', () => {
  assert.equal(classifySelection('  hello, '), 'word');
  assert.equal(classifySelection('give up'), 'word');
  assert.equal(classifySelection('Let me look into it.'), 'sentence');
  assert.equal(classifySelection('...'), null);
  assert.equal(classifySelection(''), null);
});

test('normalizeKey makes stable cache keys', () => {
  assert.equal(normalizeKey('  Hello,  World!  '), 'hello,  world'.replace(/\s+/g, ' '));
  assert.equal(normalizeKey('“Don’t”'), "don't");
  assert.equal(normalizeKey('Give UP'), normalizeKey('give up.'));
});

test('extractJson tolerates fences and chatter', () => {
  assert.deepEqual(extractJson('```json\n{"a": 1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Sure! {"a": {"b": 2}} hope it helps'), { a: { b: 2 } });
  assert.throws(() => extractJson('no json here'));
});

test('validateWord / validateSentence normalise model output', () => {
  const w = validateWord({ meaning: ' to stop trying ', example: 'Never give up.', bangla: 'হাল ছেড়ে দেওয়া' }, 'give up');
  assert.equal(w.term, 'give up');
  assert.equal(w.meaning, 'to stop trying');
  assert.throws(() => validateWord({}, 'x'));

  const s = validateSentence({
    meaning: 'm', bangla: 'b',
    items: [{ term: 'look into', type: 'Phrasal Verb', explanation: 'investigate' }, { term: '', type: 'idiom' }, { term: 'late', type: 'weird' }]
  });
  assert.equal(s.items.length, 2);
  assert.equal(s.items[0].type, 'phrasal verb');
  assert.equal(s.items[1].type, 'vocabulary');
  assert.deepEqual(validateSentence({ meaning: 'm' }).items, []);
});

test('toCsv escapes and keeps Bangla', () => {
  const csv = toCsv([{ a: 'x, "y"', b: 'বাংলা\nline' }], [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }]);
  assert.ok(csv.startsWith('﻿A,B\r\n'));
  assert.ok(csv.includes('"x, ""y"""'));
  assert.ok(csv.includes('"বাংলা\nline"'));
});

test('formatTime', () => {
  assert.equal(formatTime(5), '0:05');
  assert.equal(formatTime(125.9), '2:05');
  assert.equal(formatTime(3725), '1:02:05');
});

// ---------- free (key-less) providers ----------
import { parseDictionary, parseMyMemory } from '../extension/lib/providers/free.js';

test('parseDictionary picks first definition and an example', () => {
  // Shape from a real api.dictionaryapi.dev response.
  const data = [{ word: 'waiting', meanings: [
    { partOfSpeech: 'verb', definitions: [
      { definition: 'To delay movement or action until the arrival of.' },
      { definition: 'To remain in readiness.', example: 'Wait here until your car arrives.' }] },
    { partOfSpeech: 'noun', definitions: [{ definition: 'The act of staying.', example: 'The waiting was long.' }] }
  ] }];
  assert.deepEqual(parseDictionary(data, 'waiting'), {
    term: 'waiting', partOfSpeech: 'verb',
    meaning: 'To delay movement or action until the arrival of.', example: 'Wait here until your car arrives.'
  });
  assert.equal(parseDictionary({ title: 'No Definitions Found' }, 'x'), null);
  assert.equal(parseDictionary([], 'x'), null);
});

test('parseMyMemory returns Bangla, flags quota and errors', () => {
  assert.equal(parseMyMemory(200, { responseStatus: 200, responseData: { translatedText: 'অপেক্ষা করার জন্য ধন্যবাদ' } }),
    'অপেক্ষা করার জন্য ধন্যবাদ');
  assert.equal(parseMyMemory(200, { responseStatus: 200, responseData: { translatedText: 'it&#39;s &amp; ok' } }), "it's & ok");
  assert.throws(() => parseMyMemory(200, { responseStatus: 200, quotaFinished: true, responseData: { translatedText: 'x' } }),
    (e) => e.code === 'RATE_LIMIT');
  assert.throws(() => parseMyMemory(200, { responseStatus: 200, responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS' } }),
    (e) => e.code === 'RATE_LIMIT');
  assert.throws(() => parseMyMemory(500, null), (e) => e.code === 'HTTP');
});

// ---------- Gemini: busy (503) → retry, then fallback model ----------
import { geminiProvider } from '../extension/lib/providers/gemini.js';

function mockFetch(responses) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.model);
    const r = responses.shift();
    return new Response(JSON.stringify(r.body), { status: r.status });
  };
  return calls;
}
const ok = { status: 200, body: { choices: [{ message: { content: '{"ok":true}' } }] } };
const busy = { status: 503, body: { error: { message: 'This model is currently experiencing high demand.' } } };

test('Gemini retries a busy model, then falls back to the other free model', async () => {
  const calls = mockFetch([busy, busy, ok]);
  const out = await geminiProvider.complete({ apiKey: 'k', model: 'gemini-3.8-flash' }, 's', 'u');
  assert.equal(out, '{"ok":true}');
  assert.deepEqual(calls, ['gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.5-flash-lite']);
});

test('Gemini gives a clear BUSY error when every model is busy', async () => {
  mockFetch([busy, busy, busy, busy]);
  await assert.rejects(geminiProvider.complete({ apiKey: 'k', model: '' }, 's', 'u'), (e) => e.code === 'BUSY');
});

test('Gemini asks gemini-3.8-flash for low reasoning; flash-lite gets no extra param', async () => {
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { status: 200 });
  };
  await geminiProvider.complete({ apiKey: 'k', model: 'gemini-3.8-flash' }, 's', 'u');
  await geminiProvider.complete({ apiKey: 'k', model: '' }, 's', 'u');
  assert.equal(bodies[0].reasoning_effort, 'low');
  assert.equal(bodies[1].model, 'gemini-3.5-flash-lite');
  assert.equal('reasoning_effort' in bodies[1], false);
});

test('Gemini remembers the working key header (no second failed try)', async () => {
  const headers = [];
  globalThis.fetch = async (url, init) => {
    headers.push(init.headers.authorization ? 'bearer' : 'goog');
    if (init.headers.authorization) return new Response(JSON.stringify({ error: { message: 'bad' } }), { status: 401 });
    return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { status: 200 });
  };
  await geminiProvider.complete({ apiKey: 'k', model: '' }, 's', 'u');
  await geminiProvider.complete({ apiKey: 'k', model: '' }, 's', 'u');
  assert.deepEqual(headers, ['bearer', 'goog', 'goog']); // second lookup: one request only
});

// ---------- security helpers ----------
import { cleanInput, csvSafe } from '../extension/lib/util.js';

test('cleanInput strips HTML/control chars and caps at 500', () => {
  assert.equal(cleanInput('<b>Hello</b> <img src=x onerror=alert(1)>world\u0007'), 'Hello world');
  assert.equal(cleanInput('a'.repeat(900)).length, 500);
  assert.equal(cleanInput(null), '');
});

test('csvSafe blocks spreadsheet formulas', () => {
  assert.equal(csvSafe('=HYPERLINK("x")'), "'=HYPERLINK(\"x\")");
  assert.equal(csvSafe('+1'), "'+1");
  assert.equal(csvSafe('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvSafe('hello'), 'hello');
  assert.ok(toCsv([{ a: '=1+1' }], [{ key: 'a', label: 'A' }]).includes("'=1+1"));
});

test('rate limit: 10 per minute, 100 per hour', async () => {
  const mem = {};
  globalThis.chrome = { storage: {
    local: { get: async () => ({}), set: async () => {} },
    session: { get: async (k) => ({ [k]: mem[k] }), set: async (o) => Object.assign(mem, o) }
  } };
  const { takeRateToken } = await import('../extension/lib/lookup-service.js');
  let t = 1_000_000;
  for (let i = 0; i < 10; i++) await takeRateToken(t + i);
  await assert.rejects(takeRateToken(t + 20), (e) => e.code === 'LOCAL_LIMIT' && /Too many lookups/.test(e.message));
  // A minute later: allowed again … until 100 in the hour.
  let n = 10;
  for (let m = 1; n < 100; m++) for (let i = 0; i < 10 && n < 100; i++, n++) await takeRateToken(t + m * 61_000 + i);
  await assert.rejects(takeRateToken(t + 20 * 61_000), (e) => e.code === 'LOCAL_LIMIT');
  await takeRateToken(t + 3_700_000 + 61_000 * 9); // an hour later it frees up
});

// ---------- complete, uncensored transcript (nothing dropped by our code) ----------
test('captions keep every spoken line: censor marks, repeats, sound tags, slang', () => {
  const j = { events: [
    { tStartMs: 0, dDurationMs: 999999 },                                   // timing-only entry (no words)
    { tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'Valentino,' }, { utf8: " I'll" }, { utf8: ' [ __ ]' }, { utf8: ' you.' }] },
    { tStartMs: 3000, dDurationMs: 2000, segs: [{ utf8: 'no no no no' }] },
    { tStartMs: 5000, dDurationMs: 2000, segs: [{ utf8: 'no no no no' }] },
    { tStartMs: 7000, dDurationMs: 2000, segs: [{ utf8: "Oh [ __ ] [laughter] gonna jerk off, ain't it" }] },
    { tStartMs: 7500, dDurationMs: 100, aAppend: 1, segs: [{ utf8: '\n' }] }
  ] };
  const cues = C.parseJson3(j);
  assert.deepEqual(cues.map((c) => c.text), [
    "Valentino, I'll [ __ ] you.", 'no no no no', 'no no no no', "Oh [ __ ] [laughter] gonna jerk off, ain't it"
  ]);
  assert.deepEqual(cues.map((c) => c.start), [1, 3, 5, 7]); // original order and timestamps
  // Text sent for lookups keeps the words and the censor mark (only HTML tags are removed).
  assert.equal(cleanInput("What the [ __ ] is that? Asshole!"), "What the [ __ ] is that? Asshole!");
});

// ---------- audio backup ----------
import { buildFixPrompt, buildFillPrompt, parseFixReply, parseFillReply } from '../extension/lib/audio.js';

test('audio prompts demand verbatim, uncensored words and [unclear] instead of guesses', () => {
  const p = buildFixPrompt([{ id: 3, start: 2.5, text: 'Indians don\'t do this [ __ ]' }], 20);
  assert.match(p, /swear words/); assert.match(p, /\[unclear\]/); assert.match(p, /Never invent/);
  assert.match(p, /"id":3/);
  assert.match(buildFillPrompt(20), /"segments"/);
});

test('parseFixReply keeps only requested ids; parseFillReply clamps and sorts', () => {
  const fix = parseFixReply('{"lines":[{"id":3,"text":"Indians don\'t do this shit"},{"id":9,"text":"x"}]}', [3]);
  assert.deepEqual([...fix], [[3, "Indians don't do this shit"]]);
  const fill = parseFillReply('```json\n{"segments":[{"start":12,"text":"b"},{"start":-3,"text":"a"},{"start":99,"text":"c"},{"start":"x","text":"bad"}]}\n```', 20);
  assert.deepEqual(fill, [{ start: 0, text: 'a' }, { start: 12, text: 'b' }, { start: 20, text: 'c' }]);
});

test('Gemini audio request: native generateContent, inline WebM, x-goog-api-key, JSON output', async () => {
  let req;
  globalThis.fetch = async (url, init) => {
    req = { url, headers: init.headers, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"segments":[]}' }] } }] }), { status: 200 });
  };
  const out = await geminiProvider.transcribeAudio({ apiKey: 'k', model: '' }, { data: 'AAAA', mimeType: 'audio/webm' }, 'P');
  assert.equal(out, '{"segments":[]}');
  assert.equal(req.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal(req.headers['x-goog-api-key'], 'k');
  assert.deepEqual(req.body.contents[0].parts[0], { inlineData: { mimeType: 'audio/webm', data: 'AAAA' } });
  assert.equal(req.body.generationConfig.responseMimeType, 'application/json');
});

test('audio backup: own rate limit (6/min) and Gemini-only', async () => {
  const { takeAudioToken, servePort } = await import('../extension/lib/lookup-service.js');
  const t = 5_000_000;
  for (let i = 0; i < 6; i++) takeAudioToken(t + i);
  assert.throws(() => takeAudioToken(t + 10), (e) => e.code === 'LOCAL_LIMIT');
  // No Gemini key → clear NEEDS_GEMINI error over the port.
  globalThis.chrome.storage.local.get = async () => ({ settings: { provider: 'anthropic', apiKey: 'x' } });
  const replies = [];
  const listeners = [];
  servePort({ onMessage: { addListener: (f) => listeners.push(f) }, postMessage: (m) => replies.push(m) });
  await listeners[0]({ op: 'audio', mode: 'fix', mime: 'audio/webm', data: 'AAAA', secs: 20, lines: [{ id: 1, start: 0, text: 'a [ __ ]' }] });
  assert.equal(replies[0].type, 'error');
  assert.equal(replies[0].code, 'NEEDS_GEMINI');
});

// ---------- English Tools: any website ----------
import { sourceLabel } from '../extension/lib/util.js';

test('sourceLabel names where a word was learned', () => {
  assert.equal(sourceLabel('https://www.youtube.com/watch?v=x'), 'YouTube');
  assert.equal(sourceLabel('https://en.wikipedia.org/wiki/English'), 'Wikipedia');
  assert.equal(sourceLabel('https://www.coursera.org/learn/x'), 'Coursera');
  assert.equal(sourceLabel('https://www.bbc.co.uk/news'), 'BBC');
  assert.equal(sourceLabel('https://www.example-news.com/a'), 'example-news.com');
  assert.equal(sourceLabel('not a url'), '');
});
