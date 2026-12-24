import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CATEGORIES,
  type Category,
  type CategorySignals,
  type Edition,
  type Language,
  type NewsApiResponse,
  type SignalAction,
  type Story,
} from './src/types.ts';
import { fetchAllFeeds, normalizePublisherImageUrl } from './server/feeds.ts';
import {
  computeCategoryCounts,
  createEmptySignals,
  incrementCategorySignal,
  loadEditionFromFirestore,
  loadSignalsFromFirestore,
  saveEditionToFirestore,
} from './server/firestore.ts';
import {
  canonicalizeUrl,
  enrichBatchWithGemini,
  hasDevanagari,
  mergeAndDeduplicateStories,
  pruneExpiredStories,
  translateParagraphsToHindi,
  translateStoriesToHindi,
} from './server/summarize.ts';
import { assertSafePublicUrl, fetchArticleDetails, fetchArticleLeadImage } from './server/article.ts';
import { loadJsonCache, saveJsonCache } from './server/cache.ts';
import { createRateLimiter } from './server/rateLimit.ts';
import { resolveVoice, synthesizeStoryAudio } from './server/tts.ts';

const MAX_ARTICLE_HI_CACHE = 80;
const articleHiCache = new Map<string, string[]>(
  Object.entries(loadJsonCache<Record<string, string[]>>('articles-hi.json', {})).slice(-MAX_ARTICLE_HI_CACHE),
);

const PORT = Number.parseInt(process.env.PORT ?? '3000', 10) || 3000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const CLOCK_SKEW_BUFFER_MS = 5 * 1000;
const SCHEDULE_CHECK_MS = 15 * 60 * 1000;
const FALLBACK_RETRY_MS = 2 * 60 * 1000;
const READ_CACHE_MS = 15 * 1000;
const MAX_TRANSLATE_IDS = 45;
const MAX_TRANSLATION_CACHE = 2000;
const VALID_STORY_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_CATEGORIES = new Set<Category>(CATEGORIES);

// Save carries double the weight of Like (+2 vs +1); Dislike applies -1.
const ACTION_DELTAS: Record<SignalAction, number> = {
  like: 1,
  unlike: -1,
  save: 2,
  unsave: -2,
  dislike: -1,
  undislike: 1,
};

let inFlightRefresh: Promise<Edition | null> | null = null;
let memoryEdition: Edition | null = null;
let memorySignals: CategorySignals = createEmptySignals();
let lastFirestoreReadMs = 0;
let lastSignalsReadMs = 0;
let lastFailedRefreshMs = 0;

const translationCache = new Map<string, { headlineHi: string; summaryHi: string }>(
  Object.entries(
    loadJsonCache<Record<string, { headlineHi: string; summaryHi: string }>>('translations.json', {}),
  ).slice(-MAX_TRANSLATION_CACHE),
);
const inFlightTranslations = new Map<string, Promise<Record<string, { headlineHi: string; summaryHi: string }>>>();

let persistTranslationsTimer: ReturnType<typeof setTimeout> | null = null;
let persistArticlesTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersistTranslations() {
  if (persistTranslationsTimer) return;
  persistTranslationsTimer = setTimeout(() => {
    persistTranslationsTimer = null;
    saveJsonCache('translations.json', Object.fromEntries(translationCache.entries()));
  }, 1500);
  if (typeof persistTranslationsTimer.unref === 'function') persistTranslationsTimer.unref();
}

function schedulePersistArticles() {
  if (persistArticlesTimer) return;
  persistArticlesTimer = setTimeout(() => {
    persistArticlesTimer = null;
    saveJsonCache('articles-hi.json', Object.fromEntries(articleHiCache.entries()));
  }, 1500);
  if (typeof persistArticlesTimer.unref === 'function') persistArticlesTimer.unref();
}

const MAX_IMAGE_CACHE = 2000;
const MAX_IMAGE_MISS_CACHE = 800;
const IMAGE_MISS_TTL_MS = 30 * 60 * 1000;
const imageCacheByUrl = new Map<string, string>(
  Object.entries(loadJsonCache<Record<string, string>>('images.json', {}))
    .map(([k, v]) => [k, normalizePublisherImageUrl(v) ?? ''] as [string, string])
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    .slice(-MAX_IMAGE_CACHE),
);
const imageMissCache = new Map<string, number>();
const knownImageUrls = new Set<string>(imageCacheByUrl.values());
let inFlightImageBackfill: Promise<void> | null = null;
let lastImageBackfillAttemptMs = 0;
let persistImagesTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersistImages() {
  if (persistImagesTimer) return;
  persistImagesTimer = setTimeout(() => {
    persistImagesTimer = null;
    saveJsonCache('images.json', Object.fromEntries(imageCacheByUrl.entries()));
  }, 1500);
  if (typeof persistImagesTimer.unref === 'function') persistImagesTimer.unref();
}

