import { GoogleGenAI } from '@google/genai';
import crypto from 'node:crypto';
import { CATEGORIES, type Category, type CategorySignals, type Story } from '../src/types.ts';
import type { RawFeedItem } from './feeds.ts';

const MAX_STORIES_PER_CATEGORY = 120;
const GEMINI_BATCH_SIZE = 60; // balanced unsummarized batch across 8 categories
export const RETENTION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 1 week max retention
const VALID_CATEGORIES = new Set<Category>(CATEGORIES);
const DEFAULT_GEMINI_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_GEMINI_COOLDOWN_MS = 24 * 60 * 60 * 1000;
let geminiCooldownUntilMs = 0;

function isGeminiCoolingDown(): boolean {
  return Date.now() < geminiCooldownUntilMs;
}

function parseGeminiRetryDelayMs(message: string): number {
  const match = message.match(/retry in\s+(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+(?:\.\d+)?)s)?/i);
  if (!match || (!match[1] && !match[2] && !match[3])) {
    return DEFAULT_GEMINI_COOLDOWN_MS;
  }
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = match[2] ? Number(match[2]) : 0;
  const seconds = match[3] ? Number(match[3]) : 0;
  const totalMs = Math.ceil((hours * 3600 + minutes * 60 + seconds) * 1000);
  if (!Number.isFinite(totalMs) || totalMs <= 0) {
    return DEFAULT_GEMINI_COOLDOWN_MS;
  }
  return Math.min(totalMs, MAX_GEMINI_COOLDOWN_MS);
}

function handleGeminiError(error: unknown, context: string): boolean {
  const status = (error as { status?: number })?.status;
  const msg = error instanceof Error ? error.message : String(error);
  const isRateLimit = status === 429 || /429|rate limit|too_many_requests/i.test(msg);
  if (isRateLimit) {
    geminiCooldownUntilMs = Date.now() + parseGeminiRetryDelayMs(msg);
    return true;
  }
  console.warn(`[gemini] ${context}:`, msg);
  return false;
}

interface GeminiSummaryItem {
  id: string;
  category: Category;
  headlineHi: string;
  summaryEn: string;
  summaryHi: string;
}

const RESPONSE_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Exact id from the input list.' },
      category: {
        type: 'string',
        enum: [...CATEGORIES],
        description: 'Best matching news category.',
      },
      headlineHi: {
        type: 'string',
        description: 'Faithful concise Hindi headline in Devanagari script.',
      },
      summaryEn: {
        type: 'string',
        description: 'Two-line factual summary in English using only the provided feed text.',
      },
      summaryHi: {
        type: 'string',
        description: 'Two-line factual summary in Hindi (Devanagari) using only the provided feed text.',
      },
    },
    required: ['id', 'category', 'headlineHi', 'summaryEn', 'summaryHi'],
  },
};

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export function canonicalizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of [...parsed.searchParams.keys()]) {
      if (/^(utm_|at_|ref|fbclid|gclid|oc)/i.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return rawUrl.trim();
  }
}

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(the|a|an|of|to|in|on|for|and|with|at|by|from|as|is|are|be|that|this|over|after|says|new)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isNearDuplicate(tokensA: Set<string>, tokensB: Set<string>): boolean {
  if (tokensA.size === 0 || tokensB.size === 0) return false;
  let overlap = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) overlap += 1;
  }
  return overlap / Math.min(tokensA.size, tokensB.size) >= 0.72;
}

function toTokenSet(title: string): Set<string> {
  return new Set(
    normalizeTitleKey(title)
      .split(' ')
      .filter((word) => word.length > 2),
  );
}

function stableStoryId(url: string): string {
  const hash = crypto.createHash('sha1').update(canonicalizeUrl(url)).digest('hex').slice(0, 14);
  return `s-${hash}`;
}

function truncateTwoSentences(text: string, maxChars = 240): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const sentences = cleaned.match(/[^.!?]+[.!?]+/g);
  const candidate = sentences && sentences.length > 0 ? sentences.slice(0, 2).join(' ').trim() : cleaned;
  if (candidate.length <= maxChars) return candidate;
  return candidate.slice(0, maxChars).replace(/\s+\S*$/, '').trim() + '…';
}

