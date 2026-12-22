import { describe, expect, it } from 'vitest';
import { loadEnv, COOKIES, QUEUES } from '../src/index.js';

describe('@civicops/config', () => {
  it('loads safe defaults in development', () => {
    const env = loadEnv({ NODE_ENV: 'development' });
    expect(env.PORT).toBe(3000);
    expect(env.COOKIE_SECURE).toBe(false);
    expect(env.AI_ENABLED).toBe(false);
    expect(COOKIES.ACCESS).toBe('civicops_access');
    expect(QUEUES.NOTIFICATIONS).toBe('notifications');
  });

  it('rejects dev secret and insecure cookie in production', () => {
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        COOKIE_SECURE: 'false',
      }),
    ).toThrow(/Invalid environment configuration/);
  });

  it('accepts hardened production env', () => {
    const env = loadEnv({
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: 'a-very-strong-production-secret-key-with-length',
      COOKIE_SECURE: 'true',
      S3_ACCESS_KEY: 'prod-access-key',
      S3_SECRET_KEY: 'prod-secret-key',
      APP_ORIGIN: 'https://civicops.example.com',
    });
    expect(env.NODE_ENV).toBe('production');
    expect(env.COOKIE_SECURE).toBe(true);
  });

  it('rejects out-of-range port', () => {
    expect(() => loadEnv({ PORT: '70000' })).toThrow(/PORT/);
  });
});