function storeStoryImage(url: string, imageUrl: string | undefined): string | null {
  if (!url || !imageUrl) return null;
  const normalized = normalizePublisherImageUrl(imageUrl);
  if (!normalized) return null;
  const key = canonicalizeUrl(url);
  if (imageCacheByUrl.size >= MAX_IMAGE_CACHE && !imageCacheByUrl.has(key)) {
    const oldestKey = imageCacheByUrl.keys().next().value;
    if (oldestKey) imageCacheByUrl.delete(oldestKey);
  }
  imageCacheByUrl.set(key, normalized);
  knownImageUrls.add(normalized);
  imageMissCache.delete(key);
  schedulePersistImages();
  return normalized;
}

function recordImageMiss(url: string) {
  if (!url) return;
  const key = canonicalizeUrl(url);
  if (imageMissCache.size >= MAX_IMAGE_MISS_CACHE && !imageMissCache.has(key)) {
    const oldest = imageMissCache.keys().next().value;
    if (oldest) imageMissCache.delete(oldest);
  }
  imageMissCache.set(key, Date.now() + IMAGE_MISS_TTL_MS);
}

function isImageMissCached(url: string): boolean {
  const key = canonicalizeUrl(url);
  const exp = imageMissCache.get(key);
  if (!exp) return false;
  if (Date.now() > exp) {
    imageMissCache.delete(key);
    return false;
  }
  return true;
}

function isHotlinkProxyAllowed(rawUrl: string): boolean {
  if (knownImageUrls.has(rawUrl)) return true;
  if (memoryEdition?.stories.some((s) => s.imageUrl === rawUrl)) return true;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host.endsWith('.ndtvimg.com') ||
      host === 'ndtvimg.com' ||
      host.endsWith('.indianexpress.com') ||
      host.endsWith('.thgim.com') ||
      host.endsWith('.etimg.com') ||
      host.endsWith('.b-cdn.net')
    );
  } catch {
    return false;
  }
}

function getProxyReferer(url: URL): string {
  const host = url.hostname.toLowerCase();
  if (host.includes('ndtvimg.com')) return 'https://www.ndtv.com/';
  if (host.includes('indianexpress.com')) return 'https://indianexpress.com/';
  if (host.includes('thgim.com')) return 'https://www.thehindu.com/';
  if (host.includes('etimg.com')) return 'https://economictimes.indiatimes.com/';
  if (host.includes('toiimg.com')) return 'https://timesofindia.indiatimes.com/';
  if (host.includes('scx1.b-cdn.net') || host.includes('scx2.b-cdn.net')) return 'https://phys.org/';
  return `${url.protocol}//${url.host}/`;
}

async function resolveMissingImagesForStories(targetStories: Story[], concurrency = 5): Promise<Record<string, string>> {
  const results: Record<string, string> = {};
  const queue: Story[] = [];

  for (const story of targetStories) {
    const existing = story.imageUrl ? normalizePublisherImageUrl(story.imageUrl) : null;
    if (existing) {
      knownImageUrls.add(existing);
      results[story.id] = existing;
      continue;
    }
    const cached = imageCacheByUrl.get(canonicalizeUrl(story.url));
    if (cached) {
      knownImageUrls.add(cached);
      results[story.id] = cached;
      continue;
    }
    if (!isImageMissCached(story.url)) {
      queue.push(story);
    }
  }

  let idx = 0;
  const workerCount = Math.min(concurrency, queue.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (idx < queue.length) {
        const story = queue[idx];
        idx += 1;
        const found = await fetchArticleLeadImage(story.id, story.url);
        if (found) {
          const saved = storeStoryImage(story.url, found);
          if (saved) results[story.id] = saved;
        } else {
          recordImageMiss(story.url);
        }
      }
    }),
  );

  if (Object.keys(results).length > 0 && memoryEdition) {
    memoryEdition = {
      ...memoryEdition,
      stories: applyCachedTranslations(memoryEdition.stories),
    };
  }
  return results;
}

