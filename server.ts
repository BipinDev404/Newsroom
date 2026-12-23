import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { Edition, NewsApiResponse } from './src/types.ts';
import { fetchAllFeeds } from './server/feeds.ts';
import {
  loadLatestEditionFromFirestore,
  saveLatestEditionToFirestore,
} from './server/firestore.ts';
import { buildFallbackStories, curateAndSummarizeWithGemini } from './server/summarize.ts';

const PORT = Number.parseInt(process.env.PORT ?? '3000', 10) || 3000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const FALLBACK_RETRY_MS = 5 * 60 * 1000;
const READ_CACHE_MS = 10 * 1000;

let inFlightRefresh: Promise<Edition | null> | null = null;
let memoryEdition: Edition | null = null;
let lastFirestoreReadMs = 0;
let lastFailedRefreshMs = 0;

async function getSavedEdition(): Promise<Edition | null> {
  const now = Date.now();
  if (memoryEdition && now - lastFirestoreReadMs < READ_CACHE_MS) {
    return memoryEdition;
  }
  try {
    const remote = await loadLatestEditionFromFirestore();
    lastFirestoreReadMs = now;
    if (remote) {
      memoryEdition = remote;
    }
    return remote ?? memoryEdition;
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

    const aiStories = await curateAndSummarizeWithGemini(items);

    if (aiStories && aiStories.length > 0) {
      const savedOk = await saveLatestEditionToFirestore({
        stories: aiStories,
        isAiGenerated: true,
        feedCount: succeededFeeds,
        fetchedCount: items.length,
      });

      const updatedAtMs = Date.now();
      const nextEdition: Edition = {
        stories: aiStories,
        updatedAt: new Date(updatedAtMs).toISOString(),
        updatedAtMs,
        isAiGenerated: true,
        feedCount: succeededFeeds,
        fetchedCount: items.length,
      };

      memoryEdition = nextEdition;
      lastFirestoreReadMs = updatedAtMs;
      lastFailedRefreshMs = savedOk ? 0 : updatedAtMs;
      return nextEdition;
    }

    // Gemini failed: preserve existing saved news if available.
    lastFailedRefreshMs = Date.now();
    if (existing) {
      return existing;
    }

    // No saved news exists yet: show raw RSS headlines as fallback and save once.
    const fallbackStories = buildFallbackStories(items);
    if (fallbackStories.length === 0) {
      return null;
    }

    await saveLatestEditionToFirestore({
      stories: fallbackStories,
      isAiGenerated: false,
      feedCount: succeededFeeds,
      fetchedCount: items.length,
    });

    const updatedAtMs = Date.now();
    const fallbackEdition: Edition = {
      stories: fallbackStories,
      updatedAt: new Date(updatedAtMs).toISOString(),
      updatedAtMs,
      isAiGenerated: false,
      feedCount: succeededFeeds,
      fetchedCount: items.length,
    };

    memoryEdition = fallbackEdition;
    lastFirestoreReadMs = updatedAtMs;
    return fallbackEdition;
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
    stories: edition.stories,
    updatedAt: edition.updatedAt,
    refreshing,
    isAiGenerated: edition.isAiGenerated,
  };
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  app.get('/api/news', async (_req, res) => {
    const saved = await getSavedEdition();
    const now = Date.now();

    if (!saved) {
      // First visit ever: run one shared refresh and return it.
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
      // Kick off one background refresh while immediately returning saved news.
      void startSingleFlightRefresh(saved);
      res.setHeader('Cache-Control', 'no-store');
      res.json(toResponse(saved, true));
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json(toResponse(saved, false));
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
