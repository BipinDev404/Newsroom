import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { Edition, NewsApiResponse, Story } from './src/types.ts';
import { fetchAllFeeds } from './server/feeds.ts';
import {
  computeCategoryCounts,
  loadEditionFromFirestore,
  saveEditionToFirestore,
} from './server/firestore.ts';
import {
  enrichBatchWithGemini,
  mergeAndDeduplicateStories,
  translateStoriesToHindi,
} from './server/summarize.ts';

const PORT = Number.parseInt(process.env.PORT ?? '3000', 10) || 3000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const FALLBACK_RETRY_MS = 5 * 60 * 1000;
const READ_CACHE_MS = 15 * 1000;
const MAX_TRANSLATE_IDS = 45;
const MAX_TRANSLATION_CACHE = 2000;
const VALID_STORY_ID = /^[a-zA-Z0-9_-]{1,128}$/;

let inFlightRefresh: Promise<Edition | null> | null = null;
let memoryEdition: Edition | null = null;
let lastFirestoreReadMs = 0;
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

async function getSavedEdition(): Promise<Edition | null> {
  const now = Date.now();
  if (memoryEdition && now - lastFirestoreReadMs < READ_CACHE_MS) {
    return memoryEdition;
  }
  try {
    const remote = await loadEditionFromFirestore();
    lastFirestoreReadMs = now;
    if (remote) {
      memoryEdition = {
        ...remote,
        stories: applyCachedTranslations(remote.stories),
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
    const { items, succeededFeeds } = await fetchAllFeeds();
    if (items.length === 0) {
      console.warn('[server] All RSS feeds failed or returned empty.');
      lastFailedRefreshMs = Date.now();
      return existing;
    }

    const merged = mergeAndDeduplicateStories(existing?.stories ?? [], items);
    if (merged.length === 0) {
      lastFailedRefreshMs = Date.now();
      return existing;
    }

    const { stories: enriched, isAiGenerated } = await enrichBatchWithGemini(merged);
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
    lastFirestoreReadMs = updatedAtMs;
    lastFailedRefreshMs = savedOk && isAiGenerated ? 0 : updatedAtMs;

    console.log(
      `[server] Refresh complete: ${succeededFeeds} feeds, ${items.length} fetched, ${totalCount} stored, ai=${isAiGenerated}, saved=${savedOk}`,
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

function toResponse(edition: Edition, refreshing: boolean): NewsApiResponse {
  return {
    stories: applyCachedTranslations(edition.stories),
    updatedAt: edition.updatedAt,
    refreshing,
    isAiGenerated: edition.isAiGenerated,
    totalCount: edition.totalCount,
    categoryCounts: edition.categoryCounts,
  };
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/news', async (_req, res) => {
    const saved = await getSavedEdition();
    const now = Date.now();

    if (!saved) {
      const created = await startSingleFlightRefresh(null);
      if (!created) {
        res.status(503).json({ error: 'Unable to load news right now.' });
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json(toResponse(created, false));
      return;
    }

    const isStale =
      now - saved.updatedAtMs > ONE_HOUR_MS ||
      (!saved.isAiGenerated && now - saved.updatedAtMs > 65 * 1000);
    const inBackoff = lastFailedRefreshMs > 0 && now - lastFailedRefreshMs < FALLBACK_RETRY_MS;

    if (inFlightRefresh) {
      res.setHeader('Cache-Control', 'no-store');
      res.json(toResponse(saved, true));
      return;
    }

    if (isStale && !inBackoff) {
      void startSingleFlightRefresh(saved);
      res.setHeader('Cache-Control', 'no-store');
      res.json(toResponse(saved, true));
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json(toResponse(saved, false));
  });

  app.post('/api/translate', async (req, res) => {
    const rawIds = (req.body as { ids?: unknown } | undefined)?.ids;
    if (!Array.isArray(rawIds)) {
      res.status(400).json({ error: 'Invalid request body.' });
      return;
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
    if (!edition) {
      res.json({ translations: {} });
      return;
    }

    const byId = new Map<string, Story>(edition.stories.map((s) => [s.id, s]));
    const translations: Record<string, { headlineHi: string; summaryHi: string }> = {};
    const toTranslate: Story[] = [];

    for (const id of requestedIds) {
      const story = byId.get(id);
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
