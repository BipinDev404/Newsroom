import type { NextFunction, Request, Response } from 'express';

interface Bucket {
  timestamps: number[];
}

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  name: string;
}

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim().slice(0, 64);
  }
  return (req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
}

export function createRateLimiter(options: RateLimiterOptions) {
  const buckets = new Map<string, Bucket>();
  const { windowMs, max } = options;

  const pruneTimer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, bucket] of buckets) {
      const kept = bucket.timestamps.filter((ts) => ts > cutoff);
      if (kept.length === 0) {
        buckets.delete(key);
      } else {
        bucket.timestamps = kept;
      }
    }
  }, Math.max(windowMs, 60_000));
  if (typeof pruneTimer.unref === 'function') {
    pruneTimer.unref();
  }

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): void {
    const now = Date.now();
    const cutoff = now - windowMs;
    const key = getClientIp(req);
    const bucket = buckets.get(key) ?? { timestamps: [] };
    const recent = bucket.timestamps.filter((ts) => ts > cutoff);

    if (recent.length >= max) {
      const oldest = recent[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: 'Too many requests. Please slow down.' });
      return;
    }

    recent.push(now);
    bucket.timestamps = recent;
    buckets.set(key, bucket);
    next();
  };
}
