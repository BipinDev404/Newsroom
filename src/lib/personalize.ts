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
  imageUrl?: string;
  savedAt: number;
}

const VOTES_KEY = 'newsroom-votes';
const SAVED_KEY = 'newsroom-saved';
const SIGNALS_KEY = 'newsroom-signals';
const READS_KEY = 'newsroom-reads';
const KEYWORDS_KEY = 'newsroom-keywords';

export type ReadIntent = 'read' | 'original';

export interface ReadSignalRecord {
  id: string;
  source: string;
  headline: string;
  summaryEn: string;
  intent: ReadIntent;
  at: number;
  category?: Story['category'];
}

export interface SignalRecord {
  id: string;
  category: Story['category'];
  source: string;
  headline: string;
  summaryEn: string;
  weight: number;
  url?: string;
  publishedAt?: string;
  headlineHi?: string;
  summaryHi?: string;
  imageUrl?: string;
  updatedAt?: number;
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
  'year', 'years', 'time', 'first', 'last', 'next', 'week', 'month', 'day',
  'days', 'make', 'makes', 'made', 'get', 'gets', 'got', 'set', 'sets',
  'his', 'her', 'him', 'she', 'our', 'own', 'say', 'tell', 'tells', 'told',
  'very', 'much', 'many', 'such', 'each', 'both', 'here', 'there', 'while',
  'still', 'back', 'down', 'well', 'high', 'take', 'takes', 'took', 'come',
  'comes', 'came', 'goes', 'gone', 'going', 'like', 'want', 'wants', 'need',
  'needs', 'show', 'shows', 'shown', 'look', 'looks', 'know', 'knows',
  'between', 'against', 'through', 'without', 'around', 'among', 'within',
  'breaking', 'latest', 'full', 'read', 'story', 'hours', 'minutes',
]);

// Keep important short acronyms that carry strong topic signal (e.g., AI, EV, UN, EU, UK, US, F1, G7).
const SHORT_SIGNAL_TOKENS = new Set([
  'ai', 'ev', 'un', 'eu', 'uk', 'us', 'f1', 'g7', 'g20', 'it', 'vr', 'ar',
  'ml', '5g', '6g', 'tv', 'ip', 'hr', 'pr', 'ad', 'pm', 'cm',
]);

function stemToken(token: string): string {
  if (token.length <= 4) return token;
  if (token.endsWith('ies') && token.length > 5) return `${token.slice(0, -3)}y`;
  if (token.endsWith('ing') && token.length > 6) return token.slice(0, -3);
  if (token.endsWith('ment') && token.length > 7) return token.slice(0, -4);
  if (token.endsWith('tion') && token.length > 7) return token.slice(0, -4);
  if (token.endsWith('ness') && token.length > 7) return token.slice(0, -4);
  if (token.endsWith('ers') && token.length > 6) return token.slice(0, -3);
  if (token.endsWith('ed') && token.length > 5) return token.slice(0, -2);
  if (token.endsWith('es') && token.length > 5) return token.slice(0, -2);
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 4) return token.slice(0, -1);
  return token;
}

function tokenizeText(text: string): string[] {
  const raw = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/);
  const out: string[] = [];
  for (const token of raw) {
    if (!token || /^\d+$/.test(token)) continue;
    if (token.length < 3 && !SHORT_SIGNAL_TOKENS.has(token)) continue;
    if (STOPWORDS.has(token)) continue;
    out.push(stemToken(token));
  }
  return out;
}

function extractEntities(text: string): string[] {
  const entities = new Set<string>();
  // Acronyms (2-6 uppercase letters/digits like RBI, ISRO, NASA, NVIDIA, AI, IPL, GDP, IPO).
  const acronyms = text.match(/\b[A-Z][A-Z0-9]{1,5}\b/g) ?? [];
  for (const acr of acronyms) {
    const lower = acr.toLowerCase();
    if (STOPWORDS.has(lower)) continue;
    if (lower.length >= 2 && (lower.length >= 3 || SHORT_SIGNAL_TOKENS.has(lower))) {
      entities.add(lower);
    }
  }
  // Proper nouns / capitalized words anywhere after the opening word or multi-word names.
  const words = text.split(/\s+/);
  for (let i = 1; i < words.length; i += 1) {
    const clean = words[i].replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    if (!clean || clean.length < 3) continue;
    if (/^[A-Z][a-z]+$/.test(clean)) {
      const lower = clean.toLowerCase();
      if (!STOPWORDS.has(lower)) {
        entities.add(stemToken(lower));
      }
    }
  }
  return [...entities].slice(0, 14);
}

