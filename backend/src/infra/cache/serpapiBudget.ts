import crypto from 'crypto';
import { env } from '../../config/env.js';
import { distributedLock } from '../lock/distributedLock.js';
import { ensureRedisConnection, getRedisClient } from '../redis/redis.js';
import { AppError } from '../../utils/appError.js';
import { logger } from '../../utils/logger.js';

export const DEFAULT_SERPAPI_BUDGET_KEY_PREFIX = 'budget:serpapi:global';
export const SERPAPI_RESERVATION_SAFETY_BUFFER_SECONDS = 300;

export interface SerpApiBudgetReservation {
  reservationId: string;
  reservedCalls: number;
  dailyKey: string;
  monthlyKey: string;
  reservationKey: string;
  dailyLimit: number;
  monthlyLimit: number;
  reservationTtlSeconds: number;
  backend: 'redis' | 'memory';
  settled: boolean;
}

export interface SerpApiBudgetSettlementResult {
  settled: boolean;
  refundedCalls: number;
  alreadySettled: boolean;
}

const RESERVE_BUDGET_LUA = `
  local requested = tonumber(ARGV[1])
  local dailyLimit = tonumber(ARGV[2])
  local monthlyLimit = tonumber(ARGV[3])
  local dailyUsed = tonumber(redis.call("GET", KEYS[1]) or "0")
  local monthlyUsed = tonumber(redis.call("GET", KEYS[2]) or "0")

  if (dailyUsed + requested) > dailyLimit then
    return {0, "DAILY_EXHAUSTED", dailyUsed, dailyLimit, monthlyUsed, monthlyLimit}
  end
  if (monthlyUsed + requested) > monthlyLimit then
    return {0, "MONTHLY_EXHAUSTED", dailyUsed, dailyLimit, monthlyUsed, monthlyLimit}
  end

  local newDaily = redis.call("INCRBY", KEYS[1], requested)
  if redis.call("TTL", KEYS[1]) < 0 then
    redis.call("EXPIRE", KEYS[1], tonumber(ARGV[4]))
  end

  local newMonthly = redis.call("INCRBY", KEYS[2], requested)
  if redis.call("TTL", KEYS[2]) < 0 then
    redis.call("EXPIRE", KEYS[2], tonumber(ARGV[5]))
  end

  redis.call("SET", KEYS[3], tostring(requested), "EX", tonumber(ARGV[6]))
  return {1, "OK", newDaily, dailyLimit, newMonthly, monthlyLimit}
`;

const SETTLE_BUDGET_LUA = `
  local reservedStr = redis.call("GET", KEYS[3])
  if not reservedStr then
    return {0, 0}
  end
  redis.call("DEL", KEYS[3])

  local reserved = tonumber(reservedStr)
  local actual = tonumber(ARGV[1])
  if not actual or actual < 0 then
    actual = 0
  end
  if actual > reserved then
    actual = reserved
  end

  local refund = reserved - actual
  if refund > reserved then
    refund = reserved
  end

  if refund > 0 then
    local curDaily = tonumber(redis.call("GET", KEYS[1]) or "0")
    local decDaily = math.min(curDaily, refund)
    if decDaily > 0 then
      redis.call("DECRBY", KEYS[1], decDaily)
    end

    local curMonthly = tonumber(redis.call("GET", KEYS[2]) or "0")
    local decMonthly = math.min(curMonthly, refund)
    if decMonthly > 0 then
      redis.call("DECRBY", KEYS[2], decMonthly)
    end
  end

  return {1, refund}
`;

function computeUtcWindowInfo(
  nowMs: number = Date.now(),
  keyPrefix: string = DEFAULT_SERPAPI_BUDGET_KEY_PREFIX,
  minCounterTtlSeconds: number = 0
) {
  const now = new Date(nowMs);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const day = now.getUTCDate();

  const dailyBucket = now.toISOString().slice(0, 10);
  const monthlyBucket = now.toISOString().slice(0, 7);

  const nextUtcMidnightMs = Date.UTC(year, month, day + 1, 0, 0, 0, 0);
  const nextUtcMonthMs = Date.UTC(year, month + 1, 1, 0, 0, 0, 0);

  // Ensure daily/monthly counters always outlive any active reservation (including midnight rollovers)
  const dailyTtlSeconds = Math.max(
    3600,
    minCounterTtlSeconds + 600,
    Math.ceil((nextUtcMidnightMs - nowMs) / 1000) + 3600
  );
  const monthlyTtlSeconds = Math.max(
    86400,
    minCounterTtlSeconds + 600,
    Math.ceil((nextUtcMonthMs - nowMs) / 1000) + 86400
  );

  return {
    dailyBucket,
    monthlyBucket,
    dailyKey: `${keyPrefix}:daily:${dailyBucket}`,
    monthlyKey: `${keyPrefix}:monthly:${monthlyBucket}`,
    dailyTtlSeconds,
    monthlyTtlSeconds,
  };
}