function computeCategoryCaps(globalSignals?: CategorySignals): Record<Category, number> {
  const caps: Record<Category, number> = {
    World: MAX_STORIES_PER_CATEGORY,
    India: MAX_STORIES_PER_CATEGORY,
    Tech: MAX_STORIES_PER_CATEGORY,
    Business: MAX_STORIES_PER_CATEGORY,
    Science: MAX_STORIES_PER_CATEGORY,
    Sports: MAX_STORIES_PER_CATEGORY,
    Entertainment: MAX_STORIES_PER_CATEGORY,
    Health: MAX_STORIES_PER_CATEGORY,
  };
  if (!globalSignals) return caps;
  for (const cat of CATEGORIES) {
    const signal = globalSignals[cat] ?? 0;
    // Boost positive categories up to 120; gently shrink disliked categories down to a minimum of 25.
    const adjusted = MAX_STORIES_PER_CATEGORY + Math.round(signal * 4);
    caps[cat] = Math.max(25, Math.min(120, adjusted));
  }
  return caps;
}

export function pruneExpiredStories(stories: Story[], nowMs = Date.now()): Story[] {
  const cutoffMs = nowMs - RETENTION_WINDOW_MS;
  return stories.filter((story) => {
    const ms = Date.parse(story.publishedAt);
    if (Number.isNaN(ms) || ms <= 0) return false;
    return ms >= cutoffMs;
  });
}

export function mergeAndDeduplicateStories(
  existingStories: Story[],
  rawItems: RawFeedItem[],
  globalSignals?: CategorySignals,
): Story[] {
  const nowMs = Date.now();
  const cutoffMs = nowMs - RETENTION_WINDOW_MS;
  const seenUrls = new Set<string>();
  const seenTokensByCat: Record<Category, Set<string>[]> = {
    World: [],
    India: [],
    Tech: [],
    Business: [],
    Science: [],
    Sports: [],
    Entertainment: [],
    Health: [],
  };

  // Convert new raw items into candidate stories (preserving existing AI summaries when URL matches).
  const existingByUrl = new Map<string, Story>();
  for (const st of existingStories) {
    existingByUrl.set(canonicalizeUrl(st.url), st);
  }

  const combined: Story[] = [];

  for (const item of rawItems) {
    const itemMs = item.publishedMs > 0 ? item.publishedMs : Date.parse(item.publishedAt);
    // Drop incoming RSS items older than 1 week so expired news never re-enters.
    if (Number.isNaN(itemMs) || itemMs < cutoffMs) continue;

    const canonUrl = canonicalizeUrl(item.url);
    const prior = existingByUrl.get(canonUrl);
    if (prior) {
      combined.push(
        !prior.imageUrl && item.imageUrl ? { ...prior, imageUrl: item.imageUrl } : prior,
      );
    } else {
      combined.push({
        id: stableStoryId(item.url),
        headline: item.title,
        headlineHi: '',
        summaryEn: truncateTwoSentences(item.description, 240),
        summaryHi: '',
        source: item.source,
        url: item.url,
        publishedAt: item.publishedAt,
        category: item.categoryHint,
        ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
        isAiSummarized: false,
      });
    }
  }

  for (const st of existingStories) {
    const ms = Date.parse(st.publishedAt);
    // Strictly keep only existing stories within the 1-week window; erase older or dateless ones.
    if (!Number.isNaN(ms) && ms >= cutoffMs) {
      combined.push(st);
    }
  }

  // Sort newest first, preferring AI-summarized versions if timestamps tie.
  combined.sort((a, b) => {
    const msA = Date.parse(a.publishedAt) || 0;
    const msB = Date.parse(b.publishedAt) || 0;
    if (msB !== msA) return msB - msA;
    return Number(Boolean(b.isAiSummarized)) - Number(Boolean(a.isAiSummarized));
  });

  const bucketCount: Record<Category, number> = {
    World: 0,
    India: 0,
    Tech: 0,
    Business: 0,
    Science: 0,
    Sports: 0,
    Entertainment: 0,
    Health: 0,
  };

  const categoryCaps = computeCategoryCaps(globalSignals);
  const result: Story[] = [];

  for (const story of combined) {
    const canonUrl = canonicalizeUrl(story.url);
    if (seenUrls.has(canonUrl)) continue;
    const cat: Category = VALID_CATEGORIES.has(story.category) ? story.category : 'World';
    if (bucketCount[cat] >= categoryCaps[cat]) continue;

    const tokens = toTokenSet(story.headline);
    if (tokens.size >= 3 && seenTokensByCat[cat].some((existing) => isNearDuplicate(existing, tokens))) {
      continue;
    }

    seenUrls.add(canonUrl);
    if (tokens.size >= 3) {
      seenTokensByCat[cat].push(tokens);
    }
    bucketCount[cat] += 1;
    result.push({ ...story, category: cat });
  }

  return result;
}

