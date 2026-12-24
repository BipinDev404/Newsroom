import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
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
import { fetchAllFeeds } from './server/feeds.ts';
import {
  computeCategoryCounts,
  createEmptySignals,
  incrementCategorySignal,
  loadEditionFromFirestore,
  loadSignalsFromFirestore,
  saveEditionToFirestore,
} from './server/firestore.ts';
import {
  enrichBatchWithGemini,
  mergeAndDeduplicateStories,
  pruneExpiredStories,
  translateParagraphsToHindi,
  translateStoriesToHindi,
} from './server/summarize.ts';
import { fetchArticleDetails } from './server/article.ts';
import { resolveVoice, synthesizeStoryAudio } from './server/tts.ts';

const articleHiCache = new Map<string, string[]>();
const MAX_ARTICLE_HI_CACHE = 80;

const PORT = Number.parseInt(process.env.PORT ?? '3000', 10) || 3000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const CLOCK_SKEW_BUFFER_MS = 5 * 1000;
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

const translationCache = new Map<string, { headlineHi: string; summaryHi: string }>();
const inFlightTranslations = new Map<string, Promise<Record<string, { headlineHi: string; summaryHi: string }>>>();

function applyCachedTranslations(stories: Story[]): Story[] {
  if (translationCache.size === 0) return stories;
  return stories.map((story) => {
    if (story.headlineHi && (!story.summaryEn || story.summaryHi)) return story;
    const cached = translationCache.get(story.id);
    if (!cached) return story;
    return {
      ...story,
      headlineHi: story.headlineHi || cached.headlineHi,
      summaryHi: story.summaryHi || cached.summaryHi,
    };
  });
}

function storeTranslation(id: string, value: { headlineHi: string; summaryHi: string }) {
  if (!value.headlineHi && !value.summaryHi) return;
  if (translationCache.size >= MAX_TRANSLATION_CACHE) {
    const oldestKey = translationCache.keys().next().value;
    if (oldestKey) translationCache.delete(oldestKey);
  }
  translationCache.set(id, value);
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

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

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
      void startSingleFlightRefresh(saved);
      res.setHeader('Cache-Control', 'no-store');
      res.json(toResponse(saved, true, globalSignals));
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json(toResponse(saved, false, globalSignals));
  });

  app.post('/api/signal', async (req, res) => {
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

  app.post('/api/translate', async (req, res) => {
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
      if (story.headlineHi && (!story.summaryEn || story.summaryHi)) {
        translations[id] = { headlineHi: story.headlineHi, summaryHi: story.summaryHi };
        continue;
      }
      const cached = translationCache.get(id);
      if (cached) {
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

  app.post('/api/tts', async (req, res) => {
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
      let hiHeadline = story.headlineHi;
      let hiSummary = story.summaryHi;
      if (!hiHeadline || (story.summaryEn && !hiSummary)) {
        const cached = translationCache.get(story.id);
        if (cached) {
          hiHeadline = hiHeadline || cached.headlineHi;
          hiSummary = hiSummary || cached.summaryHi;
        } else {
          const translated = await translateStoriesToHindi([story]);
          const item = translated[story.id];
          if (item) {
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
      mimeType: 'audio/wav',
      voice: synthesized.voice,
      headline,
      summary,
    });
  });

  app.post('/api/article', async (req, res) => {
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
    let paragraphs = details.paragraphs;
    let translated = false;

    if (lang === 'hi' && paragraphs.length > 0) {
      const cachedHi = articleHiCache.get(story.id);
      if (cachedHi && cachedHi.length > 0) {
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
    });
  });

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Newsroom server listening on http://localhost:${PORT}`);
  });
}

void startServer();