export class SerpApiGlobalBudgetManager {
  private readonly explicitDailyLimit?: number;
  private readonly explicitMonthlyLimit?: number;
  private readonly explicitReservationTtlSeconds?: number;
  private readonly keyPrefix: string;
  private readonly memoryCounters = new Map<string, { used: number; expiresAt: number }>();
  private readonly memoryReservations = new Map<
    string,
    { reserved: number; dailyKey: string; monthlyKey: string; expiresAt: number }
  >();

  constructor(options?: {
    dailyLimit?: number;
    monthlyLimit?: number;
    reservationTtlSeconds?: number;
    keyPrefix?: string;
  }) {
    this.explicitDailyLimit = options?.dailyLimit;
    this.explicitMonthlyLimit = options?.monthlyLimit;
    this.explicitReservationTtlSeconds = options?.reservationTtlSeconds;
    const rawPrefix = options?.keyPrefix?.trim();
    this.keyPrefix =
      rawPrefix && rawPrefix.length > 0 ? rawPrefix : DEFAULT_SERPAPI_BUDGET_KEY_PREFIX;
  }

  public getResolvedDailyLimit(): number {
    let candidate = env.SERPAPI_DAILY_GLOBAL_CALL_BUDGET;
    if (this.explicitDailyLimit !== undefined && Number.isFinite(this.explicitDailyLimit)) {
      candidate = this.explicitDailyLimit;
    } else if (process.env.SERPAPI_DAILY_GLOBAL_CALL_BUDGET !== undefined) {
      const parsed = Number(process.env.SERPAPI_DAILY_GLOBAL_CALL_BUDGET);
      if (Number.isFinite(parsed)) {
        candidate = parsed;
      }
    }
    return Math.min(100000, Math.max(0, Math.trunc(candidate)));
  }

  public getResolvedMonthlyLimit(): number {
    let candidate = env.SERPAPI_MONTHLY_GLOBAL_CALL_BUDGET;
    if (this.explicitMonthlyLimit !== undefined && Number.isFinite(this.explicitMonthlyLimit)) {
      candidate = this.explicitMonthlyLimit;
    } else if (process.env.SERPAPI_MONTHLY_GLOBAL_CALL_BUDGET !== undefined) {
      const parsed = Number(process.env.SERPAPI_MONTHLY_GLOBAL_CALL_BUDGET);
      if (Number.isFinite(parsed)) {
        candidate = parsed;
      }
    }
    return Math.min(1000000, Math.max(0, Math.trunc(candidate)));
  }

  /**
   * Computes a reservation TTL guaranteed to outlive the theoretical maximum sequential execution
   * duration `(requestedCalls * ceil(timeoutMs / 1000)) + 300s` unless explicitly overridden for tests.
   */
  public getResolvedReservationTtlSeconds(requestedCalls?: number, timeoutMs?: number): number {
    if (
      this.explicitReservationTtlSeconds !== undefined &&
      Number.isFinite(this.explicitReservationTtlSeconds)
    ) {
      return Math.min(86400, Math.max(1, Math.trunc(this.explicitReservationTtlSeconds)));
    }

    let configured = env.SERPAPI_BUDGET_RESERVATION_TTL_SECONDS;
    if (process.env.SERPAPI_BUDGET_RESERVATION_TTL_SECONDS !== undefined) {
      const parsed = Number(process.env.SERPAPI_BUDGET_RESERVATION_TTL_SECONDS);
      if (Number.isFinite(parsed)) {
        configured = parsed;
      }
    }
    const clampedConfigured = Math.min(86400, Math.max(60, Math.trunc(configured)));

    let rawTimeoutMs = env.SERPAPI_TIMEOUT_MS;
    if (timeoutMs !== undefined && Number.isFinite(timeoutMs)) {
      rawTimeoutMs = timeoutMs;
    } else if (process.env.SERPAPI_TIMEOUT_MS !== undefined) {
      const parsedTimeout = Number(process.env.SERPAPI_TIMEOUT_MS);
      if (Number.isFinite(parsedTimeout)) {
        rawTimeoutMs = parsedTimeout;
      }
    }
    const clampedTimeoutMs = Math.min(60000, Math.max(500, Math.trunc(rawTimeoutMs)));
    const perCallMaxSeconds = Math.ceil(clampedTimeoutMs / 1000);

    const maxConfiguredCalls =
      env.SERPAPI_MAX_SEARCH_REQUESTS_PER_RUN + env.SERPAPI_MAX_PRODUCT_LOOKUPS_PER_RUN;
    const effectiveCalls =
      requestedCalls !== undefined && Number.isFinite(requestedCalls)
        ? Math.max(1, Math.trunc(requestedCalls))
        : maxConfiguredCalls;

    const minimumSafeSeconds =
      effectiveCalls * perCallMaxSeconds + SERPAPI_RESERVATION_SAFETY_BUFFER_SECONDS;

    return Math.min(86400, Math.max(clampedConfigured, minimumSafeSeconds));
  }

