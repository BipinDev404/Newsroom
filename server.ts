import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { Edition, NewsApiResponse } from './src/types.ts';
import { fetchAllFeeds } from './server/feeds.ts';
import {
  computeCategoryCounts,
  loadEditionFromFirestore,
  saveEditionToFirestore,
} from './server/firestore.ts';
import { enrichBatchWithGemini, mergeAndDeduplicateStories } from './server/summarize.ts';

const PORT = Number.parseInt(process.env.PORT ?? '3000', 10) || 3000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const FALLBACK_RETRY_MS = 5 * 60 * 1000;
const READ_CACHE_MS = 15 * 1000;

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
    const remote = await loadEditionFromFirestore();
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

    const merged = mergeAndDeduplicateStories(existing?.stories ?? [], items);
    if (merged.length === 0) {
      lastFailedRefreshMs = Date.now();
      return existing;
    }

    const { stories: enriched, isAiGenerated } = await enrichBatchWithGemini(merged);
    const categoryCounts = computeCategoryCounts(enriched);
    const totalCount = enriched.length;

    const savedOk = await saveEditionToFirestore({
      stories: enriched,
      isAiGenerated,
      feedCount: succeededFeeds,
      fetchedCount: items.length,
    });

    const updatedAtMs = Date.now();
    const nextEdition: Edition = {
      stories: enriched,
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
    stories: edition.stories,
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