function extractBigrams(tokens: string[]): string[] {
  const bigrams = new Set<string>();
  for (let i = 0; i < tokens.length - 1; i += 1) {
    if (tokens[i] === tokens[i + 1]) continue;
    bigrams.add(`${tokens[i]} ${tokens[i + 1]}`);
    if (bigrams.size >= 16) break;
  }
  return [...bigrams];
}

export interface StoryFeatures {
  headlineKeywords: string[];
  summaryKeywords: string[];
  entities: string[];
  bigrams: string[];
  sourceKey: string;
}

export function extractStoryFeatures(
  story: Pick<Story, 'headline' | 'summaryEn' | 'source'>,
): StoryFeatures {
  const headlineTokens = tokenizeText(story.headline);
  const summaryTokens = tokenizeText(story.summaryEn);

  const headlineSet = new Set(headlineTokens);
  const headlineKeywords = [...headlineSet].slice(0, 14);

  const summarySet = new Set<string>();
  for (const t of summaryTokens) {
    if (!headlineSet.has(t)) summarySet.add(t);
    if (summarySet.size >= 18) break;
  }

  const entities = extractEntities(`${story.headline} ${story.summaryEn}`);
  const bigrams = extractBigrams([...headlineTokens.slice(0, 12), ...summaryTokens.slice(0, 10)]);

  return {
    headlineKeywords,
    summaryKeywords: [...summarySet],
    entities,
    bigrams,
    sourceKey: story.source.toLowerCase().trim(),
  };
}

