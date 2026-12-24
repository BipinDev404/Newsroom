import fs from 'node:fs';
import path from 'node:path';
import type express from 'express';
import { createApiApp, findStoryById, getSafeBaseUrl, injectStoryMeta } from '../server.ts';

const app = createApiApp();

async function handleStoryHtml(req: express.Request, res: express.Response) {
  const indexPath = path.resolve(process.cwd(), 'dist', 'index.html');
  const rawStoryId = typeof req.query.story === 'string' ? req.query.story : '';

  try {
    const template = fs.readFileSync(indexPath, 'utf8');
    if (rawStoryId) {
      const story = await findStoryById(rawStoryId);
      if (story) {
        const baseUrl = getSafeBaseUrl(req);
        const pageUrl = `${baseUrl}/?story=${encodeURIComponent(story.id)}`;
        res
          .status(200)
          .set({ 'Content-Type': 'text/html; charset=utf-8' })
          .end(injectStoryMeta(template, story, pageUrl, baseUrl));
        return;
      }
    }
    res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(template);
  } catch {
    res.status(404).end('Not found');
  }
}

app.get(['/', '/api/index'], (req, res) => {
  void handleStoryHtml(req, res);
});

export default app;
