import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';

// Load .env from backend directory (supports ENV_FILE override e.g. .env.staging)
const envFile = process.env.ENV_FILE || '.env';
dotenv.config({ path: path.resolve(process.cwd(), envFile) });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z
    .string()
    .default('5000')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().positive()),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DIRECT_URL: z.string().optional(),
  JWT_ACCESS_SECRET: z.string().min(16, 'JWT_ACCESS_SECRET must be at least 16 characters'),
  JWT_REFRESH_SECRET: z.string().min(16, 'JWT_REFRESH_SECRET must be at least 16 characters'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),
  ADMIN_BOOTSTRAP_EMAIL: z.string().email().optional(),
  ADMIN_BOOTSTRAP_PASSWORD: z.string().min(8).optional(),
  REDIS_URL: z.string().optional().default('redis://localhost:6379'),
  FRONTEND_URL: z.string().optional().default('http://localhost:3000'),
  CUELINKS_API_KEY: z.string().optional(),
  CUELINKS_BASE_URL: z.string().url().default('https://developers.cuelinks.com/pub_api/v3'),
  SERPAPI_ENABLED: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((val) => val === 'true'),
  SERPAPI_API_KEY: z.string().optional(),
  SERPAPI_BASE_URL: z.string().url().default('https://serpapi.com'),
  SERPAPI_TIMEOUT_MS: z
    .string()
    .optional()
    .default('10000')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().int().min(500).max(60000)),
  SERPAPI_MAX_SEARCH_REQUESTS_PER_RUN: z
    .string()
    .optional()
    .default('1')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().int().min(1).max(5)),
  SERPAPI_MAX_PRODUCT_LOOKUPS_PER_RUN: z
    .string()
    .optional()
    .default('10')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().int().min(0).max(25)),
  SERPAPI_PREVIEW_RATE_LIMIT_MAX: z
    .string()
    .optional()
    .default('20')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().int().min(1).max(100)),
  SERPAPI_PREVIEW_RATE_LIMIT_WINDOW_MS: z
    .string()
    .optional()
    .default('900000')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().int().min(1000).max(86400000)),
  SERPAPI_PREVIEW_CACHE_TTL_SECONDS: z
    .string()
    .optional()
    .default('300')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().int().min(0).max(3600)),
  SERPAPI_PREVIEW_LOCK_TTL_SECONDS: z
    .string()
    .optional()
    .default('30')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().int().min(5).max(120)),
  SERPAPI_PREVIEW_LOCK_WAIT_MS: z
    .string()
    .optional()
    .default('1500')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().int().min(0).max(5000)),
  SERPAPI_PREVIEW_CACHE_MAX_MEMORY_ENTRIES: z
    .string()
    .optional()
    .default('100')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().int().min(1).max(1000)),
  SERPAPI_DAILY_GLOBAL_CALL_BUDGET: z
    .string()
    .optional()
    .default('250')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().int().min(0).max(100000)),
  SERPAPI_MONTHLY_GLOBAL_CALL_BUDGET: z
    .string()
    .optional()
    .default('2000')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().int().min(0).max(1000000)),
  SERPAPI_BUDGET_RESERVATION_TTL_SECONDS: z
    .string()
    .optional()
    .default('2100')
    .transform((val) => parseInt(val, 10))
    .pipe(z.number().int().min(60).max(86400)),
});

const parseEnv = () => {
  const result = envSchema.safeParse(process.cwd() ? process.env : {});
  if (!result.success) {
    const errorIssues = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    // Safe error log without dumping environment values or credentials
    console.error('Invalid environment variables detected:\n' + errorIssues.join('\n'));
    throw new Error('Environment configuration validation failed');
  }
  return result.data;
};

export const env = parseEnv();
export type Env = z.infer<typeof envSchema>;

