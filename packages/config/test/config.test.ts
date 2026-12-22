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
      DATABASE_URL: 'postgresql://civicops:strong-prod-db-pw@db.internal:5432/civicops',
      SEED_DEMO_PASSWORD: 'StrongProdSeedPassword99!',
    });
    expect(env.NODE_ENV).toBe('production');
    expect(env.COOKIE_SECURE).toBe(true);
    expect(env.TRUST_PROXY).toBe(false);
  });

  it('rejects dev DB password, http APP_ORIGIN, and default SEED_DEMO_PASSWORD in production', () => {
    const baseProd = {
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: 'a-very-strong-production-secret-key-with-length',
      COOKIE_SECURE: 'true',
      S3_ACCESS_KEY: 'prod-access-key',
      S3_SECRET_KEY: 'prod-secret-key',
      APP_ORIGIN: 'https://civicops.example.com',
      DATABASE_URL: 'postgresql://civicops:strong-prod-db-pw@db.internal:5432/civicops',
      SEED_DEMO_PASSWORD: 'StrongProdSeedPassword99!',
    };

    expect(() =>
      loadEnv({
        ...baseProd,
        DATABASE_URL: 'postgresql://civicops:civicops_dev_pw@db.internal:5432/civicops',
      }),
    ).toThrow(/DATABASE_URL/);

    expect(() =>
      loadEnv({
        ...baseProd,
        APP_ORIGIN: 'http://civicops.example.com',
      }),
    ).toThrow(/APP_ORIGIN/);

    expect(() =>
      loadEnv({
        ...baseProd,
        SEED_DEMO_PASSWORD: 'CivicDev123!',
      }),
    ).toThrow(/SEED_DEMO_PASSWORD/);
  });

  it('rejects out-of-range port', () => {
    expect(() => loadEnv({ PORT: '70000' })).toThrow(/PORT/);
  });
});
