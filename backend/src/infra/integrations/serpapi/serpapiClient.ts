import { env } from '../../../config/env.js';
import { AppError } from '../../../utils/appError.js';
import { logger } from '../../../utils/logger.js';

export type SerpApiErrorCategory =
  | 'DISABLED'
  | 'NOT_CONFIGURED'
  | 'AUTHENTICATION_FAILED'
  | 'PERMISSION_DENIED'
  | 'RATE_LIMITED'
  | 'SERVER_ERROR'
  | 'INVALID_RESPONSE'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'API_ERROR';

export interface SerpApiGoogleShoppingSearchParams {
  q: string;
  gl?: string;
  hl?: string;
  location?: string;
  start?: number;
  num?: number;
  pageToken?: string;
  tbs?: string;
}

export interface SerpApiRawShoppingItem {
  position?: number | null;
  title?: string | null;
  link?: string | null;
  product_link?: string | null;
  product_id?: string | null;
  serpapi_product_api?: string | null;
  immersive_product_page_token?: string | null;
  source?: string | null;
  price?: string | null;
  extracted_price?: number | null;
  old_price?: string | null;
  extracted_old_price?: number | null;
  currency?: string | null;
  rating?: number | string | null;
  reviews?: number | string | null;
  thumbnail?: string | null;
  image?: string | null;
  snippet?: string | null;
  delivery?: string | null;
  badge?: string | null;
  second_hand_condition?: string | null;
  extensions?: unknown;
  [key: string]: unknown;
}

export interface SerpApiRawGoogleShoppingResponse {
  search_metadata?: {
    id?: string;
    status?: string;
    json_endpoint?: string;
    [key: string]: unknown;
  };
  search_parameters?: {
    engine?: string;
    q?: string;
    gl?: string;
    hl?: string;
    [key: string]: unknown;
  };
  search_information?: Record<string, unknown>;
  serpapi_pagination?: {
    next_page_token?: string;
    next?: string;
    [key: string]: unknown;
  };
  shopping_results?: SerpApiRawShoppingItem[];
  error?: string;
  [key: string]: unknown;
}

export interface SerpApiGoogleProductParams {
  productId: string;
  gl?: string;
  hl?: string;
  offers?: boolean;
}

export interface SerpApiGoogleImmersiveProductParams {
  pageToken: string;
  gl?: string;
  hl?: string;
  moreStores?: boolean;
}

export interface SerpApiRawProductOffer {
  name?: string | null;
  link?: string | null;
  price?: string | null;
  extracted_price?: number | null;
  original_price?: string | null;
  extracted_original_price?: number | null;
  logo?: string | null;
  thumbnail?: string | null;
  buying_options?: unknown;
  tag?: string | null;
  [key: string]: unknown;
}

export interface SerpApiRawGoogleProductResponse {
  search_metadata?: {
    id?: string;
    status?: string;
    [key: string]: unknown;
  };
  search_parameters?: Record<string, unknown>;
  product_results?: {
    product_id?: string;
    title?: string;
    link?: string;
    [key: string]: unknown;
  };
  sellers_results?: {
    online_sellers?: SerpApiRawProductOffer[];
    [key: string]: unknown;
  };
  error?: string;
  [key: string]: unknown;
}

export interface SerpApiRawGoogleImmersiveProductResponse {
  search_metadata?: {
    id?: string;
    status?: string;
    [key: string]: unknown;
  };
  search_parameters?: Record<string, unknown>;
  product_results?: {
    title?: string;
    stores?: SerpApiRawProductOffer[];
    [key: string]: unknown;
  };
  error?: string;
  [key: string]: unknown;
}

export interface SerpApiClientOptions {
  enabled?: boolean;
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
}

export interface SerpApiRequestExecutionOptions {
  signal?: AbortSignal;
  onBeforeHttpRequest?: () => void;
}

export const SERPAPI_MIN_TIMEOUT_MS = 500;
export const SERPAPI_MAX_TIMEOUT_MS = 60000;

