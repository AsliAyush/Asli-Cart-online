import crypto from 'crypto';
import { env } from '../../config/env.js';
import { distributedLock } from '../lock/distributedLock.js';
import { ensureRedisConnection, getRedisClient } from '../redis/redis.js';
import { logger } from '../../utils/logger.js';

export const SERPAPI_PREVIEW_CACHE_VERSION = 'v1';

export interface SerpApiPreviewFingerprintInput {
  query: string;
  categoryId: string;
  gl: string;
  hl: string;
  location?: string | null;
  currency: string | null;
  minPrice: number | null;
  maxPrice: number | null;
  minRating: number | null;
  allowedMerchants: string[] | null;
  pageToken?: string | null;
  start?: number | null;
  num?: number | null;
  maxProducts: number;
  maxSearchRequests: number;
  maxProductLookups: number;
  scope?: string;
}

export interface CacheableSerpApiPreviewShape {
  dryRun: boolean;
  databaseWritesPerformed: boolean;
  budget: {
    rateLimited: boolean;
    lookupRequestsSkippedRateLimit: number;
  };
  cache?: {
    cachedAt?: string;
  };
}

interface MemoryCacheEntry {
  valueJson: string;
  expiresAt: number;
}

export function buildSerpApiPreviewFingerprint(input: SerpApiPreviewFingerprintInput): string {
  const normalizedAllowedMerchants =
    input.allowedMerchants && input.allowedMerchants.length > 0
      ? Array.from(new Set(input.allowedMerchants.map((s) => s.trim().toLowerCase()))).sort()
      : null;

  const normalizedLocation = input.location
    ? input.location.trim().replace(/\s+/g, ' ').toLowerCase()
    : null;

  const canonical = {
    version: SERPAPI_PREVIEW_CACHE_VERSION,
    scope: input.scope?.trim() || 'product_discovery_preview',
    query: input.query.trim().replace(/\s+/g, ' ').toLowerCase(),
    categoryId: input.categoryId,
    gl: input.gl.trim().toLowerCase(),
    hl: input.hl.trim().toLowerCase(),
    location: normalizedLocation && normalizedLocation.length > 0 ? normalizedLocation : null,
    currency: input.currency ? input.currency.trim().toUpperCase() : null,
    minPrice: input.minPrice ?? null,
    maxPrice: input.maxPrice ?? null,
    minRating: input.minRating ?? null,
    allowedMerchants: normalizedAllowedMerchants,
    pageToken: input.pageToken?.trim() || null,
    start: input.start ?? null,
    num: input.num ?? null,
    maxProducts: input.maxProducts,
    maxSearchRequests: input.maxSearchRequests,
    maxProductLookups: input.maxProductLookups,
  };

  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function buildSerpApiPreviewCacheKey(fingerprint: string): string {
  return `cache:serpapi:preview:${SERPAPI_PREVIEW_CACHE_VERSION}:${fingerprint}`;
}

export class SerpApiPreviewCache {
  private readonly memoryStore = new Map<string, MemoryCacheEntry>();
  private readonly explicitTtlSeconds?: number;
  private readonly explicitMaxMemoryEntries?: number;

  constructor(options?: { ttlSeconds?: number; maxMemoryEntries?: number }) {
    this.explicitTtlSeconds = options?.ttlSeconds;
    this.explicitMaxMemoryEntries = options?.maxMemoryEntries;
  }

  public getResolvedTtlSeconds(): number {
    let candidate = env.SERPAPI_PREVIEW_CACHE_TTL_SECONDS;
    if (this.explicitTtlSeconds !== undefined && Number.isFinite(this.explicitTtlSeconds)) {
      candidate = this.explicitTtlSeconds;
    } else if (process.env.SERPAPI_PREVIEW_CACHE_TTL_SECONDS !== undefined) {
      const parsed = Number(process.env.SERPAPI_PREVIEW_CACHE_TTL_SECONDS);
      if (Number.isFinite(parsed)) {
        candidate = parsed;
      }
    }
    return Math.min(3600, Math.max(0, Math.trunc(candidate)));
  }

  public getResolvedMaxMemoryEntries(): number {
    let candidate = env.SERPAPI_PREVIEW_CACHE_MAX_MEMORY_ENTRIES;
    if (
      this.explicitMaxMemoryEntries !== undefined &&
      Number.isFinite(this.explicitMaxMemoryEntries)
    ) {
      candidate = this.explicitMaxMemoryEntries;
    } else if (process.env.SERPAPI_PREVIEW_CACHE_MAX_MEMORY_ENTRIES !== undefined) {
      const parsed = Number(process.env.SERPAPI_PREVIEW_CACHE_MAX_MEMORY_ENTRIES);
      if (Number.isFinite(parsed)) {
        candidate = parsed;
      }
    }
    return Math.min(1000, Math.max(1, Math.trunc(candidate)));
  }

  public getMemorySize(): number {
    return this.memoryStore.size;
  }

  public clearMemory(): void {
    this.memoryStore.clear();
  }

  public isCacheableResponse<T extends CacheableSerpApiPreviewShape>(response: T): boolean {
    if (!response || response.dryRun !== true || response.databaseWritesPerformed !== false) {
      return false;
    }
    if (response.budget?.rateLimited === true) {
      return false;
    }
    if ((response.budget?.lookupRequestsSkippedRateLimit ?? 0) > 0) {
      return false;
    }
    return true;
  }

  private containsSensitiveSecret(serializedJson: string): boolean {
    const activeKey = (process.env.SERPAPI_API_KEY ?? env.SERPAPI_API_KEY ?? '').trim();
    if (activeKey && serializedJson.includes(activeKey)) {
      return true;
    }
    if (/([?&]api_key=)(?!\[REDACTED\])[^&\s"']+/i.test(serializedJson)) {
      return true;
    }
    return false;
  }

  private pruneExpiredMemoryEntries(nowMs: number): void {
    for (const [key, entry] of this.memoryStore.entries()) {
      if (entry.expiresAt <= nowMs) {
        this.memoryStore.delete(key);
      }
    }
  }

  public async get<T>(cacheKey: string): Promise<T | null> {
    if (this.getResolvedTtlSeconds() <= 0) {
      return null;
    }

    const client = getRedisClient();
    const readyClient =
      client?.status === 'ready'
        ? client
        : client
          ? await ensureRedisConnection(client)
          : null;

    if (readyClient && readyClient.status === 'ready') {
      try {
        const raw = await readyClient.get(cacheKey);
        if (!raw) {
          return null;
        }
        return JSON.parse(raw) as T;
      } catch (err: any) {
        logger.warn(
          { provider: 'serpapi', action: 'cacheGet', errorMessage: err?.message },
          'SerpAPI preview cache read failed; falling back cleanly'
        );
        return null;
      }
    }

    if (!distributedLock.isMemoryFallbackAllowed()) {
      return null;
    }

    const entry = this.memoryStore.get(cacheKey);
    if (!entry) {
      return null;
    }
    if (entry.expiresAt <= Date.now()) {
      this.memoryStore.delete(cacheKey);
      return null;
    }

    // Refresh LRU position on hit
    this.memoryStore.delete(cacheKey);
    this.memoryStore.set(cacheKey, entry);

    try {
      return JSON.parse(entry.valueJson) as T;
    } catch {
      this.memoryStore.delete(cacheKey);
      return null;
    }
  }

  public async set<T extends CacheableSerpApiPreviewShape>(
    cacheKey: string,
    value: T
  ): Promise<boolean> {
    const ttlSeconds = this.getResolvedTtlSeconds();
    if (ttlSeconds <= 0 || !this.isCacheableResponse(value)) {
      return false;
    }

    let serialized: string;
    try {
      serialized = JSON.stringify(value);
    } catch {
      return false;
    }

    if (this.containsSensitiveSecret(serialized)) {
      logger.warn(
        { provider: 'serpapi', action: 'cacheSet' },
        'Refusing to cache SerpAPI preview response containing credential material'
      );
      return false;
    }

    const client = getRedisClient();
    const readyClient =
      client?.status === 'ready'
        ? client
        : client
          ? await ensureRedisConnection(client)
          : null;

    if (readyClient && readyClient.status === 'ready') {
      try {
        await readyClient.set(cacheKey, serialized, 'EX', ttlSeconds);
        return true;
      } catch (err: any) {
        logger.warn(
          { provider: 'serpapi', action: 'cacheSet', errorMessage: err?.message },
          'SerpAPI preview cache write failed; continuing without caching'
        );
        return false;
      }
    }

    if (!distributedLock.isMemoryFallbackAllowed()) {
      return false;
    }

    const nowMs = Date.now();
    this.memoryStore.delete(cacheKey);
    this.pruneExpiredMemoryEntries(nowMs);

    const maxEntries = this.getResolvedMaxMemoryEntries();
    while (this.memoryStore.size >= maxEntries) {
      const lruKey = this.memoryStore.keys().next().value;
      if (lruKey === undefined) break;
      this.memoryStore.delete(lruKey);
    }

    this.memoryStore.set(cacheKey, {
      valueJson: serialized,
      expiresAt: nowMs + ttlSeconds * 1000,
    });
    return true;
  }
}

export const serpApiPreviewCache = new SerpApiPreviewCache();