  public clearMemory(): void {
    this.memoryCounters.clear();
    this.memoryReservations.clear();
  }

  public getKeyNames(nowMs: number = Date.now()): {
    dailyKey: string;
    monthlyKey: string;
  } {
    const window = computeUtcWindowInfo(nowMs, this.keyPrefix);
    return {
      dailyKey: window.dailyKey,
      monthlyKey: window.monthlyKey,
    };
  }

  public getMemoryUsageSnapshot(nowMs: number = Date.now()): {
    dailyUsed: number;
    monthlyUsed: number;
  } {
    const window = computeUtcWindowInfo(nowMs, this.keyPrefix);
    return {
      dailyUsed: this.readMemoryCounter(window.dailyKey, nowMs),
      monthlyUsed: this.readMemoryCounter(window.monthlyKey, nowMs),
    };
  }

  private readMemoryCounter(key: string, nowMs: number): number {
    const entry = this.memoryCounters.get(key);
    if (!entry) return 0;
    if (entry.expiresAt <= nowMs) {
      this.memoryCounters.delete(key);
      return 0;
    }
    return entry.used;
  }

  private async getReadyRedis() {
    const client = getRedisClient();
    if (!client) return null;
    if (client.status === 'ready') return client;
    const connected = await ensureRedisConnection(client);
    return connected && connected.status === 'ready' ? connected : null;
  }

  /**
   * Atomically reserves `requestedCalls` upstream SerpAPI call slots against both
   * UTC daily and UTC monthly global budgets before any SerpAPI HTTP call is dispatched.
   */
  public async reserveBudget(
    requestedCalls: number,
    options?: { timeoutMs?: number }
  ): Promise<SerpApiBudgetReservation> {
    const requested = Math.max(1, Math.trunc(requestedCalls));
    const dailyLimit = this.getResolvedDailyLimit();
    const monthlyLimit = this.getResolvedMonthlyLimit();
    const reservationTtlSeconds = this.getResolvedReservationTtlSeconds(requested, options?.timeoutMs);

    const nowMs = Date.now();
    const window = computeUtcWindowInfo(nowMs, this.keyPrefix, reservationTtlSeconds);
    const reservationId = crypto.randomUUID();
    const reservationKey = `${this.keyPrefix}:res:${reservationId}`;

    const readyRedis = await this.getReadyRedis();
    if (readyRedis) {
      try {
        const res = (await readyRedis.eval(
          RESERVE_BUDGET_LUA,
          3,
          window.dailyKey,
          window.monthlyKey,
          reservationKey,
          String(requested),
          String(dailyLimit),
          String(monthlyLimit),
          String(window.dailyTtlSeconds),
          String(window.monthlyTtlSeconds),
          String(reservationTtlSeconds)
        )) as [number | string, string, number | string, number | string, number | string, number | string];

        const allowed = Number(res?.[0]) === 1;
        const reason = String(res?.[1] || '');
        if (!allowed) {
          if (reason === 'MONTHLY_EXHAUSTED') {
            throw new AppError(
              'Global monthly SerpAPI call budget reached; upstream discovery paused until next UTC month',
              429
            );
          }
          throw new AppError(
            'Global daily SerpAPI call budget reached; upstream discovery paused until next UTC day',
            429
          );
        }

        return {
          reservationId,
          reservedCalls: requested,
          dailyKey: window.dailyKey,
          monthlyKey: window.monthlyKey,
          reservationKey,
          dailyLimit,
          monthlyLimit,
          reservationTtlSeconds,
          backend: 'redis',
          settled: false,
        };
      } catch (err: any) {
        if (err instanceof AppError) {
          throw err;
        }
        logger.warn(
          { provider: 'serpapi', action: 'reserveGlobalBudget', errorMessage: err?.message },
          'Redis global SerpAPI budget check failed'
        );
        if (!distributedLock.isMemoryFallbackAllowed()) {
          throw AppError.serviceUnavailable(
            'Global SerpAPI budget tracking service (Redis) is required in multi-instance production.'
          );
        }
      }
    } else if (!distributedLock.isMemoryFallbackAllowed()) {
      throw AppError.serviceUnavailable(
        'Global SerpAPI budget tracking service (Redis) is required in multi-instance production.'
      );
    }

    // Permitted dev/test/single-instance in-memory atomic reservation
    const dailyUsed = this.readMemoryCounter(window.dailyKey, nowMs);
    const monthlyUsed = this.readMemoryCounter(window.monthlyKey, nowMs);

    if (dailyUsed + requested > dailyLimit) {
      throw new AppError(
        'Global daily SerpAPI call budget reached; upstream discovery paused until next UTC day',
        429
      );
    }
    if (monthlyUsed + requested > monthlyLimit) {
      throw new AppError(
        'Global monthly SerpAPI call budget reached; upstream discovery paused until next UTC month',
        429
      );
    }

    const dailyExisting = this.memoryCounters.get(window.dailyKey);
    this.memoryCounters.set(window.dailyKey, {
      used: dailyUsed + requested,
      expiresAt:
        dailyExisting && dailyExisting.expiresAt > nowMs
          ? dailyExisting.expiresAt
          : nowMs + window.dailyTtlSeconds * 1000,
    });

    const monthlyExisting = this.memoryCounters.get(window.monthlyKey);
    this.memoryCounters.set(window.monthlyKey, {
      used: monthlyUsed + requested,
      expiresAt:
        monthlyExisting && monthlyExisting.expiresAt > nowMs
          ? monthlyExisting.expiresAt
          : nowMs + window.monthlyTtlSeconds * 1000,
    });

    this.memoryReservations.set(reservationKey, {
      reserved: requested,
      dailyKey: window.dailyKey,
      monthlyKey: window.monthlyKey,
      expiresAt: nowMs + reservationTtlSeconds * 1000,
    });

    return {
      reservationId,
      reservedCalls: requested,
      dailyKey: window.dailyKey,
      monthlyKey: window.monthlyKey,
      reservationKey,
      dailyLimit,
      monthlyLimit,
      reservationTtlSeconds,
      backend: 'memory',
      settled: false,
    };
  }