function selectBatchForGemini(stories: Story[], globalSignals?: CategorySignals): Story[] {
  const byCategory: Record<Category, Story[]> = {
    World: [],
    India: [],
    Tech: [],
    Business: [],
    Science: [],
    Sports: [],
    Entertainment: [],
    Health: [],
  };

  for (const story of stories) {
    if (!story.isAiSummarized) {
      byCategory[story.category].push(story);
    }
  }

  // Prioritize categories with higher engagement signals (like +1, save +2, dislike -1).
  const orderedCategories = [...CATEGORIES].sort(
    (a, b) => (globalSignals?.[b] ?? 0) - (globalSignals?.[a] ?? 0),
  );

  const picked: Story[] = [];
  const pickedIds = new Set<string>();
  let round = 0;

  while (picked.length < GEMINI_BATCH_SIZE) {
    let added = false;
    for (const cat of orderedCategories) {
      const score = globalSignals?.[cat] ?? 0;
      // Skip heavily disliked categories after the first 2 stories so favored categories receive more summaries.
      if (score < -2 && round >= 2) continue;
      const candidate = byCategory[cat][round];
      if (candidate && !pickedIds.has(candidate.id)) {
        picked.push(candidate);
        pickedIds.add(candidate.id);
        added = true;
        if (picked.length >= GEMINI_BATCH_SIZE) break;
      }
    }
    if (!added) break;
    round += 1;
  }

  return picked;
}

export async function enrichBatchWithGemini(
  stories: Story[],
  globalSignals?: CategorySignals,
): Promise<{
  stories: Story[];
  isAiGenerated: boolean;
}> {
  const batch = selectBatchForGemini(stories, globalSignals);
  if (batch.length === 0) {
    return { stories, isAiGenerated: true };
  }

  if (isGeminiCoolingDown()) {
    return { stories, isAiGenerated: false };
  }

  const ai = getGeminiClient();
  if (!ai) {
    console.warn('[gemini] GEMINI_API_KEY is not configured; keeping deduplicated feed summaries.');
    return { stories, isAiGenerated: false };
  }

  const compactInput = batch.map((s) => ({
    id: s.id,
    source: s.source,
    category: s.category,
    title: s.headline,
    text: s.summaryEn.slice(0, 260),
  }));

  const systemInstruction = [
    'You are the editor of Newsroom.',
    'For each provided news item, assign the single best category from: World, India, Tech, Business, Science, Sports, Entertainment, Health.',
    'Write a crisp, factual 2-line summary in English (summaryEn, max 2 short sentences) and natural Hindi in Devanagari (summaryHi, max 2 short sentences), plus a concise Hindi headline (headlineHi).',
    'STRICT GROUNDING RULE: Use ONLY facts explicitly stated in the provided title and text. Do not invent numbers, quotes, causes, or outside facts. If text is empty, write a concise faithful restatement of the headline.',
    'Return one entry per input id using the exact id provided.',
  ].join('\n');

  try {
    const interaction = await ai.interactions.create(
      {
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        input: JSON.stringify(compactInput),
        store: false,
        generation_config: {
          thinking_level: 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: RESPONSE_SCHEMA,
        },
      },
      { maxRetries: 0, timeout: 15000 },
    );

    const jsonText = interaction.output_text?.trim();
    if (!jsonText) {
      console.warn('[gemini] Empty output_text returned.');
      return { stories, isAiGenerated: false };
    }

    const parsed = JSON.parse(jsonText) as unknown;
    if (!Array.isArray(parsed)) {
      console.warn('[gemini] Output JSON was not an array.');
      return { stories, isAiGenerated: false };
    }

    const updates = new Map<string, GeminiSummaryItem>();
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Partial<GeminiSummaryItem>;
      if (typeof item.id !== 'string') continue;
      updates.set(item.id, {
        id: item.id,
        category: item.category && VALID_CATEGORIES.has(item.category) ? item.category : 'World',
        headlineHi: typeof item.headlineHi === 'string' ? item.headlineHi.trim() : '',
        summaryEn: typeof item.summaryEn === 'string' ? item.summaryEn.trim() : '',
        summaryHi: typeof item.summaryHi === 'string' ? item.summaryHi.trim() : '',
      });
    }

    if (updates.size === 0) {
      return { stories, isAiGenerated: false };
    }

    const enriched = stories.map((story) => {
      const update = updates.get(story.id);
      if (!update) return story;
      return {
        ...story,
        category: VALID_CATEGORIES.has(update.category) ? update.category : story.category,
        headlineHi: update.headlineHi || story.headlineHi,
        summaryEn: update.summaryEn || story.summaryEn,
        summaryHi: update.summaryHi || story.summaryHi,
        isAiSummarized: true,
      };
    });

    return { stories: enriched, isAiGenerated: true };
  } catch (error) {
    handleGeminiError(error, 'Batch summarization failed');
    return { stories, isAiGenerated: false };
  }
}