export class SerpApiClient {
  private readonly explicitEnabled?: boolean;
  private readonly explicitApiKey?: string;
  private readonly baseUrl: string;
  private readonly explicitTimeoutMs?: number;

  constructor(options?: SerpApiClientOptions) {
    this.explicitEnabled = options?.enabled;
    this.explicitApiKey = options?.apiKey;
    this.baseUrl = (options?.baseUrl ?? env.SERPAPI_BASE_URL ?? 'https://serpapi.com').replace(
      /\/+$/,
      ''
    );
    this.explicitTimeoutMs = options?.timeoutMs;
  }

  private getResolvedApiKey(): string | undefined {
    const raw =
      this.explicitApiKey !== undefined
        ? this.explicitApiKey
        : process.env.SERPAPI_API_KEY !== undefined
          ? process.env.SERPAPI_API_KEY
          : env.SERPAPI_API_KEY;
    const trimmed = raw?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : undefined;
  }

  public getResolvedTimeoutMs(): number {
    let rawCandidate: number = env.SERPAPI_TIMEOUT_MS;

    if (this.explicitTimeoutMs !== undefined && Number.isFinite(this.explicitTimeoutMs)) {
      rawCandidate = this.explicitTimeoutMs;
    } else if (process.env.SERPAPI_TIMEOUT_MS !== undefined) {
      const parsed = Number(process.env.SERPAPI_TIMEOUT_MS);
      if (Number.isFinite(parsed)) {
        rawCandidate = parsed;
      }
    }

    return Math.min(
      SERPAPI_MAX_TIMEOUT_MS,
      Math.max(SERPAPI_MIN_TIMEOUT_MS, Math.trunc(rawCandidate))
    );
  }

  public isEnabled(): boolean {
    if (this.explicitEnabled !== undefined) {
      return this.explicitEnabled;
    }
    if (process.env.SERPAPI_ENABLED !== undefined) {
      return process.env.SERPAPI_ENABLED === 'true';
    }
    return env.SERPAPI_ENABLED;
  }

  public isConfigured(): boolean {
    return Boolean(this.getResolvedApiKey());
  }

  public sanitizeString(input: string): string {
    let result = input.replace(/([?&]api_key=)[^&\s]*/gi, '$1[REDACTED]');
    const key = this.getResolvedApiKey();
    if (key) {
      result = result.split(key).join('[REDACTED]');
    }
    return result;
  }

  /**
   * Executes a Google Shopping search request against SerpAPI (`/search.json`).
   * Requires both explicit enablement (`SERPAPI_ENABLED=true`) and `SERPAPI_API_KEY`.
   */
  public async searchGoogleShopping(
    params: SerpApiGoogleShoppingSearchParams,
    executionOptions?: SerpApiRequestExecutionOptions
  ): Promise<SerpApiRawGoogleShoppingResponse> {
    const query = params.q?.trim();
    if (!query) {
      throw AppError.badRequest('SerpAPI search query (q) is required');
    }

    if (params.start !== undefined && (!Number.isInteger(params.start) || params.start < 0)) {
      throw AppError.badRequest('SerpAPI pagination offset (start) must be a non-negative integer');
    }

    if (params.num !== undefined && (!Number.isInteger(params.num) || params.num < 1 || params.num > 100)) {
      throw AppError.badRequest('SerpAPI page size (num) must be an integer between 1 and 100');
    }

    const searchParams = new URLSearchParams({
      engine: 'google_shopping',
      q: query,
      gl: params.gl?.trim() || 'in',
      hl: params.hl?.trim() || 'en',
    });

    if (params.location?.trim()) {
      searchParams.set('location', params.location.trim());
    }
    if (params.start !== undefined) {
      searchParams.set('start', String(params.start));
    }
    if (params.num !== undefined) {
      searchParams.set('num', String(params.num));
    }
    if (params.pageToken?.trim()) {
      searchParams.set('page_token', params.pageToken.trim());
    }
    if (params.tbs?.trim()) {
      searchParams.set('tbs', params.tbs.trim());
    }

    return this.executeSearchJsonRequest<SerpApiRawGoogleShoppingResponse>(
      searchParams,
      'google_shopping',
      executionOptions
    );
  }