function startImageBackfillIfNeeded(stories: Story[]) {
  const now = Date.now();
  if (inFlightImageBackfill || now - lastImageBackfillAttemptMs < 15 * 60 * 1000) return;
  const missingCount = stories.reduce((count, s) => count + (s.imageUrl ? 0 : 1), 0);
  if (missingCount < Math.max(8, Math.floor(stories.length * 0.15))) return;

  lastImageBackfillAttemptMs = now;
  inFlightImageBackfill = fetchAllFeeds()
    .then(async ({ items }) => {
      let added = 0;
      for (const item of items) {
        if (item.imageUrl) {
          const key = canonicalizeUrl(item.url);
          if (!imageCacheByUrl.has(key)) added += 1;
          storeStoryImage(item.url, item.imageUrl);
        }
      }
      if (added > 0 && memoryEdition) {
        memoryEdition = {
          ...memoryEdition,
          stories: applyCachedTranslations(memoryEdition.stories),
        };
      }
      const stillMissing = (memoryEdition?.stories ?? stories)
        .filter((s) => !s.imageUrl && !isImageMissCached(s.url) && !s.url.includes('news.google.com'))
        .slice(0, 24);
      if (stillMissing.length > 0) {
        await resolveMissingImagesForStories(stillMissing, 4);
      }
    })
    .catch(() => {
      // Ignore transient errors during background image backfill.
    })
    .finally(() => {
      inFlightImageBackfill = null;
    });
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function getSafeBaseUrl(req: express.Request): string {
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl && /^https?:\/\/[^/]+/i.test(envUrl)) {
    return envUrl.replace(/\/$/, '');
  }
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = typeof protoHeader === 'string' && protoHeader.split(',')[0].trim() === 'https'
    ? 'https'
    : 'http';
  const hostHeader = req.headers['x-forwarded-host'] ?? req.headers.host ?? `localhost:${PORT}`;
  const host = String(hostHeader).split(',')[0].trim().replace(/[^a-zA-Z0-9.:-]/g, '');
  return `${proto}://${host || `localhost:${PORT}`}`;
}

