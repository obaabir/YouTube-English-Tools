// Audio backup: prompts and reply parsing for Gemini audio transcription (pure, testable).
// Used only when captions are missing, or when YouTube's captions censored words ("[ __ ]").
import { extractJson, cleanOutput } from './util.js';

export const CENSOR_MARK = /\[\s*_+\s*\]/;

const RULES = `Write every spoken word exactly as said, including swear words, slang, sexual or vulgar language,
fillers ("uh", "um") and repeated words. Do not censor, soften, correct grammar, summarize or translate.
If a word cannot be heard clearly, write [unclear]. Never invent or guess words that are not audible.
Reply with a single JSON object only.`;

/** Fix mode: recover censored/missing words in specific caption lines. */
export function buildFixPrompt(lines, seconds) {
  const list = lines.map((l) => ({ id: l.id, start: l.start, text: l.text }));
  return `This is about ${Math.round(seconds)} seconds of audio from a video.
Below are YouTube's auto-generated caption lines for this part. "start" is seconds from the beginning of this audio.
In these captions "[ __ ]" marks a word YouTube censored, and some words may be missing or misheard.

For EACH line id, return exactly what is spoken during that line in the audio.
If the audio does not fully contain a line, return that line's caption text unchanged.
${RULES}

Lines: ${JSON.stringify(list)}

Return JSON exactly in this shape: {"lines": [{"id": <id>, "text": "<exact spoken words>"}]}`;
}

/** Fill mode: no captions at all → transcribe the audio into short timed segments. */
export function buildFillPrompt(seconds) {
  return `This is about ${Math.round(seconds)} seconds of audio from a video. Transcribe all English speech.
Split it into short segments (one sentence or phrase, at most about 12 words each), in order.
"start" is the time in seconds from the beginning of this audio where the segment starts.
Ignore music and background noise; you may include short sound tags like [laughter] or [applause].
${RULES}

Return JSON exactly in this shape: {"segments": [{"start": <seconds>, "text": "<exact spoken words>"}]}`;
}

/** → Map(id → text) for the requested ids only. */
export function parseFixReply(reply, ids) {
  const obj = extractJson(reply);
  const want = new Set(ids);
  const out = new Map();
  for (const l of Array.isArray(obj.lines) ? obj.lines : []) {
    const id = Number(l && l.id);
    const text = cleanOutput(l && l.text, 500);
    if (want.has(id) && text) out.set(id, text);
  }
  return out;
}

/** → [{start, text}] sorted, with start clamped to the audio length. */
export function parseFillReply(reply, seconds) {
  const obj = extractJson(reply);
  const segs = [];
  for (const s of Array.isArray(obj.segments) ? obj.segments : []) {
    const start = Number(s && s.start);
    const text = cleanOutput(s && s.text, 500);
    if (!text || !Number.isFinite(start)) continue;
    segs.push({ start: Math.min(Math.max(0, start), Math.max(0, seconds)), text });
  }
  return segs.sort((a, b) => a.start - b.start).slice(0, 60);
}
