import { AppError } from '../../../utils/appError.js';
import {
  validateDiscoveryImageUrl,
  validateDiscoveryMerchantUrl,
} from '../../../utils/discoveryValidation.js';
import type {
  SerpApiRawGoogleShoppingResponse,
  SerpApiRawShoppingItem,
} from './serpapiClient.js';

const URL_SHORTENER_HOSTS = new Set([
  'bit.ly',
  'tinyurl.com',
  't.co',
  'ow.ly',
  'rb.gy',
  'shorturl.at',
  'is.gd',
  'buff.ly',
]);

export interface NormalizedSerpApiProduct {
  sourceProvider: 'SERPAPI_GOOGLE_SHOPPING';
  title: string | null;
  description: string | null;
  price: number | null;
  originalPrice: number | null;
  currency: string | null;
  merchantName: string | null;
  productUrl: string | null;
  hasValidProductUrl: boolean;
  urlValidationReason: string | null;
  imageUrl: string | null;
  hasValidImageUrl: boolean;
  rating: number | null;
  reviewsCount: number | null;
  externalProductId: string | null;
  position: number | null;
  isCandidateValidProduct: boolean;
  validationIssues: string[];
  sourceMetadata: {
    searchId: string | null;
    position: number | null;
    googleProductId: string | null;
    rawProductUrl: string | null;
    productLink: string | null;
    serpapiProductApiUrl: string | null;
    immersiveProductToken: string | null;
    rawPriceText: string | null;
    rawOldPriceText: string | null;
    delivery: string | null;
    extensions: string[];
    badge: string | null;
    condition: string | null;
  };
}

export interface NormalizedSerpApiSearchResponse {
  searchMetadata: {
    searchId: string | null;
    status: string | null;
    engine: string | null;
    query: string | null;
    country: string | null;
    language: string | null;
    nextPageToken: string | null;
    totalResultsReturned: number;
  };
  items: NormalizedSerpApiProduct[];
  skippedMalformedCount: number;
}

export function cleanSerpApiString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed.length > 0 ? trimmed : null;
}

export function parseSerpApiPositiveNumber(
  numericValue: unknown,
  rawText?: string | null
): number | null {
  if (typeof numericValue === 'number' && Number.isFinite(numericValue) && numericValue > 0) {
    return Number(numericValue);
  }
  if (typeof rawText === 'string' && rawText.trim().length > 0) {
    const cleaned = rawText.replace(/,/g, '');
    const match = /\d+(?:\.\d+)?/.exec(cleaned);
    if (match) {
      const parsed = Number(match[0]);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return null;
}

export function parseSerpApiCurrency(
  explicitCurrency: unknown,
  ...priceTexts: Array<string | null>
): string | null {
  const direct = cleanSerpApiString(explicitCurrency);
  if (direct && /^[A-Z]{3}$/i.test(direct)) {
    return direct.toUpperCase();
  }

  for (const text of priceTexts) {
    if (!text) continue;
    if (text.includes('₹') || /\bINR\b/i.test(text) || /\bRs\.?/i.test(text)) {
      return 'INR';
    }
    if (text.includes('$') || /\bUSD\b/i.test(text)) {
      return 'USD';
    }
    if (text.includes('€') || /\bEUR\b/i.test(text)) {
      return 'EUR';
    }
    if (text.includes('£') || /\bGBP\b/i.test(text)) {
      return 'GBP';
    }
  }

  return null;
}

const cleanString = cleanSerpApiString;
const parsePositiveNumber = parseSerpApiPositiveNumber;
const parseCurrency = parseSerpApiCurrency;

function parseRating(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(num) || num < 0 || num > 5) return null;
  return num;
}

function parseReviewsCount(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num =
    typeof value === 'number'
      ? value
      : Number(String(value).replace(/,/g, '').trim());
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.floor(num);
}

function stripApiKeyFromUrl(rawUrl: unknown): string | null {
  const cleaned = cleanString(rawUrl);
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned);
    parsed.searchParams.delete('api_key');
    return parsed.toString();
  } catch {
    return cleaned.replace(/([?&]api_key=)[^&\s]*/gi, '$1[REDACTED]');
  }
}

function normalizeExtensions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => cleanString(entry))
    .filter((entry): entry is string => entry !== null);
}

