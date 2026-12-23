import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

const DEV_JWT_SENTINEL = 'dev-only-insecure-secret-change-me-at-least-32-chars';
const DEV_DB_PASSWORD_SENTINEL = 'civicops_dev_pw';
const DEV_SEED_PASSWORD_SENTINEL = 'CivicDev123!';

const boolString = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HOST: z.string().min(1).default('0.0.0.0'),
    APP_ORIGIN: z.string().url().default('http://localhost:5173'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    DATABASE_URL: z
      .string()
      .url()
      .default('postgresql://civicops:civicops_dev_pw@localhost:5432/civicops'),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

    REDIS_URL: z.string().url().default('redis://localhost:6379'),

    JWT_ACCESS_SECRET: z.string().min(16).default(DEV_JWT_SENTINEL),
    JWT_ACCESS_TTL_SEC: z.coerce.number().int().min(60).max(86400).default(900),
    REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
    COOKIE_SECURE: boolString.default(false),

    S3_ENDPOINT: z.string().url().default('http://localhost:9000'),
    S3_PUBLIC_ENDPOINT: z.string().url().default('http://localhost:9000'),
    S3_REGION: z.string().min(1).default('us-east-1'),
    S3_BUCKET: z.string().min(3).max(63).default('civicops-attachments'),
    S3_ACCESS_KEY: z.string().min(1).default('minioadmin'),
    S3_SECRET_KEY: z.string().min(1).default('minioadmin'),
    S3_FORCE_PATH_STYLE: boolString.default(true),
    MAX_UPLOAD_BYTES: z.coerce
      .number()
      .int()
      .min(1024)
      .max(50 * 1024 * 1024)
      .default(10 * 1024 * 1024),

    SMTP_HOST: z.string().min(1).default('localhost'),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
    SMTP_USER: z.string().optional().default(''),
    SMTP_PASS: z.string().optional().default(''),
    SMTP_FROM: z.string().email().default('noreply@civicops.local'),

    AI_ENABLED: boolString.default(false),
    OLLAMA_BASE_URL: z.string().url().default('http://localhost:11434'),
    OLLAMA_MODEL: z.string().min(1).default('qwen2.5:3b'),
    OLLAMA_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(5000),

    RATE_LIMIT_MAX_GLOBAL: z.coerce.number().int().min(1).max(100000).default(300),
    RATE_LIMIT_MAX_AUTH: z.coerce.number().int().min(1).max(1000).default(10),
    TRUST_PROXY: boolString.default(false),

    VITE_TILE_URL: z.string().min(1).default('https://tile.openstreetmap.org/{z}/{x}/{y}.png'),
    VITE_TILE_ATTRIBUTION: z.string().min(1).default('© OpenStreetMap contributors'),

    SEED_DEMO_PASSWORD: z.string().min(8).default(DEV_SEED_PASSWORD_SENTINEL),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.NODE_ENV === 'production') {
      if (cfg.JWT_ACCESS_SECRET === DEV_JWT_SENTINEL || cfg.JWT_ACCESS_SECRET.length < 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_ACCESS_SECRET'],
          message: 'Production JWT_ACCESS_SECRET must be >= 32 chars and not the dev default.',
        });
      }
      if (!cfg.COOKIE_SECURE) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['COOKIE_SECURE'],
          message: 'Production requires COOKIE_SECURE=true.',
        });
      }
      if (cfg.S3_ACCESS_KEY === 'minioadmin' || cfg.S3_SECRET_KEY === 'minioadmin') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['S3_ACCESS_KEY'],
          message: 'Production must not use default MinIO credentials.',
        });
      }
      if (cfg.DATABASE_URL.includes(DEV_DB_PASSWORD_SENTINEL)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DATABASE_URL'],
          message: 'Production DATABASE_URL must not use the default dev password.',
        });
      }
      if (!cfg.APP_ORIGIN.startsWith('https://')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['APP_ORIGIN'],
          message: 'Production APP_ORIGIN must use https://.',
        });
      }
      if (cfg.SEED_DEMO_PASSWORD === DEV_SEED_PASSWORD_SENTINEL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SEED_DEMO_PASSWORD'],
          message: 'Production must not use the default SEED_DEMO_PASSWORD.',
        });
      }
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

export function loadDotEnvFile(): void {
  const candidates = [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')];
  for (const candidate of candidates) {
    if (existsSync(candidate) && typeof process.loadEnvFile === 'function') {
      process.loadEnvFile(candidate);
      return;
    }
  }
}

export function loadEnv(input: Record<string, string | undefined> = process.env): AppEnv {
  const parsed = envSchema.safeParse(input);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'env'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}

export const COOKIES = {
  ACCESS: 'civicops_access',
  REFRESH: 'civicops_refresh',
} as const;

export const QUEUES = {
  REPORT_AI: 'report-ai',
  DEDUPLICATION: 'deduplication',
  NOTIFICATIONS: 'notifications',
  SLA: 'sla',
  ANALYTICS: 'analytics',
  CLEANUP: 'cleanup',
} as const;

export const PAGINATION = {
  DEFAULT_LIMIT: 20,
  MAX_LIMIT: 100,
} as const;

export const SENTINEL_UUID = '00000000-0000-0000-0000-000000000000';