  /**
   * Atomically settles a reservation once against actual outgoing SerpAPI HTTP calls,
   * refunding unused slots without ever allowing double refunds, over-refunds, or negative counters.
   */
  public async settleBudget(
    reservation: SerpApiBudgetReservation,
    actualCalls: number
  ): Promise<SerpApiBudgetSettlementResult> {
    if (reservation.settled) {
      return { settled: false, refundedCalls: 0, alreadySettled: true };
    }
    reservation.settled = true;

    const clampedActual = Math.min(
      reservation.reservedCalls,
      Math.max(0, Math.trunc(Number.isFinite(actualCalls) ? actualCalls : 0))
    );

    if (reservation.backend === 'redis') {
      const readyRedis = await this.getReadyRedis();
      if (!readyRedis) {
        logger.warn(
          { provider: 'serpapi', action: 'settleGlobalBudget' },
          'Redis unavailable during global SerpAPI budget settlement; conservative deduction retained'
        );
        return { settled: false, refundedCalls: 0, alreadySettled: false };
      }

      try {
        const res = (await readyRedis.eval(
          SETTLE_BUDGET_LUA,
          3,
          reservation.dailyKey,
          reservation.monthlyKey,
          reservation.reservationKey,
          String(clampedActual)
        )) as [number | string, number | string];

        const settledFlag = Number(res?.[0]) === 1;
        const refunded = Math.min(
          reservation.reservedCalls,
          Math.max(0, Number(res?.[1] ?? 0))
        );
        return {
          settled: settledFlag,
          refundedCalls: settledFlag ? refunded : 0,
          alreadySettled: !settledFlag,
        };
      } catch (err: any) {
        logger.warn(
          { provider: 'serpapi', action: 'settleGlobalBudget', errorMessage: err?.message },
          'Failed to settle unused global SerpAPI budget in Redis; conservative deduction retained'
        );
        return { settled: false, refundedCalls: 0, alreadySettled: false };
      }
    }

    const memRes = this.memoryReservations.get(reservation.reservationKey);
    if (!memRes) {
      return { settled: false, refundedCalls: 0, alreadySettled: true };
    }
    this.memoryReservations.delete(reservation.reservationKey);

    if (memRes.expiresAt <= Date.now()) {
      return { settled: false, refundedCalls: 0, alreadySettled: true };
    }

    const effectiveActual = Math.min(memRes.reserved, clampedActual);
    const refund = Math.min(memRes.reserved, Math.max(0, memRes.reserved - effectiveActual));
    if (refund > 0) {
      const dailyEntry = this.memoryCounters.get(memRes.dailyKey);
      if (dailyEntry) {
        dailyEntry.used = Math.max(0, dailyEntry.used - refund);
      }
      const monthlyEntry = this.memoryCounters.get(memRes.monthlyKey);
      if (monthlyEntry) {
        monthlyEntry.used = Math.max(0, monthlyEntry.used - refund);
      }
    }

    return {
      settled: true,
      refundedCalls: refund,
      alreadySettled: false,
    };
  }
}

export const serpApiGlobalBudget = new SerpApiGlobalBudgetManager();