const TRANSLATE_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Exact id from the input list.' },
      headlineHi: { type: 'string', description: 'Natural Hindi translation of the headline in Devanagari.' },
      summaryHi: { type: 'string', description: 'Natural Hindi translation of the summary in Devanagari, empty if input text is empty.' },
    },
    required: ['id', 'headlineHi', 'summaryHi'],
  },
};

function stripJsonFences(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

async function translateSingleChunk(
  ai: GoogleGenAI,
  chunk: Story[],
): Promise<Record<string, { headlineHi: string; summaryHi: string }>> {
  const compactInput = chunk.map((story) => ({
    id: story.id,
    title: story.headline,
    text: story.summaryEn.slice(0, 260),
  }));

  const systemInstruction = [
    'You are translating Newsroom headlines and short summaries from English into clear, natural Hindi (Devanagari script).',
    'STRICT RULE: Translate faithfully using ONLY the provided title and text. Keep proper nouns accurate. Do not add facts or extra commentary.',
    'If text is empty, return an empty string for summaryHi.',
    'Return one object per input id using the exact id provided.',
  ].join('\n');

  const validIds = new Set(chunk.map((s) => s.id));

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (isGeminiCoolingDown()) break;
    try {
      const interaction = await ai.interactions.create(
        {
          model: 'gemini-helium',
          system_instruction: systemInstruction,
          input: JSON.stringify(compactInput),
          store: false,
          generation_config: {
            thinking_level: 'minimal',
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: TRANSLATE_SCHEMA,
          },
        },
        { maxRetries: 0, timeout: 12000 },
      );

      const jsonText = interaction.output_text ? stripJsonFences(interaction.output_text) : '';
      if (!jsonText) continue;

      const parsed = JSON.parse(jsonText) as unknown;
      if (!Array.isArray(parsed)) continue;

      const output: Record<string, { headlineHi: string; summaryHi: string }> = {};
      for (const entry of parsed) {
        if (!entry || typeof entry !== 'object') continue;
        const item = entry as { id?: unknown; headlineHi?: unknown; summaryHi?: unknown };
        if (typeof item.id !== 'string' || !validIds.has(item.id)) continue;
        const headlineHi = typeof item.headlineHi === 'string' ? item.headlineHi.trim() : '';
        const summaryHi = typeof item.summaryHi === 'string' ? item.summaryHi.trim() : '';
        if (!headlineHi) continue;
        output[item.id] = { headlineHi, summaryHi };
      }

      if (Object.keys(output).length > 0) {
        return output;
      }
    } catch (error) {
      if (handleGeminiError(error, 'On-demand Hindi translation failed')) {
        break;
      }
    }
  }

  return {};
}

const DEVANAGARI_RE = /\p{Script=Devanagari}/u;
let googleTranslateCooldownUntilMs = 0;

export function hasDevanagari(text: string): boolean {
  return DEVANAGARI_RE.test(text);
}

