import { GoogleGenAI } from '@google/genai';
import type { Category, Story } from '../src/types.ts';
import type { RawFeedItem } from './feeds.ts';

const TARGET_STORIES = 18;
const VALID_CATEGORIES = new Set<Category>(['World', 'India', 'Tech']);

interface GeminiStorySelection {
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
      id: { type: 'string', description: 'Exact id from the input feed list.' },
      category: {
        type: 'string',
        enum: ['World', 'India', 'Tech'],
        description: 'Topic category for the story.',
      },
      headlineHi: {
        type: 'string',
        description: 'Faithful, concise Hindi translation of the headline in Devanagari script.',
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

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(the|a|an|of|to|in|on|for|and|with|at|by|from|as|is|are|be|that|this|over|after)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isNearDuplicate(a: string, b: string): boolean {
  const tokensA = new Set(a.split(' ').filter((w) => w.length > 2));
  const tokensB = new Set(b.split(' ').filter((w) => w.length > 2));
  if (tokensA.size === 0 || tokensB.size === 0) return false;
  let overlap = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) overlap += 1;
  }
  return overlap / Math.min(tokensA.size, tokensB.size) >= 0.7;
}

function truncateTwoSentences(text: string, maxChars = 240): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const sentences = cleaned.match(/[^.!?]+[.!?]+/g);
  const candidate = sentences && sentences.length > 0 ? sentences.slice(0, 2).join(' ').trim() : cleaned;
  if (candidate.length <= maxChars) return candidate;
  return candidate.slice(0, maxChars).replace(/\s+\S*$/, '').trim() + '…';
}

export function buildFallbackStories(rawItems: RawFeedItem[]): Story[] {
  const deduped: RawFeedItem[] = [];
  const seenUrls = new Set<string>();
  const seenTitleKeys: string[] = [];

  for (const item of rawItems) {
    if (seenUrls.has(item.url)) continue;
    const key = normalizeTitleKey(item.title);
    if (!key) continue;
    if (seenTitleKeys.some((existing) => isNearDuplicate(existing, key))) continue;
    seenUrls.add(item.url);
    seenTitleKeys.push(key);
    deduped.push(item);
  }

  const buckets: Record<Category, RawFeedItem[]> = {
    World: deduped.filter((i) => i.categoryHint === 'World'),
    India: deduped.filter((i) => i.categoryHint === 'India'),
    Tech: deduped.filter((i) => i.categoryHint === 'Tech'),
  };

  const picked: RawFeedItem[] = [];
  const order: Category[] = ['World', 'India', 'Tech'];
  let idx = 0;
  while (picked.length < TARGET_STORIES) {
    let added = false;
    for (const cat of order) {
      const candidate = buckets[cat][idx];
      if (candidate) {
        picked.push(candidate);
        added = true;
        if (picked.length >= TARGET_STORIES) break;
      }
    }
    if (!added) break;
    idx += 1;
  }

  return picked.map((item, i) => ({
    id: `fallback-${i}-${Date.now().toString(36)}`,
    headline: item.title,
    headlineHi: item.title,
    summaryEn: truncateTwoSentences(item.description, 240),
    summaryHi: '',
    source: item.source,
    url: item.url,
    publishedAt: item.publishedAt,
    category: item.categoryHint,
  }));
}

export async function curateAndSummarizeWithGemini(rawItems: RawFeedItem[]): Promise<Story[] | null> {
  const ai = getGeminiClient();
  if (!ai) {
    console.warn('[gemini] GEMINI_API_KEY is not configured; falling back.');
    return null;
  }
  if (rawItems.length === 0) return null;

  const compactFeed = rawItems.map((item) => ({
    id: item.id,
    source: item.source,
    hint: item.categoryHint,
    title: item.title,
    text: item.description.slice(0, 320),
  }));

  const systemInstruction = [
    'You are the editor of Newsroom.',
    'From the provided RSS feed items, remove duplicate stories covering the same event across sources.',
    `Select exactly ${Math.min(TARGET_STORIES, rawItems.length)} distinct, highest-importance stories, aiming for balanced coverage of World, India, and Tech. Place the single most significant story first.`,
    'Tag each selected story as exactly one of: World, India, Tech.',
    'Write a crisp, neutral 2-line summary in English (summaryEn, max 2 short sentences) and natural Hindi in Devanagari (summaryHi, max 2 short sentences), plus a concise Hindi headline (headlineHi).',
    'STRICT GROUNDING RULE: Use ONLY facts explicitly present in the provided title and text for that item. Do not add outside knowledge, background facts, speculation, or numbers not in the feed item. If an item only has a headline and empty text, write a faithful one-sentence restatement without inventing details.',
    'Only return ids that appear verbatim in the input list.',
  ].join('\n');

  const input = JSON.stringify(compactFeed);

  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      system_instruction: systemInstruction,
      input,
      store: false,
      generation_config: {
        thinking_level: 'low',
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: RESPONSE_SCHEMA,
      },
    });

    const jsonText = interaction.output_text?.trim();
    if (!jsonText) {
      console.warn('[gemini] Empty output_text returned.');
      return null;
    }

    const parsed = JSON.parse(jsonText) as unknown;
    if (!Array.isArray(parsed)) {
      console.warn('[gemini] Response JSON was not an array.');
      return null;
    }

    const byId = new Map<string, RawFeedItem>(rawItems.map((item) => [item.id, item]));
    const usedIds = new Set<string>();
    const stories: Story[] = [];
    const stamp = Date.now().toString(36);

    for (const rawEntry of parsed) {
      if (!rawEntry || typeof rawEntry !== 'object') continue;
      const entry = rawEntry as Partial<GeminiStorySelection>;
      if (typeof entry.id !== 'string') continue;
      const original = byId.get(entry.id);
      if (!original || usedIds.has(original.id)) continue;

      const category: Category =
        entry.category && VALID_CATEGORIES.has(entry.category)
          ? entry.category
          : original.categoryHint;

      usedIds.add(original.id);
      stories.push({
        id: `n-${stamp}-${stories.length}`,
        headline: original.title,
        headlineHi: typeof entry.headlineHi === 'string' && entry.headlineHi.trim()
          ? entry.headlineHi.trim()
          : original.title,
        summaryEn: typeof entry.summaryEn === 'string' ? entry.summaryEn.trim() : '',
        summaryHi: typeof entry.summaryHi === 'string' ? entry.summaryHi.trim() : '',
        source: original.source,
        url: original.url,
        publishedAt: original.publishedAt,
        category,
      });

      if (stories.length >= TARGET_STORIES) break;
    }

    if (stories.length === 0) {
      console.warn('[gemini] No valid stories matched input IDs.');
      return null;
    }

    return stories;
  } catch (error) {
    console.warn('[gemini] Summarization failed:', error instanceof Error ? error.message : String(error));
    return null;
  }
}