export function injectStoryMeta(
  html: string,
  story: Story,
  pageUrl: string,
  baseUrl: string,
): string {
  const title = escapeHtmlAttr(`${story.headline} — Newsroom`);
  const rawSummary = (story.summaryEn || `${story.source} — Read the full story on Newsroom.`).trim();
  const desc = escapeHtmlAttr(rawSummary.slice(0, 320));
  const safeUrl = escapeHtmlAttr(pageUrl);
  const preferredImage =
    story.imageUrl && /^https?:\/\/.+/i.test(story.imageUrl)
      ? story.imageUrl
      : `${baseUrl}/pwa-512x512.png`;
  const safeImageUrl = escapeHtmlAttr(preferredImage);
  return html
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${title}</title>`)
    .replace(
      /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="description" content="${desc}" />`,
    )
    .replace(
      /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta property="og:title" content="${title}" />`,
    )
    .replace(
      /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta property="og:description" content="${desc}" />`,
    )
    .replace(
      /<meta\s+property="og:image"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta property="og:image" content="${safeImageUrl}" />`,
    )
    .replace(
      /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="twitter:title" content="${title}" />`,
    )
    .replace(
      /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="twitter:description" content="${desc}" />`,
    )
    .replace(
      /<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/?>/i,
      () => `<meta name="twitter:image" content="${safeImageUrl}" />`,
    )
    .replace(
      /<\/head>/i,
      () => `  <meta property="og:url" content="${safeUrl}" />\n    <link rel="canonical" href="${safeUrl}" />\n  </head>`,
    );
}

function applyCachedTranslations(stories: Story[]): Story[] {
  return stories.map((story) => {
    const cached =
      story.headlineHi && (!story.summaryEn || story.summaryHi)
        ? undefined
        : translationCache.get(story.id);
    const normalizedExisting = story.imageUrl ? normalizePublisherImageUrl(story.imageUrl) : null;
    const cachedImage = normalizedExisting
      ? undefined
      : imageCacheByUrl.get(canonicalizeUrl(story.url));
    const finalImage = normalizedExisting || cachedImage || undefined;
    if (finalImage) knownImageUrls.add(finalImage);

    const imageChanged = finalImage !== story.imageUrl;
    if (!cached && !imageChanged) return story;
    const next: Story = {
      ...story,
      ...(cached
        ? {
            headlineHi: story.headlineHi || cached.headlineHi,
            summaryHi: story.summaryHi || cached.summaryHi,
          }
        : {}),
    };
    if (finalImage) {
      next.imageUrl = finalImage;
    } else {
      delete next.imageUrl;
    }
    return next;
  });
}

function storeTranslation(id: string, value: { headlineHi: string; summaryHi: string }) {
  if (!value.headlineHi && !value.summaryHi) return;
  if (translationCache.size >= MAX_TRANSLATION_CACHE) {
    const oldestKey = translationCache.keys().next().value;
    if (oldestKey) translationCache.delete(oldestKey);
  }
  translationCache.set(id, value);
  schedulePersistTranslations();
}

async function getGlobalSignals(): Promise<CategorySignals> {
  const now = Date.now();
  if (now - lastSignalsReadMs < READ_CACHE_MS) {
    return memorySignals;
  }
  const remote = await loadSignalsFromFirestore();
  memorySignals = remote;
  lastSignalsReadMs = now;
  return memorySignals;
}

async function getSavedEdition(): Promise<Edition | null> {
  const now = Date.now();
  if (memoryEdition && now - lastFirestoreReadMs < READ_CACHE_MS) {
    return memoryEdition;
  }
  try {
    const remote = await loadEditionFromFirestore();
    lastFirestoreReadMs = now;
    if (remote) {
      const freshStories = pruneExpiredStories(applyCachedTranslations(remote.stories));
      memoryEdition = {
        ...remote,
        stories: freshStories,
        totalCount: freshStories.length,
        categoryCounts: computeCategoryCounts(freshStories),
      };
    }
    return memoryEdition;
  } catch (error) {
    console.warn(
      '[server] Firestore read error:',
      error instanceof Error ? error.message : String(error),
    );
    return memoryEdition;
  }
}

async function runRefresh(existing: Edition | null): Promise<Edition | null> {
  try {
    const [{ items, succeededFeeds }, globalSignals] = await Promise.all([
      fetchAllFeeds(),
      getGlobalSignals(),
    ]);

    if (items.length === 0) {
      console.warn('[server] All RSS feeds failed or returned empty.');
      lastFailedRefreshMs = Date.now();
      return existing;
    }

    for (const item of items) {
      if (item.imageUrl) {
        storeStoryImage(item.url, item.imageUrl);
      }
    }

    const merged = mergeAndDeduplicateStories(existing?.stories ?? [], items, globalSignals);
    if (merged.length === 0) {
      lastFailedRefreshMs = Date.now();
      return existing;
    }

    const { stories: enriched, isAiGenerated } = await enrichBatchWithGemini(merged, globalSignals);
    const withCache = applyCachedTranslations(enriched);
    const categoryCounts = computeCategoryCounts(withCache);
    const totalCount = withCache.length;

    const savedOk = await saveEditionToFirestore({
      stories: withCache,
      isAiGenerated,
      feedCount: succeededFeeds,
      fetchedCount: items.length,
    });

    const updatedAtMs = Date.now();
    const nextEdition: Edition = {
      stories: withCache,
      updatedAt: new Date(updatedAtMs).toISOString(),
      updatedAtMs,
      isAiGenerated,
      feedCount: succeededFeeds,
      fetchedCount: items.length,
      totalCount,
      categoryCounts,
    };

    memoryEdition = nextEdition;
    if (savedOk) {
      lastFirestoreReadMs = updatedAtMs;
      lastFailedRefreshMs = 0;
    } else {
      // Retry persisting to Firestore after a short backoff if write failed.
      lastFailedRefreshMs = updatedAtMs;
    }

    console.log(
      `[server] Refresh complete: ${succeededFeeds} feeds, ${items.length} fetched, ${totalCount} stored (max 7d), ai=${isAiGenerated}, saved=${savedOk}`,
    );
    return nextEdition;
  } catch (error) {
    console.warn('[server] Refresh failed:', error instanceof Error ? error.message : String(error));
    lastFailedRefreshMs = Date.now();
    return existing;
  }
}

function startSingleFlightRefresh(existing: Edition | null): Promise<Edition | null> {
  if (!inFlightRefresh) {
    inFlightRefresh = runRefresh(existing).finally(() => {
      inFlightRefresh = null;
    });
  }
  return inFlightRefresh;
}

function toResponse(
  edition: Edition,
  refreshing: boolean,
  globalSignals: CategorySignals,
): NewsApiResponse {
  const activeStories = pruneExpiredStories(applyCachedTranslations(edition.stories));
  if (!process.env.VERCEL) {
    startImageBackfillIfNeeded(activeStories);
  }
  return {
    stories: activeStories,
    updatedAt: edition.updatedAt,
    refreshing,
    isAiGenerated: edition.isAiGenerated,
    totalCount: activeStories.length,
    categoryCounts: computeCategoryCounts(activeStories),
    globalSignals,
  };
}

export async function findStoryById(storyId: string): Promise<Story | null> {
  if (!storyId || !VALID_STORY_ID.test(storyId)) return null;
  const saved = await getSavedEdition();
  return saved?.stories.find((s) => s.id === storyId) ?? null;
}

export function createApiApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16kb' }));

  const signalLimiter = createRateLimiter({ windowMs: 60_000, max: 60, name: 'signal' });
  const translateLimiter = createRateLimiter({ windowMs: 60_000, max: 30, name: 'translate' });
  const ttsLimiter = createRateLimiter({ windowMs: 60_000, max: 25, name: 'tts' });
  const articleLimiter = createRateLimiter({ windowMs: 60_000, max: 40, name: 'article' });
  const imagesLimiter = createRateLimiter({ windowMs: 60_000, max: 50, name: 'images' });
  const imageProxyLimiter = createRateLimiter({ windowMs: 60_000, max: 180, name: 'image-proxy' });

  // Dynamic XML sitemap listing home page and recent stories for search engines.
  app.get('/sitemap.xml', async (req, res) => {
    const baseUrl = getSafeBaseUrl(req);
    const saved = await getSavedEdition();
    const urls: string[] = [
      `<url><loc>${escapeXml(`${baseUrl}/`)}</loc><changefreq>hourly</changefreq><priority>1.0</priority></url>`,
    ];
    for (const story of (saved?.stories ?? []).slice(0, 200)) {
      if (!VALID_STORY_ID.test(story.id)) continue;
      const lastmod = !Number.isNaN(Date.parse(story.publishedAt))
        ? `<lastmod>${escapeXml(new Date(story.publishedAt).toISOString())}</lastmod>`
        : '';
      urls.push(
        `<url><loc>${escapeXml(`${baseUrl}/?story=${encodeURIComponent(story.id)}`)}</loc>${lastmod}<changefreq>daily</changefreq><priority>0.6</priority></url>`,
      );
    }
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`,
    );
  });

  app.get('/api/news', async (_req, res) => {
    const [saved, globalSignals] = await Promise.all([getSavedEdition(), getGlobalSignals()]);
    const now = Date.now();

    if (!saved) {
      const created = await startSingleFlightRefresh(null);
      if (!created) {
        res.status(503).json({ error: 'Unable to load news right now.' });
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json(toResponse(created, false, globalSignals));
      return;
    }

    // Pull fresh news strictly whenever the stored edition is more than 1 hour old
    // (+ 5s clock-skew buffer matching Firestore rules), regardless of Gemini quota state.
    const isStale = now - saved.updatedAtMs >= ONE_HOUR_MS + CLOCK_SKEW_BUFFER_MS;
    const inBackoff = lastFailedRefreshMs > 0 && now - lastFailedRefreshMs < FALLBACK_RETRY_MS;

    if (inFlightRefresh) {
      res.setHeader('Cache-Control', 'no-store');
      res.json(toResponse(saved, true, globalSignals));
      return;
    }

    if (isStale && !inBackoff) {
      if (process.env.VERCEL) {
        const refreshed = await startSingleFlightRefresh(saved);
        res.setHeader('Cache-Control', 'no-store');
        res.json(toResponse(refreshed ?? saved, false, globalSignals));
        return;
      }
      void startSingleFlightRefresh(saved);
      res.setHeader('Cache-Control', 'no-store');
      res.json(toResponse(saved, true, globalSignals));
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json(toResponse(saved, false, globalSignals));
  });

  app.post('/api/signal', signalLimiter, async (req, res) => {
    const body = req.body as { category?: unknown; action?: unknown } | undefined;
    const category = body?.category as Category | undefined;
    const action = body?.action as SignalAction | undefined;

    if (!category || !VALID_CATEGORIES.has(category)) {
      res.status(400).json({ error: 'Invalid category.' });
      return;
    }
    if (!action || !(action in ACTION_DELTAS)) {
      res.status(400).json({ error: 'Invalid action.' });
      return;
    }

    const delta = ACTION_DELTAS[action];
    const updated = await incrementCategorySignal(category, delta);
    if (updated) {
      memorySignals = updated;
      lastSignalsReadMs = Date.now();
    } else {
      memorySignals = {
        ...memorySignals,
        [category]: Math.max(-100000, Math.min(100000, memorySignals[category] + delta)),
      };
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({ globalSignals: memorySignals });
  });

  app.post('/api/translate', translateLimiter, async (req, res) => {
    const body = req.body as {
      ids?: unknown;
      items?: unknown;
    } | undefined;
    const rawIds = body?.ids;
    if (!Array.isArray(rawIds)) {
      res.status(400).json({ error: 'Invalid request body.' });
      return;
    }

    const fallbackById = new Map<string, Story>();
    if (Array.isArray(body?.items)) {
      for (const raw of body.items.slice(0, MAX_TRANSLATE_IDS)) {
        if (!raw || typeof raw !== 'object') continue;
        const entry = raw as { id?: unknown; headline?: unknown; summaryEn?: unknown };
        if (typeof entry.id !== 'string' || !VALID_STORY_ID.test(entry.id)) continue;
        const headline = typeof entry.headline === 'string' ? entry.headline.trim().slice(0, 300) : '';
        if (!headline) continue;
        const summaryEn = typeof entry.summaryEn === 'string' ? entry.summaryEn.trim().slice(0, 400) : '';
        fallbackById.set(entry.id, {
          id: entry.id,
          headline,
          headlineHi: '',
          summaryEn,
          summaryHi: '',
          source: '',
          url: '',
          publishedAt: '',
          category: 'World',
        });
      }
    }

    const requestedIds = [
      ...new Set(
        rawIds
          .filter((id): id is string => typeof id === 'string' && VALID_STORY_ID.test(id))
          .slice(0, MAX_TRANSLATE_IDS),
      ),
    ];

    if (requestedIds.length === 0) {
      res.json({ translations: {} });
      return;
    }

    const edition = await getSavedEdition();
    const byId = new Map<string, Story>((edition?.stories ?? []).map((s) => [s.id, s]));
    const translations: Record<string, { headlineHi: string; summaryHi: string }> = {};
    const toTranslate: Story[] = [];

    for (const id of requestedIds) {
      const story = byId.get(id) ?? fallbackById.get(id);
      if (!story) continue;
      const storyHasValidHi =
        Boolean(story.headlineHi && hasDevanagari(story.headlineHi)) &&
        (!story.summaryEn.trim() || Boolean(story.summaryHi && hasDevanagari(story.summaryHi)));
      if (storyHasValidHi) {
        translations[id] = { headlineHi: story.headlineHi, summaryHi: story.summaryHi };
        continue;
      }
      const cached = translationCache.get(id);
      const cachedValid =
        Boolean(cached?.headlineHi && hasDevanagari(cached.headlineHi)) &&
        (!story.summaryEn.trim() || Boolean(cached?.summaryHi && hasDevanagari(cached.summaryHi)));
      if (cached && cachedValid) {
        translations[id] = cached;
        continue;
      }
      toTranslate.push(story);
    }

    if (toTranslate.length > 0) {
      const batchKey = toTranslate
        .map((s) => s.id)
        .sort()
        .join(',');

      let pending = inFlightTranslations.get(batchKey);
      if (!pending) {
        pending = translateStoriesToHindi(toTranslate).finally(() => {
          inFlightTranslations.delete(batchKey);
        });
        inFlightTranslations.set(batchKey, pending);
      }

      const fresh = await pending;
      for (const [id, val] of Object.entries(fresh)) {
        storeTranslation(id, val);
        translations[id] = val;
      }

      if (memoryEdition) {
        memoryEdition = {
          ...memoryEdition,
          stories: applyCachedTranslations(memoryEdition.stories),
        };
      }
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({ translations });
  });

  app.post('/api/tts', ttsLimiter, async (req, res) => {
    const body = req.body as { id?: unknown; lang?: unknown; voice?: unknown } | undefined;
    const id = typeof body?.id === 'string' && VALID_STORY_ID.test(body.id) ? body.id : '';
    const lang: Language = body?.lang === 'hi' ? 'hi' : 'en';
    const voice = resolveVoice(body?.voice, lang);

    if (!id) {
      res.status(400).json({ error: 'Invalid story id.' });
      return;
    }

    const edition = await getSavedEdition();
    const story = edition?.stories.find((s) => s.id === id);
    if (!story) {
      res.status(404).json({ error: 'Story not found.' });
      return;
    }

    let headline = story.headline;
    let summary = story.summaryEn;

    if (lang === 'hi') {
      let hiHeadline = story.headlineHi && hasDevanagari(story.headlineHi) ? story.headlineHi : '';
      let hiSummary = story.summaryHi && hasDevanagari(story.summaryHi) ? story.summaryHi : '';
      if (!hiHeadline || (story.summaryEn.trim() && !hiSummary)) {
        const cached = translationCache.get(story.id);
        if (cached && hasDevanagari(cached.headlineHi)) {
          hiHeadline = hiHeadline || cached.headlineHi;
          hiSummary = hiSummary || (hasDevanagari(cached.summaryHi) ? cached.summaryHi : '');
        }
        if (!hiHeadline || (story.summaryEn.trim() && !hiSummary)) {
          const translated = await translateStoriesToHindi([story]);
          const item = translated[story.id];
          if (item && hasDevanagari(item.headlineHi)) {
            storeTranslation(story.id, item);
            hiHeadline = hiHeadline || item.headlineHi;
            hiSummary = hiSummary || item.summaryHi;
          }
        }
      }
      headline = hiHeadline || story.headline;
      summary = hiSummary || story.summaryEn;
    }

    const synthesized = await synthesizeStoryAudio({
      storyId: story.id,
      headline,
      summary,
      lang,
      voice,
    });

    if (!synthesized.ok) {
      if (synthesized.rateLimited) {
        res.status(429).json({ error: 'Audio rate limit reached.' });
      } else {
        res.status(503).json({ error: 'Audio unavailable.' });
      }
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      audioBase64: synthesized.audioBase64,
      mimeType: synthesized.mimeType,
      voice: synthesized.voice,
      headline,
      summary,
    });
  });

  app.post('/api/article', articleLimiter, async (req, res) => {
    const body = req.body as { id?: unknown; lang?: unknown } | undefined;
    const id = typeof body?.id === 'string' && VALID_STORY_ID.test(body.id) ? body.id : '';
    const lang: Language = body?.lang === 'hi' ? 'hi' : 'en';

    if (!id) {
      res.status(400).json({ error: 'Invalid story id.' });
      return;
    }

    const edition = await getSavedEdition();
    const story = edition?.stories.find((s) => s.id === id);
    if (!story) {
      res.status(404).json({ error: 'Story not found.' });
      return;
    }

    const details = await fetchArticleDetails(story.id, story.url, story.summaryEn);
    if (details.imageUrl) {
      storeStoryImage(story.url, details.imageUrl);
    }
    let paragraphs = details.paragraphs;
    let translated = false;

    if (lang === 'hi' && paragraphs.length > 0) {
      const cachedHi = articleHiCache.get(story.id);
      const cachedHiValid =
        cachedHi &&
        cachedHi.length > 0 &&
        cachedHi.filter((p) => hasDevanagari(p)).length >= Math.max(1, Math.ceil(cachedHi.length * 0.5));
      if (cachedHiValid) {
        paragraphs = cachedHi;
        translated = true;
      } else {
        const hiParagraphs = await translateParagraphsToHindi(paragraphs);
        if (hiParagraphs && hiParagraphs.length > 0) {
          if (articleHiCache.size >= MAX_ARTICLE_HI_CACHE) {
            const oldest = articleHiCache.keys().next().value;
            if (oldest) articleHiCache.delete(oldest);
          }
          articleHiCache.set(story.id, hiParagraphs);
          schedulePersistArticles();
          paragraphs = hiParagraphs;
          translated = true;
        }
      }
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      paragraphs,
      readTimeMinutes: details.readTimeMinutes,
      extracted: details.extracted,
      translated,
      ...(details.imageUrl ? { imageUrl: details.imageUrl } : {}),
    });
  });

  app.post('/api/images', imagesLimiter, async (req, res) => {
    const body = req.body as { ids?: unknown } | undefined;
    if (!Array.isArray(body?.ids)) {
      res.status(400).json({ error: 'Invalid request body.' });
      return;
    }
    const requestedIds = [
      ...new Set(
        body.ids
          .filter((id): id is string => typeof id === 'string' && VALID_STORY_ID.test(id))
          .slice(0, 12),
      ),
    ];
    if (requestedIds.length === 0) {
      res.json({ images: {} });
      return;
    }
    const edition = await getSavedEdition();
    const byId = new Map<string, Story>((edition?.stories ?? []).map((s) => [s.id, s]));
    const targetStories = requestedIds
      .map((id) => byId.get(id))
      .filter((s): s is Story => Boolean(s));

    const images = await resolveMissingImagesForStories(targetStories, 5);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ images });
  });

  app.get('/api/image-proxy', imageProxyLimiter, async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl || rawUrl.length > 1000) {
      res.status(400).end();
      return;
    }
    const normalized = normalizePublisherImageUrl(rawUrl);
    if (!normalized || !isHotlinkProxyAllowed(normalized)) {
      res.status(403).end();
      return;
    }

    let currentUrl = await assertSafePublicUrl(normalized);
    if (!currentUrl) {
      res.status(403).end();
      return;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const maxBytes = 4_000_000;

    try {
      let response: Response | null = null;
      for (let hops = 0; hops <= 3; hops += 1) {
        const upstream = await fetch(currentUrl.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
            Referer: getProxyReferer(currentUrl),
          },
        });
        if (upstream.status >= 300 && upstream.status < 400) {
          const location = upstream.headers.get('location');
          if (!location) break;
          const safeNext = await assertSafePublicUrl(new URL(location, currentUrl).toString());
          if (!safeNext) break;
          currentUrl = safeNext;
          continue;
        }
        response = upstream;
        break;
      }

      if (!response || !response.ok) {
        res.status(404).end();
        return;
      }
      const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
      if (!contentType.startsWith('image/') && contentType !== 'application/octet-stream') {
        res.status(415).end();
        return;
      }
      const buf = Buffer.from(await response.arrayBuffer());
      if (buf.length === 0 || buf.length > maxBytes) {
        res.status(502).end();
        return;
      }
      res.setHeader('Content-Type', contentType === 'application/octet-stream' ? 'image/webp' : contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buf);
    } catch {
      res.status(502).end();
    } finally {
      clearTimeout(timeout);
    }
  });

  return app;
}