function splitTextForTranslation(text: string, maxChunkLen = 420): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChunkLen) return [cleaned];

  const sentences = cleaned.match(/[^.!?।]+[.!?।]*/g) ?? [cleaned];
  const chunks: string[] = [];
  let current = '';

  for (const rawSentence of sentences) {
    const sentence = rawSentence.trim();
    if (!sentence) continue;
    const candidate = current ? `${current} ${sentence}` : sentence;
    if (candidate.length <= maxChunkLen) {
      current = candidate;
      continue;
    }
    if (current) {
      chunks.push(current);
      current = '';
    }
    if (sentence.length <= maxChunkLen) {
      current = sentence;
    } else {
      const words = sentence.split(' ');
      for (const word of words) {
        const next = current ? `${current} ${word}` : word;
        if (next.length > maxChunkLen && current) {
          chunks.push(current);
          current = word.slice(0, maxChunkLen);
        } else {
          current = next;
        }
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

async function googleTranslateToHindi(text: string): Promise<string> {
  if (Date.now() < googleTranslateCooldownUntilMs) return '';
  const input = text.trim().slice(0, 1200);
  if (!input) return '';

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);
  try {
    const params = new URLSearchParams({
      client: 'gtx',
      sl: 'en',
      tl: 'hi',
      dt: 't',
      q: input,
    });
    const res = await fetch(`https://translate.googleapis.com/translate_a/single?${params.toString()}`, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
    });
    if (res.status === 429 || res.status === 403) {
      googleTranslateCooldownUntilMs = Date.now() + 10 * 60 * 1000;
      return '';
    }
    if (!res.ok) return '';
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('json')) {
      googleTranslateCooldownUntilMs = Date.now() + 10 * 60 * 1000;
      return '';
    }
    const data = (await res.json()) as unknown;
    if (!Array.isArray(data) || !Array.isArray(data[0])) return '';
    const parts: string[] = [];
    for (const seg of data[0]) {
      if (Array.isArray(seg) && typeof seg[0] === 'string') {
        parts.push(seg[0]);
      }
    }
    const joined = parts.join('').replace(/\s+/g, ' ').trim();
    return hasDevanagari(joined) ? joined : '';
  } catch {
    return '';
  } finally {
    clearTimeout(timeout);
  }
}

async function myMemoryTranslateChunk(chunk: string): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6500);
  try {
    const params = new URLSearchParams({
      q: chunk,
      langpair: 'en|hi',
    });
    const res = await fetch(`https://api.mymemory.translated.net/get?${params.toString()}`, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return '';
    const data = (await res.json()) as {
      responseStatus?: number;
      responseData?: { translatedText?: string };
    };
    if (data.responseStatus && data.responseStatus !== 200) return '';
    const translated = data.responseData?.translatedText?.replace(/\s+/g, ' ').trim() ?? '';
    if (!translated || /MYMEMORY WARNING/i.test(translated)) return '';
    return hasDevanagari(translated) ? translated : '';
  } catch {
    return '';
  } finally {
    clearTimeout(timeout);
  }
}

async function myMemoryTranslateToHindi(text: string): Promise<string> {
  const chunks = splitTextForTranslation(text, 420);
  if (chunks.length === 0) return '';
  const out: string[] = [];
  for (const chunk of chunks) {
    const translated = await myMemoryTranslateChunk(chunk);
    if (!translated) return '';
    out.push(translated);
  }
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

async function translateTextToHindi(text: string): Promise<string> {
  const input = text.trim();
  if (!input) return '';
  if (hasDevanagari(input) && !/[a-zA-Z]{5,}/.test(input)) {
    return input;
  }

  const fromGoogle = await googleTranslateToHindi(input);
  if (fromGoogle) return fromGoogle;

  const fromMyMemory = await myMemoryTranslateToHindi(input);
  if (fromMyMemory) return fromMyMemory;

  return '';
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const run = async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => run());
  await Promise.all(workers);
  return results;
}