  /**
   * Fetches merchant/seller offers for a Google Shopping product via SerpAPI's
   * documented Google Product API (`engine=google_product`).
   */
  public async getGoogleProduct(
    params: SerpApiGoogleProductParams,
    executionOptions?: SerpApiRequestExecutionOptions
  ): Promise<SerpApiRawGoogleProductResponse> {
    const productId = params.productId?.trim();
    if (!productId) {
      throw AppError.badRequest('SerpAPI productId is required for Google Product lookup');
    }

    const searchParams = new URLSearchParams({
      engine: 'google_product',
      product_id: productId,
      gl: params.gl?.trim() || 'in',
      hl: params.hl?.trim() || 'en',
    });

    if (params.offers !== false) {
      searchParams.set('offers', '1');
    }

    return this.executeSearchJsonRequest<SerpApiRawGoogleProductResponse>(
      searchParams,
      'google_product',
      executionOptions
    );
  }

  /**
   * Fetches store/merchant offers for a Google Shopping item via SerpAPI's
   * documented Google Immersive Product API (`engine=google_immersive_product`).
   */
  public async getGoogleImmersiveProduct(
    params: SerpApiGoogleImmersiveProductParams,
    executionOptions?: SerpApiRequestExecutionOptions
  ): Promise<SerpApiRawGoogleImmersiveProductResponse> {
    const pageToken = params.pageToken?.trim();
    if (!pageToken) {
      throw AppError.badRequest('SerpAPI pageToken is required for Immersive Product lookup');
    }

    const searchParams = new URLSearchParams({
      engine: 'google_immersive_product',
      page_token: pageToken,
      gl: params.gl?.trim() || 'in',
      hl: params.hl?.trim() || 'en',
    });

    if (params.moreStores !== false) {
      searchParams.set('more_stores', 'true');
    }

    return this.executeSearchJsonRequest<SerpApiRawGoogleImmersiveProductResponse>(
      searchParams,
      'google_immersive_product',
      executionOptions
    );
  }

  private async executeSearchJsonRequest<T extends { search_metadata?: { status?: string }; error?: string }>(
    searchParams: URLSearchParams,
    engineLabel: string,
    executionOptions?: SerpApiRequestExecutionOptions
  ): Promise<T> {
    if (!this.isEnabled()) {
      throw AppError.serviceUnavailable(
        'SerpAPI integration is disabled (set SERPAPI_ENABLED=true to enable)'
      );
    }

    const apiKey = this.getResolvedApiKey();
    if (!apiKey) {
      throw AppError.badRequest(
        'SerpAPI API key is not configured in environment (SERPAPI_API_KEY)'
      );
    }

    if (executionOptions?.signal?.aborted) {
      const reason = executionOptions.signal.reason;
      if (reason instanceof AppError) {
        throw reason;
      }
      throw AppError.conflict('SerpAPI request aborted before dispatch');
    }

    searchParams.set('api_key', apiKey);

    const url = `${this.baseUrl}/search.json?${searchParams.toString()}`;
    const timeoutMs = this.getResolvedTimeoutMs();
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal =
      executionOptions?.signal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([timeoutSignal, executionOptions.signal])
        : executionOptions?.signal ?? timeoutSignal;
    const startTime = Date.now();

    try {
      executionOptions?.onBeforeHttpRequest?.();
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
        signal: combinedSignal,
      });

      const latencyMs = Date.now() - startTime;