export function extractKeywords(story: Pick<Story, 'headline' | 'summaryEn'>): string[] {
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const token of [...tokenizeText(story.headline), ...tokenizeText(story.summaryEn)]) {
    if (seen.has(token)) continue;
    seen.add(token);
    keywords.push(token);
    if (keywords.length >= 20) break;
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

export function loadReads(): Record<string, ReadSignalRecord> {
  try {
    const raw = window.localStorage.getItem(READS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Record<string, ReadSignalRecord>;
  } catch {
    return {};
  }
}

export function saveReads(reads: Record<string, ReadSignalRecord>): void {
  try {
    const entries = Object.entries(reads).sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
    const trimmed = entries.length > 400 ? Object.fromEntries(entries.slice(0, 400)) : reads;
    window.localStorage.setItem(READS_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage errors.
  }
}

export function normalizeKeyword(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, 48);
}

export function loadKeywords(): string[] {
  try {
    const raw = window.localStorage.getItem(KEYWORDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const clean = normalizeKeyword(item);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= 50) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function saveKeywords(keywords: string[]): void {
  try {
    window.localStorage.setItem(KEYWORDS_KEY, JSON.stringify(keywords.slice(0, 50)));
  } catch {
    // Ignore storage errors.
  }
}

const MUTED_KEY = 'newsroom-muted';
const LAST_VISIT_KEY = 'newsroom-last-visit';

export function loadMuted(): string[] {
  try {
    const raw = window.localStorage.getItem(MUTED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const clean = normalizeKeyword(item);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= 60) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function saveMuted(muted: string[]): void {
  try {
    window.localStorage.setItem(MUTED_KEY, JSON.stringify(muted.slice(0, 60)));
  } catch {
    // Ignore storage errors.
  }
}

export function loadPreviousVisitAt(): number {
  try {
    const raw = window.localStorage.getItem(LAST_VISIT_KEY);
    const ts = raw ? Number(raw) : 0;
    return Number.isFinite(ts) && ts > 0 ? ts : 0;
  } catch {
    return 0;
  }
}

export function markCurrentVisit(now = Date.now()): void {
  try {
    window.localStorage.setItem(LAST_VISIT_KEY, String(now));
  } catch {
    // Ignore storage errors.
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesFollowedKeyword(text: string, keywordLower: string, keywordStem: string): boolean {
  if (!text || !keywordLower) return false;
  const hay = text.toLowerCase();

  // For non-ASCII scripts (e.g. Hindi Devanagari), use direct substring match.
  const isAscii = /^[a-z0-9\s.'-]+$/.test(keywordLower);
  if (!isAscii) {
    return hay.includes(keywordLower);
  }

  // Boundary-aware match avoids short keywords like "ai" matching "said" or "rain".
  const pattern = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(keywordLower)}(?:$|[^a-z0-9])`, 'i');
  if (pattern.test(hay)) return true;

  // Light stem match for single-word keywords >= 4 chars (e.g. "rocket" ↔ "rockets").
  if (!keywordLower.includes(' ') && keywordStem.length >= 4) {
    const stemPattern = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(keywordStem)}[a-z]{0,4}(?:$|[^a-z0-9])`, 'i');
    if (stemPattern.test(hay)) return true;
  }

  return false;
}

export function isStoryMuted(
  story: Pick<Story, 'headline' | 'headlineHi' | 'summaryEn' | 'summaryHi' | 'source' | 'category'>,
  mutedTerms: string[],
): boolean {
  if (mutedTerms.length === 0) return false;
  const combined = `${story.headline} ${story.headlineHi} ${story.summaryEn} ${story.summaryHi} ${story.source} ${story.category}`;
  for (const term of mutedTerms) {
    const lower = normalizeKeyword(term).toLowerCase();
    if (!lower) continue;
    if (matchesFollowedKeyword(combined, lower, stemToken(lower))) {
      return true;
    }
  }
  return false;
}

export interface PreferenceProfile {
  hasSignals: boolean;
  followedKeywords: string[];
  sourceWeights: Record<string, number>;
  keywordWeights: Record<string, number>;
  entityWeights: Record<string, number>;
  bigramWeights: Record<string, number>;
}

export function buildPreferenceProfile(
  votes: VotesMap,
  savedStories: StorySnapshot[],
  signals: Record<string, SignalRecord>,
  storiesById: Map<string, Story>,
  reads: Record<string, ReadSignalRecord> = {},
  followedKeywords: string[] = [],
): PreferenceProfile {
  const sourceWeights: Record<string, number> = {};
  const keywordWeights: Record<string, number> = {};
  const entityWeights: Record<string, number> = {};
  const bigramWeights: Record<string, number> = {};
  let signalCount = 0;

  // Cross-category signal accumulation: category tag is intentionally ignored so
  // likes, saves, and dislikes match strictly on topic keywords, entities, phrases, and source.
  const applySignal = (
    item: Pick<Story, 'source' | 'headline' | 'summaryEn'>,
    multiplier: number,
  ) => {
    signalCount += 1;
    const f = extractStoryFeatures(item);

    sourceWeights[f.sourceKey] = (sourceWeights[f.sourceKey] ?? 0) + multiplier * 0.9;

    for (const kw of f.headlineKeywords) {
      keywordWeights[kw] = (keywordWeights[kw] ?? 0) + multiplier * 2.0;
    }
    for (const kw of f.summaryKeywords) {
      keywordWeights[kw] = (keywordWeights[kw] ?? 0) + multiplier * 1.0;
    }
    for (const ent of f.entities) {
      entityWeights[ent] = (entityWeights[ent] ?? 0) + multiplier * 2.4;
    }
    for (const bg of f.bigrams) {
      bigramWeights[bg] = (bigramWeights[bg] ?? 0) + multiplier * 3.0;
    }
  };

  for (const [id, vote] of Object.entries(votes)) {
    const item = storiesById.get(id) ?? signals[id];
    if (!item) continue;
    if (vote === 'like') {
      applySignal(item, 1);
    } else {
      applySignal(item, -1.5);
    }
  }

  // Save carries exactly double the weight of Like.
  for (const saved of savedStories) {
    applySignal(saved, 2);
  }

  // Reading clicks carry strong cross-category interest:
  // opening full details = +1.5, clicking through to the Original article = +2.5.
  for (const read of Object.values(reads)) {
    const mult = read.intent === 'original' ? 2.5 : 1.5;
    applySignal(read, mult);
  }

  const cleanedKeywords = followedKeywords
    .map((k) => normalizeKeyword(k).toLowerCase())
    .filter(Boolean);

  return {
    hasSignals: signalCount > 0 || cleanedKeywords.length > 0,
    followedKeywords: cleanedKeywords,
    sourceWeights,
    keywordWeights,
    entityWeights,
    bigramWeights,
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

  if (!profile.hasSignals) {
    const globalRaw = globalSignals?.[story.category] ?? 0;
    const globalScore = Math.max(-2, Math.min(2, globalRaw * 0.25));
    return recencyBoost + globalScore;
  }

  const f = extractStoryFeatures(story);

  // Pure cross-category parameter matching: keywords (headline 2x), entities, phrases (bigrams), and source.
  let kwSum = 0;
  for (const kw of f.headlineKeywords) {
    const w = profile.keywordWeights[kw];
    if (w) kwSum += w * 1.4;
  }
  for (const kw of f.summaryKeywords) {
    const w = profile.keywordWeights[kw];
    if (w) kwSum += w * 0.7;
  }
  const kwScore = Math.max(-18, Math.min(22, kwSum * 0.85));

  let entSum = 0;
  for (const ent of f.entities) {
    const w = profile.entityWeights[ent];
    if (w) entSum += w;
  }
  const entScore = Math.max(-16, Math.min(20, entSum * 0.9));

  let bgSum = 0;
  for (const bg of f.bigrams) {
    const w = profile.bigramWeights[bg];
    if (w) bgSum += w;
  }
  const bgScore = Math.max(-16, Math.min(24, bgSum));

  const srcRaw = profile.sourceWeights[f.sourceKey] ?? 0;
  const srcScore = Math.max(-5, Math.min(5, srcRaw * 0.7));

  // Explicit user-followed keywords always float matching stories to the top across all categories.
  let followBoost = 0;
  if (profile.followedKeywords.length > 0) {
    const headlineHay = `${story.headline} ${story.headlineHi}`;
    const bodyHay = `${story.summaryEn} ${story.summaryHi} ${story.source}`;
    for (const kw of profile.followedKeywords) {
      const stem = stemToken(kw);
      if (matchesFollowedKeyword(headlineHay, kw, stem)) {
        followBoost += 45;
      } else if (matchesFollowedKeyword(bodyHay, kw, stem)) {
        followBoost += 26;
      }
    }
    followBoost = Math.min(140, followBoost);
  }

  // Soft negative preferences shouldn't bury a story that matches a user-followed keyword.
  const combinedBase = followBoost > 0 ? Math.max(0, kwScore + entScore + bgScore + srcScore) : kwScore + entScore + bgScore + srcScore;

  return recencyBoost + combinedBase + followBoost;
}

const READING_META_KEY = 'newsroom-reading-meta';
const MAX_ACTIVE_DAYS = 730;
const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface ReadingMeta {
  activeDays: string[];
  lifetimeCount: number;
}

export interface CategoryStat {
  category: Story['category'];
  count: number;
  percent: number;
}

export interface DayActivity {
  dateKey: string;
  label: string;
  active: boolean;
  isToday: boolean;
}

export interface ReadingStats {
  totalRead: number;
  readToday: number;
  currentStreak: number;
  longestStreak: number;
  preferredCategories: CategoryStat[];
  last7Days: DayActivity[];
}

export function toLocalDayKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function dayKeyToOrdinal(dayKey: string): number {
  const [y, m, d] = dayKey.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

export function loadReadingMeta(): ReadingMeta {
  try {
    const raw = window.localStorage.getItem(READING_META_KEY);
    if (!raw) return { activeDays: [], lifetimeCount: 0 };
    const parsed = JSON.parse(raw) as Partial<ReadingMeta>;
    const activeDays = Array.isArray(parsed.activeDays)
      ? [...new Set(parsed.activeDays.filter((d): d is string => typeof d === 'string' && DAY_KEY_RE.test(d)))].sort().slice(-MAX_ACTIVE_DAYS)
      : [];
    const lifetimeCount =
      typeof parsed.lifetimeCount === 'number' && Number.isFinite(parsed.lifetimeCount) && parsed.lifetimeCount >= 0
        ? Math.trunc(parsed.lifetimeCount)
        : 0;
    return { activeDays, lifetimeCount };
  } catch {
    return { activeDays: [], lifetimeCount: 0 };
  }
}

export function saveReadingMeta(meta: ReadingMeta): void {
  try {
    const activeDays = [...new Set(meta.activeDays.filter((d) => DAY_KEY_RE.test(d)))]
      .sort()
      .slice(-MAX_ACTIVE_DAYS);
    window.localStorage.setItem(
      READING_META_KEY,
      JSON.stringify({
        activeDays,
        lifetimeCount: Math.max(0, Math.trunc(meta.lifetimeCount)),
      }),
    );
  } catch {
    // Ignore storage errors.
  }
}

export function computeReadingStats(
  reads: Record<string, ReadSignalRecord>,
  storyLookup: Map<string, Pick<Story, 'category'>>,
  meta: ReadingMeta,
  lang: 'en' | 'hi',
  now = Date.now(),
): ReadingStats {
  const readEntries = Object.values(reads);
  const todayKey = toLocalDayKey(now);
  const todayOrdinal = dayKeyToOrdinal(todayKey);

  const activeDaySet = new Set<string>(meta.activeDays.filter((d) => DAY_KEY_RE.test(d)));
  const categoryCounts = new Map<Story['category'], number>();
  let readToday = 0;

  for (const record of readEntries) {
    if (record.at > 0) {
      const key = toLocalDayKey(record.at);
      activeDaySet.add(key);
      if (key === todayKey) readToday += 1;
    }
    const category = record.category ?? storyLookup.get(record.id)?.category;
    if (category) {
      categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
    }
  }

  const ordinals = [...activeDaySet]
    .map(dayKeyToOrdinal)
    .filter((n) => Number.isFinite(n) && n <= todayOrdinal)
    .sort((a, b) => a - b);

  let longestStreak = 0;
  let running = 0;
  for (let i = 0; i < ordinals.length; i += 1) {
    if (i > 0 && ordinals[i] - ordinals[i - 1] === 1) {
      running += 1;
    } else {
      running = 1;
    }
    if (running > longestStreak) longestStreak = running;
  }

  let currentStreak = 0;
  if (ordinals.length > 0) {
    const lastOrd = ordinals[ordinals.length - 1];
    // Streak stays active if the reader read today or yesterday.
    if (todayOrdinal - lastOrd <= 1) {
      currentStreak = 1;
      for (let i = ordinals.length - 1; i > 0; i -= 1) {
        if (ordinals[i] - ordinals[i - 1] === 1) {
          currentStreak += 1;
        } else {
          break;
        }
      }
    }
  }

  const categorizedTotal = [...categoryCounts.values()].reduce((sum, n) => sum + n, 0);
  const preferredCategories: CategoryStat[] = [...categoryCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([category, count]) => ({
      category,
      count,
      percent: categorizedTotal > 0 ? Math.round((count / categorizedTotal) * 100) : 0,
    }));

  const dayFormatter = new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-US', {
    weekday: 'narrow',
  });
  const last7Days: DayActivity[] = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const d = new Date(now);
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() - offset);
    const key = toLocalDayKey(d.getTime());
    last7Days.push({
      dateKey: key,
      label: dayFormatter.format(d),
      active: activeDaySet.has(key),
      isToday: offset === 0,
    });
  }

  return {
    totalRead: Math.max(readEntries.length, meta.lifetimeCount),
    readToday,
    currentStreak,
    longestStreak,
    preferredCategories,
    last7Days,
  };
}