export async function translateStoriesToHindi(
  stories: Story[],
): Promise<Record<string, { headlineHi: string; summaryHi: string }>> {
  if (stories.length === 0) return {};

  const output: Record<string, { headlineHi: string; summaryHi: string }> = {};

  // Step 1: Try Gemini first for natural editorial phrasing when configured and not in quota cooldown.
  const ai = isGeminiCoolingDown() ? null : getGeminiClient();
  if (ai) {
    const CHUNK_SIZE = 10;
    const chunks: Story[][] = [];
    for (let i = 0; i < stories.length; i += CHUNK_SIZE) {
      chunks.push(stories.slice(i, i + CHUNK_SIZE));
    }
    const results = await Promise.all(chunks.map((chunk) => translateSingleChunk(ai, chunk)));
    for (const res of results) {
      for (const [id, val] of Object.entries(res)) {
        if (val.headlineHi && hasDevanagari(val.headlineHi)) {
          output[id] = val;
        }
      }
    }
  }

  // Step 2: Guarantee coverage via Google Translate (when unblocked) -> MyMemory fallback.
  const needsFallback = stories.filter((story) => {
    const got = output[story.id];
    if (!got || !got.headlineHi || !hasDevanagari(got.headlineHi)) return true;
    if (story.summaryEn.trim() && (!got.summaryHi || !hasDevanagari(got.summaryHi))) return true;
    return false;
  });

  if (needsFallback.length > 0) {
    await mapWithConcurrency(needsFallback, 5, async (story) => {
      const existing = output[story.id];
      const headlineHi =
        existing?.headlineHi && hasDevanagari(existing.headlineHi)
          ? existing.headlineHi
          : (await translateTextToHindi(story.headline)) || existing?.headlineHi || '';

      let summaryHi = existing?.summaryHi ?? '';
      if (story.summaryEn.trim() && (!summaryHi || !hasDevanagari(summaryHi))) {
        summaryHi = (await translateTextToHindi(story.summaryEn.slice(0, 600))) || summaryHi;
      }

      if (headlineHi && hasDevanagari(headlineHi)) {
        output[story.id] = { headlineHi, summaryHi };
      }
    });
  }

  return output;
}

const PARAGRAPHS_SCHEMA = {
  type: 'array',
  items: { type: 'string' },
};

export async function translateParagraphsToHindi(paragraphs: string[]): Promise<string[] | null> {
  if (paragraphs.length === 0) return null;

  const trimmed = paragraphs.slice(0, 20).map((p) => p.slice(0, 900));
  let result: (string | null)[] = trimmed.map(() => null);

  const ai = isGeminiCoolingDown() ? null : getGeminiClient();
  if (ai) {
    const systemInstruction = [
      'Translate each English news paragraph in the input JSON array into clear, natural Hindi (Devanagari script).',
      'Return a JSON array of strings with the EXACT same length and order as the input.',
      'Keep proper nouns, numbers, and dates accurate. Do not add or omit facts.',
    ].join('\n');

    try {
      const interaction = await ai.interactions.create(
        {
          model: 'gemini-helium',
          system_instruction: systemInstruction,
          input: JSON.stringify(trimmed),
          store: false,
          generation_config: {
            thinking_level: 'minimal',
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: PARAGRAPHS_SCHEMA,
          },
        },
        { maxRetries: 0, timeout: 12000 },
      );

      const jsonText = interaction.output_text ? stripJsonFences(interaction.output_text) : '';
      if (jsonText) {
        const parsed = JSON.parse(jsonText) as unknown;
        if (Array.isArray(parsed)) {
          result = trimmed.map((_, idx) => {
            const candidate = typeof parsed[idx] === 'string' ? parsed[idx].trim() : '';
            return candidate && hasDevanagari(candidate) ? candidate : null;
          });
        }
      }
    } catch (error) {
      handleGeminiError(error, 'Article paragraph translation failed');
    }
  }

  // Fill any missing or untranslated paragraphs via Google Translate -> MyMemory fallback.
  const finalParagraphs = await mapWithConcurrency(trimmed, 4, async (orig, idx) => {
    const fromGemini = result[idx];
    if (fromGemini) return fromGemini;
    const translated = await translateTextToHindi(orig);
    return translated || orig;
  });

  const hindiCount = finalParagraphs.filter((p) => hasDevanagari(p)).length;
  return hindiCount >= Math.max(1, Math.ceil(finalParagraphs.length * 0.5)) ? finalParagraphs : null;
}