      if (!response.ok) {
        let errorDetail = '';
        try {
          const errJson = (await response.json()) as { error?: unknown } | null;
          if (errJson && typeof errJson === 'object' && typeof errJson.error === 'string') {
            errorDetail = this.sanitizeString(errJson.error);
          }
        } catch {
          // Ignore non-JSON error payload bodies
        }

        const mapped = this.mapHttpError(response.status, errorDetail);
        logger.warn(
          {
            provider: 'serpapi',
            engine: engineLabel,
            statusCode: response.status,
            latencyMs,
            errorCategory: mapped.category,
            errorMessage: mapped.error.message,
          },
          'SerpAPI HTTP request failed'
        );
        throw mapped.error;
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        logger.warn(
          {
            provider: 'serpapi',
            engine: engineLabel,
            latencyMs,
            errorCategory: 'INVALID_RESPONSE',
          },
          'SerpAPI returned unreadable non-JSON response'
        );
        throw new AppError('Malformed JSON response received from SerpAPI', 502);
      }

      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        logger.warn(
          {
            provider: 'serpapi',
            engine: engineLabel,
            latencyMs,
            errorCategory: 'INVALID_RESPONSE',
          },
          'SerpAPI returned non-object response payload'
        );
        throw new AppError('Invalid response structure received from SerpAPI', 502);
      }

      const raw = payload as T;
      if (typeof raw.error === 'string' && raw.error.trim().length > 0) {
        const sanitizedMsg = this.sanitizeString(raw.error.trim());
        logger.warn(
          {
            provider: 'serpapi',
            engine: engineLabel,
            latencyMs,
            errorCategory: 'API_ERROR',
            errorMessage: sanitizedMsg,
          },
          'SerpAPI reported an API error in response body'
        );
        throw new AppError(`SerpAPI error: ${sanitizedMsg}`, 502);
      }

      if (raw.search_metadata?.status === 'Error') {
        logger.warn(
          {
            provider: 'serpapi',
            engine: engineLabel,
            latencyMs,
            errorCategory: 'API_ERROR',
          },
          'SerpAPI search_metadata reported Error status'
        );
        throw new AppError('SerpAPI search returned an Error status', 502);
      }

      return raw;
    } catch (err: any) {
      if (err instanceof AppError) {
        throw err;
      }

      const latencyMs = Date.now() - startTime;
      if (executionOptions?.signal?.aborted) {
        const reason = executionOptions.signal.reason;
        if (reason instanceof AppError) {
          throw reason;
        }
        throw AppError.conflict('SerpAPI request aborted because execution lock was lost');
      }
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        logger.warn(
          {
            provider: 'serpapi',
            engine: engineLabel,
            latencyMs,
            timeoutMs,
            errorCategory: 'TIMEOUT',
          },
          'SerpAPI HTTP request timed out'
        );
        throw new AppError(`SerpAPI request timed out after ${timeoutMs}ms`, 504);
      }

      const safeMessage =
        typeof err?.message === 'string' && err.message.trim()
          ? this.sanitizeString(err.message)
          : 'Network error while contacting SerpAPI';

      logger.error(
        {
          provider: 'serpapi',
          engine: engineLabel,
          latencyMs,
          errorCategory: 'NETWORK_ERROR',
          errorMessage: safeMessage,
        },
        'SerpAPI network failure'
      );
      throw new AppError(safeMessage, 502);
    }
  }

  private mapHttpError(
    status: number,
    detail: string
  ): { category: SerpApiErrorCategory; error: AppError } {
    const suffix = detail ? `: ${detail}` : '';
    if (status === 401) {
      return {
        category: 'AUTHENTICATION_FAILED',
        error: AppError.unauthorized(`SerpAPI authentication failed${suffix}`),
      };
    }
    if (status === 403) {
      return {
        category: 'PERMISSION_DENIED',
        error: AppError.forbidden(`SerpAPI access forbidden${suffix}`),
      };
    }
    if (status === 429) {
      return {
        category: 'RATE_LIMITED',
        error: new AppError(`SerpAPI rate limit exceeded${suffix}`, 429),
      };
    }
    if (status >= 500) {
      return {
        category: 'SERVER_ERROR',
        error: new AppError(`SerpAPI server error (${status})${suffix}`, 502),
      };
    }
    return {
      category: 'API_ERROR',
      error: new AppError(`SerpAPI request failed (${status})${suffix}`, status),
    };
  }
}

export const serpApiClient = new SerpApiClient();
