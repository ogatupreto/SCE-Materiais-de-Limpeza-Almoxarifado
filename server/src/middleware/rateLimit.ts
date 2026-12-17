import type { NextFunction, Request, Response } from 'express';

interface Entry {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Entry>();
const MAX_BUCKET_SIZE = 500;

function pruneExpired(now: number) {
  if (buckets.size < MAX_BUCKET_SIZE) return;
  for (const [k, entry] of buckets.entries()) {
    if (entry.resetAt < now) buckets.delete(k);
  }
}

export function rateLimit(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    pruneExpired(now);
    const current = buckets.get(key);

    if (!current || current.resetAt < now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    if (current.count >= maxRequests) {
      res.status(429).json({
        error: 'Muitas tentativas. Aguarde alguns minutos antes de tentar novamente.',
      });
      return;
    }

    current.count += 1;
    next();
  };
}
