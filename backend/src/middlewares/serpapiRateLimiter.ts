import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { distributedLock } from '../infra/lock/distributedLock.js';
import { ensureRedisConnection, getRedisClient } from '../infra/redis/redis.js';
import { AppError } from '../utils/appError.js';
import { logger } from '../utils/logger.js';

export interface SerpApiPreviewRateLimitConfig {
  max?: number;
  windowMs?: number;
  keyPrefix?: string;
  keyGenerator?: (req: Request) => string;
}

interface MemoryRateWindowEntry {
  count: number;
  resetAt: number;
}

const DEFAULT_KEY_PREFIX = 'ratelimit:serpapi:preview';
const sharedMemoryWindows = new Map<string, MemoryRateWindowEntry>();

const REDIS_FIXED_WINDOW_LUA = `
  local current = redis.call("INCR", KEYS[1])
  if current == 1 then
    redis.call("PEXPIRE", KEYS[1], ARGV[1])
  end
  local ttl = redis.call("PTTL", KEYS[1])
  if ttl < 0 then
    redis.call("PEXPIRE", KEYS[1], ARGV[1])
    ttl = tonumber(ARGV[1])
  end
  return {current, ttl}
`;

function resolvePositiveBoundedInt(
  explicitValue: number | undefined,
  envKey: 'SERPAPI_PREVIEW_RATE_LIMIT_MAX' | 'SERPAPI_PREVIEW_RATE_LIMIT_WINDOW_MS',
  fallbackValue: number,
  min: number,
  max: number
): number {
  let candidate = fallbackValue;
  if (explicitValue !== undefined && Number.isFinite(explicitValue)) {
    candidate = explicitValue;
  } else if (process.env[envKey] !== undefined) {
    const parsed = Number(process.env[envKey]);
    if (Number.isFinite(parsed)) {
      candidate = parsed;
    }
  }
  return Math.min(max, Math.max(min, Math.trunc(candidate)));
}

/**
 * Computes a stable per-user key for authenticated preview callers and falls back cleanly
 * to a normalized client IP hash if user context is unavailable.
 */
export function resolveSerpApiRateLimitIdentity(req: Request): string {
  const userId = req.user?.id || req.user?.userId;
  if (typeof userId === 'string' && userId.trim().length > 0) {
    return `user:${userId.trim()}`;
  }

  const rawIp = req.ip || req.socket?.remoteAddress || 'unknown';
  const ipHash = crypto.createHash('sha256').update(String(rawIp)).digest('hex').slice(0, 24);
  return `ip:${ipHash}`;
}

export function resetSerpApiPreviewRateLimiterMemory(): void {
  sharedMemoryWindows.clear();
}

export function createSerpApiPreviewRateLimiter(config?: SerpApiPreviewRateLimitConfig) {
  const prefix = config?.keyPrefix ?? DEFAULT_KEY_PREFIX;
  const resolveIdentity = config?.keyGenerator ?? resolveSerpApiRateLimitIdentity;

  return async function serpapiPreviewRateLimiterMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    const maxRequests = resolvePositiveBoundedInt(
      config?.max,
      'SERPAPI_PREVIEW_RATE_LIMIT_MAX',
      env.SERPAPI_PREVIEW_RATE_LIMIT_MAX,
      1,
      100
    );
    const windowMs = resolvePositiveBoundedInt(
      config?.windowMs,
      'SERPAPI_PREVIEW_RATE_LIMIT_WINDOW_MS',
      env.SERPAPI_PREVIEW_RATE_LIMIT_WINDOW_MS,
      1000,
      86400000
    );

    const identity = resolveIdentity(req);
    const redisKey = `${prefix}:${identity}`;

    let currentCount: number | null = null;
    let ttlMs: number | null = null;

    const client = getRedisClient();
    const readyClient =
      client?.status === 'ready'
        ? client
        : client
          ? await ensureRedisConnection(client)
          : null;

    if (readyClient && readyClient.status === 'ready') {
      try {
        const result = (await readyClient.eval(
          REDIS_FIXED_WINDOW_LUA,
          1,
          redisKey,
          String(windowMs)
        )) as [number | string, number | string];

        const parsedCount = Number(result?.[0]);
        const parsedTtl = Number(result?.[1]);
        if (Number.isFinite(parsedCount) && parsedCount > 0) {
          currentCount = parsedCount;
          ttlMs = Number.isFinite(parsedTtl) && parsedTtl > 0 ? parsedTtl : windowMs;
        }
      } catch (err: any) {
        logger.warn(
          { provider: 'serpapi', action: 'rateLimit', errorMessage: err?.message },
          'Redis SerpAPI rate limiter evaluation failed; evaluating fallback policy'
        );
      }
    }

    if (currentCount === null) {
      if (!distributedLock.isMemoryFallbackAllowed()) {
        next(
          AppError.serviceUnavailable(
            'Distributed rate limiting service (Redis) is required for SerpAPI preview requests in multi-instance production.'
          )
        );
        return;
      }

      const now = Date.now();
      const existing = sharedMemoryWindows.get(redisKey);
      if (!existing || existing.resetAt <= now) {
        sharedMemoryWindows.set(redisKey, { count: 1, resetAt: now + windowMs });
        currentCount = 1;
        ttlMs = windowMs;
      } else {
        existing.count += 1;
        currentCount = existing.count;
        ttlMs = Math.max(1, existing.resetAt - now);
      }
    }

    const effectiveTtlMs = ttlMs ?? windowMs;
    const resetSeconds = Math.max(1, Math.ceil(effectiveTtlMs / 1000));
    const remaining = Math.max(0, maxRequests - currentCount);

    res.setHeader('RateLimit-Limit', String(maxRequests));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(resetSeconds));

    if (currentCount > maxRequests) {
      res.setHeader('Retry-After', String(resetSeconds));
      res.status(429).json({
        success: false,
        message: 'Too many SerpAPI preview requests. Please try again later.',
      });
      return;
    }

    next();
  };
}

export const serpapiPreviewRateLimiter = createSerpApiPreviewRateLimiter();