async function startServer() {
  const app = createApiApp();
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    // Inject dynamic OpenGraph / Twitter meta tags for shared /?story=<id> deep links.
    app.get('/', async (req, res, next) => {
      const rawStoryId = typeof req.query.story === 'string' ? req.query.story : '';
      if (!rawStoryId || !VALID_STORY_ID.test(rawStoryId)) {
        next();
        return;
      }
      try {
        const saved = await getSavedEdition();
        const story = saved?.stories.find((s) => s.id === rawStoryId);
        if (!story) {
          next();
          return;
        }
        const template = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, template);
        const baseUrl = getSafeBaseUrl(req);
        const pageUrl = `${baseUrl}/?story=${encodeURIComponent(story.id)}`;
        res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(injectStoryMeta(transformed, story, pageUrl, baseUrl));
      } catch {
        next();
      }
    });

    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { index: false }));
    app.get('*', async (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      const indexPath = path.resolve(distDir, 'index.html');
      const rawStoryId = typeof req.query.story === 'string' ? req.query.story : '';
      if (rawStoryId && VALID_STORY_ID.test(rawStoryId)) {
        try {
          const saved = await getSavedEdition();
          const story = saved?.stories.find((s) => s.id === rawStoryId);
          if (story) {
            const template = fs.readFileSync(indexPath, 'utf8');
            const baseUrl = getSafeBaseUrl(req);
            const pageUrl = `${baseUrl}/?story=${encodeURIComponent(story.id)}`;
            res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(injectStoryMeta(template, story, pageUrl, baseUrl));
            return;
          }
        } catch {
          // Fall through to default index.html.
        }
      }
      res.sendFile(indexPath);
    });
  }

  // Scheduled background hourly refresh check (keeps news fresh even between visits).
  const scheduleTimer = setInterval(async () => {
    try {
      if (inFlightRefresh) return;
      const saved = await getSavedEdition();
      const now = Date.now();
      const inBackoff = lastFailedRefreshMs > 0 && now - lastFailedRefreshMs < FALLBACK_RETRY_MS;
      if (inBackoff) return;
      if (!saved || now - saved.updatedAtMs >= ONE_HOUR_MS + CLOCK_SKEW_BUFFER_MS) {
        await startSingleFlightRefresh(saved);
      }
    } catch {
      // Errors are logged inside runRefresh.
    }
  }, SCHEDULE_CHECK_MS);
  if (typeof scheduleTimer.unref === 'function') {
    scheduleTimer.unref();
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Newsroom server listening on http://localhost:${PORT}`);
  });
}

const isDirectRun =
  !process.env.VERCEL &&
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  void startServer();
}
