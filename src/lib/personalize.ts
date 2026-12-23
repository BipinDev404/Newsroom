import type { Story } from '../types';

export type Vote = 'like' | 'dislike';
export type VotesMap = Record<string, Vote>;

export interface StorySnapshot {
  id: string;
  headline: string;
  headlineHi: string;
  summaryEn: string;
  summaryHi: string;
  source: string;
  url: string;
  publishedAt: string;
  category: Story['category'];
  savedAt: number;
}

const VOTES_KEY = 'newsroom-votes';
const SAVED_KEY = 'newsroom-saved';
const SIGNALS_KEY = 'newsroom-signals';

export interface SignalRecord {
  id: string;
  category: Story['category'];
  source: string;
  headline: string;
  summaryEn: string;
  weight: number;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'all', 'can', 'will',
  'just', 'about', 'into', 'over', 'after', 'before', 'more', 'most', 'some',
  'out', 'now', 'new', 'one', 'two', 'three', 'its', 'their', 'they', 'them',
  'who', 'what', 'when', 'where', 'why', 'how', 'says', 'said', 'also', 'could',
  'would', 'should', 'may', 'might', 'than', 'then', 'only', 'even', 'been',
  'being', 'during', 'under', 'amid', 'via', 'per', 'off', 'top', 'live',
  'news', 'update', 'updates', 'report', 'reports', 'video', 'watch', 'today',
  'india', 'indian', 'world', 'global', 'year', 'years', 'time', 'first',
  'last', 'next', 'week', 'month', 'day', 'days', 'make', 'makes', 'made',
]);

export function extractKeywords(story: Pick<Story, 'headline' | 'summaryEn'>): string[] {
  const raw = `${story.headline} ${story.summaryEn}`
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/);
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const token of raw) {
    if (token.length < 3 || STOPWORDS.has(token) || /^\d+$/.test(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    keywords.push(token);
    if (keywords.length >= 16) break;
  }
  return keywords;
}

export function loadVotes(): VotesMap {
  try {
    const raw = window.localStorage.getItem(VOTES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const result: VotesMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === 'like' || v === 'dislike') result[k] = v;
    }
    return result;
  } catch {
    return {};
  }
}

export function saveVotes(votes: VotesMap): void {
  try {
    window.localStorage.setItem(VOTES_KEY, JSON.stringify(votes));
  } catch {
    // Ignore storage errors.
  }
}

export function loadSavedStories(): StorySnapshot[] {
  try {
    const raw = window.localStorage.getItem(SAVED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StorySnapshot =>
        Boolean(item && typeof item === 'object' && typeof (item as StorySnapshot).id === 'string' && typeof (item as StorySnapshot).url === 'string'),
    );
  } catch {
    return [];
  }
}

export function saveSavedStories(stories: StorySnapshot[]): void {
  try {
    window.localStorage.setItem(SAVED_KEY, JSON.stringify(stories.slice(0, 300)));
  } catch {
    // Ignore storage errors.
  }
}

export function loadSignals(): Record<string, SignalRecord> {
  try {
    const raw = window.localStorage.getItem(SIGNALS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Record<string, SignalRecord>;
  } catch {
    return {};
  }
}

export function saveSignals(signals: Record<string, SignalRecord>): void {
  try {
    // Keep up to 400 most recent preference signals in localStorage.
    const entries = Object.entries(signals);
    const trimmed = entries.length > 400 ? Object.fromEntries(entries.slice(-400)) : signals;
    window.localStorage.setItem(SIGNALS_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage errors.
  }
}

export interface PreferenceProfile {
  hasSignals: boolean;
  categoryWeights: Record<string, number>;
  sourceWeights: Record<string, number>;
  keywordWeights: Record<string, number>;
}

export function buildPreferenceProfile(
  votes: VotesMap,
  savedStories: StorySnapshot[],
  signals: Record<string, SignalRecord>,
  storiesById: Map<string, Story>,
): PreferenceProfile {
  const categoryWeights: Record<string, number> = {};
  const sourceWeights: Record<string, number> = {};
  const keywordWeights: Record<string, number> = {};
  let signalCount = 0;

  const applySignal = (
    item: Pick<Story, 'category' | 'source' | 'headline' | 'summaryEn'>,
    catW: number,
    srcW: number,
    kwW: number,
  ) => {
    signalCount += 1;
    categoryWeights[item.category] = (categoryWeights[item.category] ?? 0) + catW;
    const srcKey = item.source.toLowerCase();
    sourceWeights[srcKey] = (sourceWeights[srcKey] ?? 0) + srcW;
    for (const kw of extractKeywords(item)) {
      keywordWeights[kw] = (keywordWeights[kw] ?? 0) + kwW;
    }
  };

  for (const [id, vote] of Object.entries(votes)) {
    const item = storiesById.get(id) ?? signals[id];
    if (!item) continue;
    if (vote === 'like') {
      applySignal(item, 2, 1.5, 1.25);
    } else {
      applySignal(item, -2.5, -2, -2);
    }
  }

  // Save carries exactly double the weight of Like.
  for (const saved of savedStories) {
    applySignal(saved, 4, 3, 2.5);
  }

  return {
    hasSignals: signalCount > 0,
    categoryWeights,
    sourceWeights,
    keywordWeights,
  };
}

export function scoreStory(
  story: Story,
  profile: PreferenceProfile,
  globalSignals?: Record<string, number>,
): number {
  const now = Date.now();
  const ts = Date.parse(story.publishedAt) || now;
  const ageHours = Math.max(0, (now - ts) / 3600000);
  // Gentle recency score so fresh news stays relevant (max ~4 points).
  const recencyBoost = Math.max(0, 4 - ageHours * 0.14);

  const globalRaw = globalSignals?.[story.category] ?? 0;
  const globalScore = Math.max(-6, Math.min(6, globalRaw * 0.5));

  if (!profile.hasSignals) return recencyBoost + globalScore;

  const catRaw = profile.categoryWeights[story.category] ?? 0;
  const srcRaw = profile.sourceWeights[story.source.toLowerCase()] ?? 0;
  const catScore = Math.max(-10, Math.min(10, catRaw * 0.7));
  const srcScore = Math.max(-8, Math.min(8, srcRaw * 0.8));

  let kwSum = 0;
  for (const kw of extractKeywords(story)) {
    const w = profile.keywordWeights[kw];
    if (w) kwSum += w;
  }
  const kwScore = Math.max(-10, Math.min(12, kwSum * 0.9));

  return recencyBoost + globalScore + catScore + srcScore + kwScore;
}