function normalizeSingleItem(
  rawItem: SerpApiRawShoppingItem,
  searchId: string | null
): NormalizedSerpApiProduct {
  const validationIssues: string[] = [];

  const title = cleanString(rawItem.title);
  if (!title) {
    validationIssues.push('missing_title');
  }

  const merchantName = cleanString(rawItem.source);
  if (!merchantName) {
    validationIssues.push('missing_merchant');
  }

  const rawPriceText = cleanString(rawItem.price);
  const rawOldPriceText = cleanString(rawItem.old_price);
  const price = parsePositiveNumber(rawItem.extracted_price, rawPriceText);
  if (price === null) {
    validationIssues.push('missing_or_invalid_price');
  }

  const originalPrice = parsePositiveNumber(rawItem.extracted_old_price, rawOldPriceText);
  const currency = parseCurrency(rawItem.currency, rawPriceText, rawOldPriceText);

  // Validate product URL without fabricating fallback or affiliate URLs
  const rawLink = cleanString(rawItem.link);
  let productUrl: string | null = null;
  let hasValidProductUrl = false;
  let urlValidationReason: string | null = null;

  if (!rawLink) {
    urlValidationReason = 'Missing product URL';
    validationIssues.push('missing_product_url');
  } else {
    const urlCheck = validateDiscoveryMerchantUrl(rawLink);
    if (!urlCheck.valid) {
      urlValidationReason = urlCheck.reason;
      validationIssues.push('invalid_product_url');
    } else {
      const host = new URL(urlCheck.url).hostname.toLowerCase().replace(/^www\./, '');
      if (URL_SHORTENER_HOSTS.has(host)) {
        urlValidationReason = `URL shortener/redirector host (${host}) is not allowed as a direct merchant product URL`;
        validationIssues.push('invalid_product_url');
      } else {
        productUrl = urlCheck.url;
        hasValidProductUrl = true;
      }
    }
  }

  // Validate product image URL cleanly using existing strict HTTPS image validator
  const rawImage = cleanString(rawItem.thumbnail) ?? cleanString(rawItem.image);
  let imageUrl: string | null = null;
  let hasValidImageUrl = false;
  if (rawImage) {
    const imgCheck = validateDiscoveryImageUrl(rawImage);
    if (imgCheck.valid) {
      imageUrl = imgCheck.url;
      hasValidImageUrl = true;
    } else {
      validationIssues.push('invalid_image_url');
    }
  }

  const extensions = normalizeExtensions(rawItem.extensions);
  const description =
    cleanString(rawItem.snippet) ?? (extensions.length > 0 ? extensions.join(' | ') : null);

  const rating = parseRating(rawItem.rating);
  const reviewsCount = parseReviewsCount(rawItem.reviews);
  const externalProductId = cleanString(rawItem.product_id);
  const position =
    typeof rawItem.position === 'number' && Number.isInteger(rawItem.position)
      ? rawItem.position
      : null;

  const isCandidateValidProduct = Boolean(
    title && merchantName && price !== null && hasValidProductUrl
  );

  return {
    sourceProvider: 'SERPAPI_GOOGLE_SHOPPING',
    title,
    description,
    price,
    originalPrice,
    currency,
    merchantName,
    productUrl,
    hasValidProductUrl,
    urlValidationReason,
    imageUrl,
    hasValidImageUrl,
    rating,
    reviewsCount,
    externalProductId,
    position,
    isCandidateValidProduct,
    validationIssues,
    sourceMetadata: {
      searchId,
      position,
      googleProductId: externalProductId,
      rawProductUrl: rawLink,
      productLink: cleanString(rawItem.product_link),
      serpapiProductApiUrl: stripApiKeyFromUrl(rawItem.serpapi_product_api),
      immersiveProductToken: cleanString(rawItem.immersive_product_page_token),
      rawPriceText,
      rawOldPriceText,
      delivery: cleanString(rawItem.delivery),
      extensions,
      badge: cleanString(rawItem.badge),
      condition: cleanString(rawItem.second_hand_condition),
    },
  };
}

/**
 * Normalizes a raw SerpAPI Google Shopping search response into Asli Cart's
 * structured internal format without persisting records or inventing missing fields.
 */
export function normalizeGoogleShoppingResponse(
  raw: SerpApiRawGoogleShoppingResponse
): NormalizedSerpApiSearchResponse {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError('Malformed SerpAPI response: expected JSON object', 502);
  }

  const hasExpectedTopLevelShape =
    raw.shopping_results !== undefined ||
    raw.search_metadata !== undefined ||
    raw.search_parameters !== undefined ||
    raw.search_information !== undefined;

  if (!hasExpectedTopLevelShape) {
    throw new AppError('Malformed SerpAPI response: missing search metadata or shopping_results', 502);
  }

  if (raw.shopping_results !== undefined && !Array.isArray(raw.shopping_results)) {
    throw new AppError('Malformed SerpAPI response: shopping_results must be an array', 502);
  }

  const searchId = cleanString(raw.search_metadata?.id);
  const rawItems = Array.isArray(raw.shopping_results) ? raw.shopping_results : [];

  const items: NormalizedSerpApiProduct[] = [];
  let skippedMalformedCount = 0;

  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      skippedMalformedCount += 1;
      continue;
    }
    items.push(normalizeSingleItem(rawItem, searchId));
  }

  return {
    searchMetadata: {
      searchId,
      status: cleanString(raw.search_metadata?.status),
      engine: cleanString(raw.search_parameters?.engine),
      query: cleanString(raw.search_parameters?.q),
      country: cleanString(raw.search_parameters?.gl),
      language: cleanString(raw.search_parameters?.hl),
      nextPageToken: cleanString(raw.serpapi_pagination?.next_page_token),
      totalResultsReturned: items.length,
    },
    items,
    skippedMalformedCount,
  };
}
